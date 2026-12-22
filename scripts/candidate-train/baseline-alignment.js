'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const {OWNER, SHA, github, fileAt, pages, read, write, planId, validatePlan} = require('./common');
const {metapackageBaseline} = require('./metapackage');
const {assertSourceBaselines} = require('./dependency-delta');
const {runtimeArtifacts} = require('./artifacts');
const {lookup, sourceOwnedContexts} = require('./peer-policy');
const {satisfiesStable} = require('./peer-range');
const {
    declaredEdges,
    packageName,
    registryIdentity,
    MAX_EXTRA_DEPENDENCIES,
} = require('./reconcile-lock');
const {assess} = require('./plan');
const {readPolicy} = require('./prepare-lock');
const {isPreparedSource, alignmentBranch} = require('./prepare-policy');
const {declares, dependencyTargets, MAX_COMPANIONS} = require('./cohort');
const {transitiveGroup} = require('./transitive');
const {waitForRefreshedGroup} = require('./refresh-receipt');
const {assertPreparedCI, assertAppPreparationCI} = require('./prepare-ci');
const {assertNoCompetingPull} = require('./prepare-plan');
const {writePreparedPull, preparedAppRequest} = require('./prepare-publish');

const IDENTITY = ['version', 'resolved', 'integrity'];

function minimumVersion(range) {
    const match = /^>=\s*(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(range || '');
    return (
        match &&
        match
            .slice(1)
            .map((part) => part || '0')
            .join('.')
    );
}

function providerChange(node, source, cli, mismatch, archives) {
    const name = mismatch.trail;
    const key = `node_modules/${name}`;
    const root = source.packages[''];
    const range = root.dependencies?.[name];
    const old = source.packages[key];
    const provider = cli.packages[lookup(cli, mismatch.context, name)];
    const label = `${node.repo}: ${name}`;

    assert.ok(
        range &&
            node.manifest.dependencies?.[name] === range &&
            !archives.has(name) &&
            name !== '@diplodoc/cli' &&
            registryIdentity(name, old) &&
            registryIdentity(name, provider) &&
            sourceOwnedContexts(source).has(key),
        `${label}: alignment requires a direct registry dependency owned by the consumer`,
    );
    assert.ok(
        old.version.split('.')[0] === provider.version.split('.')[0] &&
            satisfiesStable(old.version, `<${provider.version}`),
        `${label}: alignment requires a non-major upgrade`,
    );
    const incoming = declaredEdges(source, () => [
        'dependencies',
        'devDependencies',
        'peerDependencies',
        'optionalDependencies',
    ]).get(key);
    assert.ok(
        incoming?.length && incoming.every(({range}) => satisfiesStable(provider.version, range)),
        `${label}: an incoming range excludes the CLI version`,
    );

    const treeMetadata = ({
        version,
        resolved,
        integrity,
        dev,
        devOptional,
        peer,
        optional,
        engines,
        ...rest
    }) => ({
        ...rest,
        otherEngines: Object.fromEntries(
            Object.entries(engines || {}).filter(([name]) => name !== 'node'),
        ),
    });
    assert.deepEqual(
        treeMetadata(provider),
        treeMetadata(old),
        `${label}: provider metadata or dependencies differ`,
    );
    if (provider.engines?.node !== old.engines?.node && provider.engines?.node) {
        const minimum = minimumVersion(node.manifest.engines?.node);
        assert.ok(
            minimum &&
                minimumVersion(provider.engines.node) &&
                satisfiesStable(minimum, provider.engines.node),
            `${label}: new engine excludes the consumer's supported Node range`,
        );
    }
    const owners = Object.keys(cli.packages).filter(
        (context) => packageName(context) === node.manifest.name,
    );
    assert.ok(
        owners.length &&
            owners.every((context) => {
                const owner = cli.packages[context];
                const resolution = cli.packages[lookup(cli, context, name)];
                return (
                    owner.version === root.version &&
                    owner.dependencies?.[name] === range &&
                    IDENTITY.every((field) => resolution?.[field] === provider[field])
                );
            }),
        `${label}: CLI contexts do not agree on the locked version or declaration`,
    );

    const {engines: _oldEngines, ...previous} = old;
    return {
        change: {name, from: old.version, to: provider.version},
        entry: {
            ...previous,
            ...Object.fromEntries(IDENTITY.map((field) => [field, provider[field]])),
            ...(provider.engines ? {engines: provider.engines} : {}),
        },
    };
}

/** Re-run the same strict preflight after each lock change. No train source is changed here. */
function alignConsumerLocks(plan, cli, locks, {registry, maxRisk}) {
    const next = new Map(locks);
    const proposals = new Map();
    const nodes = runtimeArtifacts(plan);
    // Published internal packages may follow the CLI lock, never candidate archives.
    const archives = new Set(nodes.map(({manifest}) => manifest.name));
    let changes = 0;

    for (;;) {
        try {
            assertSourceBaselines(plan, cli, next, true);
            break;
        } catch (error) {
            const mismatch = error.baselineMismatch;
            if (!mismatch || changes === MAX_EXTRA_DEPENDENCIES) throw error;
            const node = nodes.find(({repo}) => repo === mismatch.repo);
            assert.ok(
                node &&
                    !plan.selected.some(({repo}) => repo === node.repo) &&
                    !(
                        plan.cohort?.dependency &&
                        dependencyTargets(plan.cohort.dependency).some(({name}) =>
                            declares(node.manifest, name),
                        )
                    ),
                `${mismatch.repo}: use the reconciled source PR for shared dependency consumers`,
            );
            const current = next.get(node.repo);
            const {change, entry} = providerChange(node, current, cli, mismatch, archives);
            if (!proposals.has(node.repo))
                proposals.set(node.repo, {
                    repo: node.repo,
                    baseSha: node.sha,
                    changes: [],
                    lock: structuredClone(current),
                });
            const proposal = proposals.get(node.repo);
            proposal.lock.packages[`node_modules/${change.name}`] = entry;
            proposal.changes.push(change);
            next.set(node.repo, proposal.lock);
            changes++;
        }
    }

    return [...proposals.values()]
        .map((item) => {
            const {manifest} = nodes.find(({repo}) => repo === item.repo);
            const risk = assess(
                {
                    state: 'open',
                    draft: false,
                    base: {repo: {name: item.repo}, ref: 'master'},
                    head: {repo: {full_name: `${OWNER}/${item.repo}`}, sha: item.baseSha},
                },
                [{filename: 'package-lock.json', status: 'modified'}],
                manifest,
                manifest,
                locks.get(item.repo),
                item.lock,
                registry,
                {manual: true, maxRisk},
            );
            return {...item, risk: risk.maxRisk, profile: risk.verificationProfile};
        })
        .sort((a, b) => a.repo.localeCompare(b.repo));
}

async function inspectBaselines(plan, request, maxRisk) {
    validatePlan(plan);
    if (!plan.selected.length) return [];
    const refs = runtimeArtifacts(plan);
    const readLock = ({repo, sha}) =>
        fileAt(repo, sha, 'package-lock.json', request).then(JSON.parse);
    const [cli, locks] = await Promise.all([
        readLock(plan.cli),
        Promise.all(refs.map(async (node) => [node.repo, await readLock(node)])),
    ]);
    const proposals = alignConsumerLocks(plan, cli, new Map(locks), {
        registry: readPolicy(),
        maxRisk,
    });
    assert.ok(
        !plan.cohort?.integration || !proposals.length,
        'Manual selection requires prior baseline alignment',
    );
    assert.ok(
        (plan.cohort?.companions?.length || 0) + proposals.length <= MAX_COMPANIONS,
        'Too many companion PRs for a single cohort',
    );
    return proposals;
}

function render(proposals) {
    return [
        '## CLI baseline alignment',
        '',
        ...proposals.flatMap(({repo, changes, profile}) => [
            `- ${repo} (${profile})`,
            ...changes.map(({name, from, to}) => `  - \`${name}\`: \`${from}\` → \`${to}\``),
        ]),
        '',
        ...(proposals.length
            ? ['Morning will verify these lockfile PRs together with the selected group.', '']
            : ['No alignment needed.', '']),
    ].join('\n');
}

async function publish(plan, report, env, request = github) {
    assert.equal(env.GITHUB_REPOSITORY, `${OWNER}/infra`);
    assert.equal(env.GITHUB_REF, 'refs/heads/master');
    assert.equal(env.GITHUB_SHA, plan.toolSha);
    assert.ok(plan.selected.length && plan.cohort?.dependency);
    assert.equal(report.planId, plan.id);
    assert.equal(report.cliSha, plan.cli.sha);

    const reader = (route) => request(route, {token: env.GH_TOKEN});
    const app = preparedAppRequest(env, request);
    const [cli, , proposals] = await Promise.all([
        reader(`/repos/${OWNER}/cli/branches/master`),
        metapackageBaseline(reader, plan.metapackageSha),
        inspectBaselines(plan, reader, env.DEPENDENCY_TRAIN_MAX_RISK || 'low'),
    ]);
    assert.equal(cli.commit.sha, plan.cli.sha, 'CLI baseline advanced');
    assert.deepEqual(proposals, report.proposals, 'Baseline alignment changed');
    assert.equal(proposals.map(({repo}) => repo).join(','), env.DEPENDENCY_BASELINE_REPOSITORIES);
    for (const item of plan.selected) {
        const pr = await reader(`/repos/${OWNER}/${item.repo}/pulls/${item.number}`);
        assert.ok(
            pr.state === 'open' && pr.head.sha === item.sha && pr.base.sha === item.baseSha,
            `${item.repo}#${item.number}: source changed`,
        );
    }

    const publications = [];
    for (const item of proposals) {
        const prefix = `/repos/${OWNER}/${item.repo}`;
        const branch = alignmentBranch(item);
        const [master, matches] = await Promise.all([
            reader(`${prefix}/branches/master`),
            pages(`${prefix}/pulls?state=all&head=${OWNER}:${encodeURIComponent(branch)}`, reader),
        ]);
        assert.equal(master.commit.sha, item.baseSha, `${item.repo}: baseline submodule is stale`);
        assert.ok(matches.length <= 1, `${item.repo}: ambiguous alignment PR`);
        if (matches.length) {
            const [pr] = matches;
            assert.ok(
                pr.state === 'open' && isPreparedSource(pr) && pr.base.sha === item.baseSha,
                `${item.repo}: an alignment PR already exists`,
            );
            const currentLock = JSON.parse(
                await fileAt(item.repo, pr.head.sha, 'package-lock.json', reader),
            );
            const files = await pages(`${prefix}/pulls/${pr.number}/files`, reader);
            assert.deepEqual(
                files.map(({filename}) => filename),
                ['package-lock.json'],
            );
            assert.deepEqual(currentLock, item.lock);
            publications.push({item, existing: pr});
            continue;
        }

        const workflows = await assertPreparedCI(item.repo, item.baseSha, reader);
        assertAppPreparationCI(item.repo, workflows, item);
        const open = await pages(`${prefix}/pulls?state=open&base=master`, reader);
        const readSource = (repo, sha, file) => fileAt(repo, sha, file, reader);
        for (const {name} of item.changes)
            await assertNoCompetingPull(item.repo, name, open, readSource, reader);
        publications.push({item, branch});
    }

    const sources = [];
    for (const {existing, item, branch} of publications) {
        if (existing) {
            sources.push({
                repo: item.repo,
                number: existing.number,
                sha: existing.head.sha,
                baseSha: item.baseSha,
                risk: item.risk,
                profile: item.profile,
            });
            continue;
        }
        const changes = item.changes.map(
            ({name, from, to}) => `- \`${name}\`: \`${from}\` → \`${to}\``,
        );
        const pr = await writePreparedPull(
            item,
            {
                branch,
                title: 'chore(deps): align lockfile with the frozen CLI baseline',
                body: [
                    `Morning detected lockfile drift from CLI baseline \`${plan.cli.sha}\`.`,
                    '',
                    ...changes,
                    '',
                    'The existing dependency declarations allow these versions. Morning verifies this PR together with the rest of the group.',
                ].join('\n'),
            },
            reader,
            app,
        );
        sources.push({...pr, risk: item.risk, profile: item.profile});
    }
    return sources;
}

/** Recompute the allowable lock changes from canonical inputs; do not trust job outputs as proof. */
async function completePlan(plan, sources, request, maxRisk) {
    const proposals = await inspectBaselines(plan, request, maxRisk);
    assert.deepEqual(
        sources.map(({repo}) => repo),
        proposals.map(({repo}) => repo),
        'The candidate must include every proposed alignment exactly once',
    );
    if (!sources.length) return plan;

    const companions = [];
    for (const [index, item] of proposals.entries()) {
        const {repo, baseSha, risk, profile} = item;
        const {number, sha} = sources[index];
        assert.ok(Number.isSafeInteger(number) && number > 0);
        assert.match(sha, SHA);
        const node = plan.graph.find((entry) => entry.repo === repo);
        const prefix = `/repos/${OWNER}/${repo}`;
        const route = `${prefix}/pulls/${number}`;
        const [pr, master, files, manifest, lock] = await Promise.all([
            request(route),
            request(`${prefix}/branches/master`),
            pages(`${route}/files`, request),
            fileAt(repo, sha, 'package.json', request).then(JSON.parse),
            fileAt(repo, sha, 'package-lock.json', request).then(JSON.parse),
        ]);
        assert.ok(pr.number === number && isPreparedSource(pr) && pr.state === 'open' && !pr.draft);
        assert.equal(pr.head.sha, sha);
        assert.equal(pr.head.ref, alignmentBranch(item));
        assert.equal(pr.base.sha, baseSha);
        assert.equal(master.commit.sha, baseSha);
        assert.deepEqual(
            files.map(({filename, status}) => ({filename, status})),
            [{filename: 'package-lock.json', status: 'modified'}],
        );
        assert.deepEqual(manifest, node.manifest);
        assert.deepEqual(lock, item.lock, `${repo}#${number}: alignment lock changed`);
        companions.push({
            repo,
            number,
            sha,
            baseSha,
            manifest,
            risk,
            profile,
            // A transitive source and a baseline PR are both non-consumers under schema 2.
            // Only the latter builds with these independently recomputed direct inputs.
            ...(transitiveGroup(plan)
                ? {
                      alignmentInputs: item.changes.map(({name, to}) => ({name, version: to})),
                  }
                : {}),
        });
    }

    const selected = [...plan.selected, ...companions].sort((a, b) => a.repo.localeCompare(b.repo));
    const graph = plan.graph.map((node) => {
        const companion = companions.find(({repo}) => repo === node.repo);
        return companion ? {...node, sha: companion.sha} : node;
    });
    const cohort = {
        ...plan.cohort,
        requests: selected.map(({repo, number}) => ({repo, number})),
        companions: [...(plan.cohort.companions || []), ...companions.map(({repo}) => repo)].sort(),
    };
    const result = {...plan, graph, selected, cohort};
    result.id = planId(result);
    return validatePlan(result);
}

async function main(env) {
    const plan = read('train-plan.json');
    const maxRisk = env.DEPENDENCY_TRAIN_MAX_RISK || 'low';
    const path = 'dependency-baseline-alignment.json';
    if (process.argv[2] === 'publish') {
        const sources = await publish(plan, read(path), env);
        fs.appendFileSync(
            env.GITHUB_STEP_SUMMARY,
            sources
                .map(
                    ({repo, number}) =>
                        `- Baseline alignment: https://github.com/${OWNER}/${repo}/pull/${number}\n`,
                )
                .join(''),
        );
        fs.appendFileSync(env.GITHUB_OUTPUT, `sources=${JSON.stringify(sources)}\n`);
        return;
    }
    if (process.argv[2] === 'complete') {
        const sources = JSON.parse(env.DEPENDENCY_TRAIN_ALIGNMENT_SOURCES);
        await waitForRefreshedGroup({sources}, github, env.GH_TOKEN);
        write('train-plan.json', await completePlan(plan, sources, github, maxRisk));
        return;
    }
    const proposals = await inspectBaselines(plan, github, maxRisk);
    write(path, {planId: plan.id, cliSha: plan.cli.sha, proposals});
    fs.appendFileSync(
        env.GITHUB_OUTPUT,
        `repositories=${proposals.map(({repo}) => repo).join(',')}\n`,
    );
    fs.appendFileSync(env.GITHUB_STEP_SUMMARY, render(proposals));
}

if (require.main === module)
    main(process.env).catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
    });

module.exports = {completePlan, alignConsumerLocks, inspectBaselines};
