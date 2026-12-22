'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const yaml = require('js-yaml');
const {resolveRegistryPath} = require('../generate-dependency-policy');
const {PACKAGE, declares} = require('./cohort');
const {OWNER, SECTIONS, SHA, fileAt, github, pages, read, write} = require('./common');
const {assess, graphAt, allowlist} = require('./plan');
const {riskSelection} = require('./risk');
const {repositoryTargets, INVENTORY_LIMIT} = require('./waves');
const {changedInput} = require('./automatic-groups');
const {satisfiesStable} = require('./peer-range');
const {lockedVersion} = require('./prepare-policy');
const {transitiveGroup} = require('./transitive');

const STABLE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const OUTPUT = 'dependency-group-proposal.json';
const isStable = (version) =>
    typeof version === 'string' && STABLE.test(version) && satisfiesStable(version, '*');

function targetInput(value) {
    const index = value.lastIndexOf('@');
    const name = value.slice(0, index);
    const version = value.slice(index + 1);
    assert.ok(
        index > 0 && PACKAGE.test(name) && isStable(version),
        'Use package@exact-version for the proposal target',
    );
    return {name, version};
}

function compareVersions(a, b) {
    const [major, minor, patch] = a.split('.').map(Number);
    const [otherMajor, otherMinor, otherPatch] = b.split('.').map(Number);
    return major - otherMajor || minor - otherMinor || patch - otherPatch;
}

function sectionRanges(manifest, name) {
    return SECTIONS.filter((section) => Object.hasOwn(manifest[section] || {}, name)).map(
        (section) => ({section, range: manifest[section][name]}),
    );
}

function classifyMember(member, version, name) {
    const {repo, baseSha, gitlink, currentVersion, ranges, seed} = member;
    const result = {repo, baseSha, gitlink, currentVersion, ranges, ...(seed ? {seed} : {})};
    const lockfileChange = {file: 'package-lock.json', from: currentVersion, to: version};

    if (member.separate) return {...result, action: 'separate-path'};
    if (
        !isStable(currentVersion) ||
        ranges.filter(({section}) => section !== 'peerDependencies').length !== 1
    )
        return {...result, action: 'blocked', reason: 'Missing a stable installed direct version'};

    const order = compareVersions(currentVersion, version);
    if (currentVersion.split('.')[0] !== version.split('.')[0] || order > 0)
        return {
            ...result,
            action: 'blocked',
            reason: 'This target would cross a major or downgrade a consumer',
        };

    const rejected = ranges.filter(({range}) => !satisfiesStable(version, range));
    if (rejected.length === 0 && order === 0 && member.gitlink === baseSha)
        return {...result, action: 'baseline'};
    if (!member.inScope)
        return {
            ...result,
            action: 'blocked',
            reason: 'An update or refreshed baseline is required outside the selected repositories',
        };
    if (member.gitlink !== baseSha) result.needsSubmoduleUpdate = true;

    if (!rejected.length) {
        if (order === 0) return {...result, action: 'sync-baseline'};
        if (seed?.version === version)
            return {...result, action: 'use-existing-pr', lockfileChange};
        return {...result, action: 'update-lockfile', lockfileChange};
    }

    const [pin] = rejected;
    if (rejected.length === 1 && pin.section !== 'peerDependencies' && isStable(pin.range))
        return {
            ...result,
            action: 'review-manifest',
            manifestChange: {
                file: 'package.json',
                section: pin.section,
                name,
                from: pin.range,
                to: `^${version}`,
            },
            lockfileChange,
        };

    return {...result, action: 'blocked', reason: 'The current ranges do not admit this target'};
}

function proposeGroup(dependency, members, sources) {
    const {name, version: requested} = dependency;
    const relevant = members.filter(({separate}) => !separate);
    const versions = new Set([requested, ...sources.map(({version}) => version)]);
    let floor = requested;
    for (const {currentVersion} of relevant) {
        if (isStable(currentVersion) && currentVersion.split('.')[0] === requested.split('.')[0]) {
            versions.add(currentVersion);
            if (compareVersions(currentVersion, floor) > 0) floor = currentVersion;
        }
    }

    const proposals = [...versions]
        .filter(
            (version) =>
                isStable(version) &&
                version.split('.')[0] === requested.split('.')[0] &&
                compareVersions(version, floor) >= 0,
        )
        .sort(compareVersions)
        .map((version) => ({
            version,
            members: members.map((member) => {
                const candidates = sources.filter(({repo}) => repo === member.repo);
                const matching = candidates.filter((candidate) => candidate.version === version);
                const seed =
                    matching.length === 1
                        ? matching[0]
                        : candidates.find((candidate) => candidate.version === requested);
                const row = classifyMember(
                    {...member, seed: matching.length > 1 ? undefined : seed},
                    version,
                    name,
                );
                if (matching.length > 1 && row.action !== 'baseline')
                    return {
                        ...row,
                        competingPrs: matching.map(({number}) => number),
                        action: 'blocked',
                        reason: 'More than one open PR targets this version',
                    };
                return row;
            }),
        }));

    const compatible = proposals.find((proposal) =>
        proposal.members.every(({action}) => action !== 'blocked'),
    );
    return {...(compatible ?? proposals[0]), blocked: !compatible};
}

async function proposalFor(plan, dependency, env, request = github) {
    assert.match(plan.metapackageSha, SHA);
    // The direct-consumer scan below cannot rediscover nested lock paths.
    if (
        transitiveGroup(plan) &&
        dependency.name === plan.cohort.dependency.name &&
        dependency.version === plan.cohort.dependency.version
    ) {
        return {
            requested: dependency,
            metapackageSha: plan.metapackageSha,
            risk: riskSelection(env, 'cohort'),
            transitiveSources: plan.selected
                .filter((item) => !item.alignmentInputs)
                .map(({repo, number, sha}) => ({repo, number, sha})),
        };
    }
    const graph = await graphAt(plan.metapackageSha, request);
    const {repositories} = repositoryTargets(graph, allowlist(env.DEPENDENCY_TRAIN_REPOSITORIES));
    const risk = riskSelection(env, 'cohort');
    const registry = yaml.load(fs.readFileSync(resolveRegistryPath(), 'utf8')).entries;
    const exclusions = new Map(
        (plan.excluded || []).map((item) => [
            `${item.repo}#${item.number}`,
            item.reason.split('\n')[0],
        ]),
    );
    const {name, version} = dependency;
    const inputs = new Map();
    const load = (repo, sha, file) => {
        const key = `${repo}:${sha}:${file}`;
        if (!inputs.has(key)) inputs.set(key, fileAt(repo, sha, file, request).then(JSON.parse));
        return inputs.get(key);
    };

    const members = (
        await Promise.all(
            graph.map(async (node) => {
                const {repo, sha: gitlink} = node;
                const prefix = `/repos/${OWNER}/${repo}`;
                const baseSha = (await request(`${prefix}/branches/master`)).commit.sha;
                assert.match(baseSha, SHA);
                const manifest =
                    baseSha === gitlink ? node.manifest : await load(repo, baseSha, 'package.json');
                if (!declares(manifest, name)) return null;

                const lock = await load(repo, baseSha, 'package-lock.json');
                assert.equal(lock.lockfileVersion, 3);
                return {
                    repo,
                    gitlink,
                    baseSha,
                    currentVersion: lockedVersion(lock, name) || null,
                    ranges: sectionRanges(manifest, name),
                    inScope: repositories.includes(repo),
                    separate: ['cli', 'vsc'].includes(repo),
                };
            }),
        )
    )
        .filter(Boolean)
        .sort((a, b) => a.repo.localeCompare(b.repo));

    const sources = [];
    let scanned = 0;
    for (const member of members.filter(({inScope, separate}) => inScope && !separate)) {
        const {repo, baseSha} = member;
        const prefix = `/repos/${OWNER}/${repo}`;
        const pulls = await pages(`${prefix}/pulls?state=open&base=master`, request);
        for (const pr of pulls.filter((pr) => pr.user?.login === 'dependabot[bot]')) {
            assert.ok(
                ++scanned <= INVENTORY_LIMIT,
                'Proposal source inventory exceeds the size limit',
            );
            if (
                pr.base.repo?.full_name !== `${OWNER}/${repo}` ||
                pr.head.repo?.full_name !== `${OWNER}/${repo}`
            )
                continue;
            const files = await pages(`${prefix}/pulls/${pr.number}/files`, request);
            if (
                !files.length ||
                files.some(
                    ({filename}) => !['package.json', 'package-lock.json'].includes(filename),
                )
            )
                continue;

            try {
                const [before, after, oldLock, newLock] = await Promise.all([
                    load(repo, pr.base.sha, 'package.json'),
                    load(repo, pr.head.sha, 'package.json'),
                    load(repo, pr.base.sha, 'package-lock.json'),
                    load(repo, pr.head.sha, 'package-lock.json'),
                ]);
                const input = changedInput(before, after, oldLock, newLock);
                if (
                    input.name !== name ||
                    !isStable(input.version) ||
                    input.version.split('.')[0] !== version.split('.')[0]
                )
                    continue;
                const assessment = assess(pr, files, before, after, oldLock, newLock, registry, {
                    maxRisk: risk.maxRisk,
                });
                const live = await request(`${prefix}/pulls/${pr.number}`);
                assert.ok(
                    live.state === 'open' &&
                        live.head.sha === pr.head.sha &&
                        live.base.sha === pr.base.sha,
                );
                sources.push({
                    repo,
                    number: pr.number,
                    version: input.version,
                    sha: pr.head.sha,
                    baseSha: pr.base.sha,
                    risk: assessment.maxRisk,
                    profile: assessment.verificationProfile,
                    ...(pr.base.sha !== baseSha ? {needsRefresh: true} : {}),
                    ...(exclusions.has(`${repo}#${pr.number}`)
                        ? {selectionBlocker: exclusions.get(`${repo}#${pr.number}`)}
                        : {}),
                });
            } catch (error) {
                if (error.status && error.status !== 404) throw error;
                // Ineligible dependency diffs cannot seed an advisory proposal.
            }
        }
    }
    sources.sort((a, b) => a.repo.localeCompare(b.repo) || a.number - b.number);
    const seed = sources.some(
        (source) => source.version === version && (!risk.exact || source.risk === risk.exact),
    );
    return {
        requested: dependency,
        metapackageSha: plan.metapackageSha,
        risk,
        ...(seed
            ? {proposal: proposeGroup(dependency, members, sources)}
            : {reason: 'No verified Dependabot dependency diff for this target and risk ceiling'}),
    };
}

function renderProposal(result) {
    const {requested, proposal, reason} = result;
    if (!requested)
        return '## Group proposal\n\nSupply `proposal_target` to inspect one dependency at an exact version.\n';
    const intro = `## Group proposal for ${requested.name}@${requested.version}\n\nRead-only plan. Every source still needs exact-head CI before candidate preparation.\n`;
    if (result.transitiveSources) {
        const sources = result.transitiveSources.map(
            ({repo, number, sha}) =>
                `- [${repo}#${number}](https://github.com/${OWNER}/${repo}/pull/${number}) at \`${sha}\``,
        );
        return [intro, 'Selected transitive lockfile updates:', ...sources, ''].join('\n');
    }
    if (!proposal) return `${intro}\n${reason}\n`;

    const cell = (value) =>
        String(value ?? '—')
            .replace(/[|\r\n]/g, ' ')
            .replaceAll('&', '&amp;')
            .replaceAll('<', '&lt;')
            .replaceAll('>', '&gt;');
    const rows = proposal.members.map((member) => {
        const {repo, currentVersion, action, manifestChange, lockfileChange, seed} = member;
        const change = manifestChange
            ? `${manifestChange.section}: ${cell(manifestChange.from)} → ${cell(manifestChange.to)}`
            : '—';
        const link = (number) => `[#${number}](https://github.com/${OWNER}/${repo}/pull/${number})`;
        const pr = member.competingPrs?.map(link).join(', ') || (seed ? link(seed.number) : '—');
        const notes = [
            member.reason,
            member.needsSubmoduleUpdate && 'Update Submodules',
            seed?.needsRefresh && 'Rebase',
            seed?.selectionBlocker,
        ]
            .filter(Boolean)
            .map(cell)
            .join(' · ');
        return `| ${repo} | ${cell(currentVersion)} | ${action} | ${change} | ${cell(lockfileChange?.to)} | ${pr} | ${notes || '—'} |`;
    });
    const status = proposal.blocked ? 'Blocked at' : 'Proposed version:';
    return `${intro}\n${status} **${proposal.version}**.\n\n| Repository | Locked | Action | Manifest | New lock | Existing PR | Gates |\n| --- | --- | --- | --- | --- | --- | --- |\n${rows.join('\n')}\n`;
}

async function main(env) {
    assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch');
    assert.equal(env.DEPENDENCY_TRAIN_PROPOSAL_DRY_RUN, 'true');
    assert.equal(env.DEPENDENCY_TRAIN_SELECTION_MODE, 'cohort');
    const plan = read('train-plan.json');
    const explicit = env.DEPENDENCY_TRAIN_PROPOSAL_TARGET?.trim();
    const dependency = explicit
        ? targetInput(explicit)
        : plan.cohort?.dependency || plan.automaticGroups?.excluded[0]?.dependency;
    const result = dependency
        ? await proposalFor(plan, dependency, env)
        : {reason: 'No group to inspect'};
    write(OUTPUT, result);
    fs.appendFileSync(env.GITHUB_STEP_SUMMARY, renderProposal(result));
}

if (require.main === module) {
    main(process.env).catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
    });
}

module.exports = {proposalFor, proposeGroup, renderProposal, targetInput};
