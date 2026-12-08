'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const {createHash} = require('node:crypto');
const {OWNER, github, fileAt, pages, read, write, validatePlan} = require('./common');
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
const {BOT, isPreparedSource} = require('./prepare-policy');
const {assertPreparedCI, assertPreparedDeepCI} = require('./prepare-ci');
const {needsDeepProfile} = require('./deep-profile');
const {assertNoCompetingPull} = require('./prepare-plan');
const {writePreparedPull} = require('./prepare-publish');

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

function providerChange(node, source, cli, mismatch) {
    const name = mismatch.trail;
    const key = `node_modules/${name}`;
    const root = source.packages[''];
    const range = root.dependencies?.[name];
    const old = source.packages[key];
    const provider = cli.packages[lookup(cli, mismatch.context, name)];
    const label = `${node.repo}: ${name}`;

    assert.ok(
        range &&
            !name.startsWith('@diplodoc/') &&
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
    let changes = 0;

    for (;;) {
        try {
            assertSourceBaselines(plan, cli, next, true);
            break;
        } catch (error) {
            const mismatch = error.baselineMismatch;
            if (!mismatch || changes === MAX_EXTRA_DEPENDENCIES) throw error;
            const node = nodes.find(({repo}) => repo === mismatch.repo);
            assert.ok(node && !plan.selected.some(({repo}) => repo === node.repo));
            const current = next.get(node.repo);
            const {change, entry} = providerChange(node, current, cli, mismatch);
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
    return alignConsumerLocks(plan, cli, new Map(locks), {registry: readPolicy(), maxRisk});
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
            ? ['The CLI build waits for these canonical lockfiles to reach master.', '']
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
    const app = (route, options) => request(route, {...options, token: env.TRAIN_GROUP_APP_TOKEN});
    const botRequest = (route, options) =>
        request(route, {...options, token: env.TRAIN_REFRESH_TOKEN});
    const [cli, meta, proposals] = await Promise.all([
        reader(`/repos/${OWNER}/cli/branches/master`),
        reader(`/repos/${OWNER}/diplodoc/branches/master`),
        inspectBaselines(plan, reader, env.DEPENDENCY_TRAIN_MAX_RISK || 'low'),
    ]);
    assert.equal(cli.commit.sha, plan.cli.sha, 'CLI baseline advanced');
    assert.equal(meta.commit.sha, plan.metapackageSha, 'Metapackage advanced');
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
        const id = createHash('sha256')
            .update(JSON.stringify(['baseline', item.repo, item.baseSha, item.lock]))
            .digest('hex')
            .slice(0, 24);
        const branch = `codex/dependency-group-${id}`;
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
            publications.push({existing: pr.html_url});
            continue;
        }

        const workflows = await assertPreparedCI(item.repo, item.baseSha, reader);
        if (needsDeepProfile(item)) assertPreparedDeepCI(item.repo, workflows);
        const open = await pages(`${prefix}/pulls?state=open&base=master`, reader);
        const readSource = (repo, sha, file) => fileAt(repo, sha, file, reader);
        for (const {name} of item.changes)
            await assertNoCompetingPull(item.repo, name, open, readSource, reader);
        publications.push({item, branch});
    }

    const bot = await botRequest('/user');
    assert.equal(bot.login, BOT);
    assert.ok(Number.isSafeInteger(bot.id) && bot.id > 0);
    const urls = [];
    for (const {existing, item, branch} of publications) {
        if (existing) {
            urls.push(existing);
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
                    'The existing dependency declarations allow these versions. After merging this PR, update the metapackage submodules to resume the candidate train.',
                ].join('\n'),
            },
            bot,
            reader,
            app,
            botRequest,
        );
        urls.push(`https://github.com/${OWNER}/${pr.repo}/pull/${pr.number}`);
    }
    return urls;
}

async function main(env) {
    const plan = read('train-plan.json');
    const maxRisk = env.DEPENDENCY_TRAIN_MAX_RISK || 'low';
    const path = 'dependency-baseline-alignment.json';
    if (process.argv[2] === 'publish') {
        const urls = await publish(plan, read(path), env);
        fs.appendFileSync(
            env.GITHUB_STEP_SUMMARY,
            urls.map((url) => `- Baseline alignment: ${url}\n`).join(''),
        );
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

module.exports = {alignConsumerLocks, inspectBaselines};
