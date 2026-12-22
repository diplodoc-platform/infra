const assert = require('node:assert/strict');
const path = require('node:path');
const {apiFixture} = require('../helpers/candidate-api');
const {inspectDirectCli} = require('../../scripts/candidate-train/direct-cli');
const {matchingHold} = require('../../scripts/candidate-train/holds');
const {sourceDependency} = require('../../scripts/candidate-train/cohort');
const {preparationStatus} = require('../../scripts/candidate-train/open-candidate');
const {planTrain} = require('../../scripts/candidate-train/plan');
const {proposalFor, renderProposal} = require('../../scripts/candidate-train/group-proposal');
const {planId, validatePlan} = require('../../scripts/candidate-train/common');
const {revalidateSources} = require('../../scripts/candidate-train/publish');
const {changedInput, automaticGroups} = require('../../scripts/candidate-train/automatic-groups');

const {
    completePlan,
    inspectBaselines,
} = require('../../scripts/candidate-train/baseline-alignment');
const {reviewTarget} = require('../../scripts/candidate-train/approve');
const {alignmentBranch} = require('../../scripts/candidate-train/prepare-policy');

const tests = [];
const test = (name, fn) => tests.push({name, fn});
const env = {
    GITHUB_EVENT_NAME: 'schedule',
    GITHUB_SHA: 'a'.repeat(40),
    DEPENDENCY_TRAIN_SELECTION_MODE: 'cohort',
    DEPENDENCY_TRAIN_REPOSITORIES: 'all',
};
async function inRepository(run) {
    const cwd = process.cwd();
    process.chdir(path.join(__dirname, '../..'));
    try {
        return await run();
    } finally {
        process.chdir(cwd);
    }
}

const select = (api, variables = env, options) =>
    inRepository(() => planTrain(variables, api.request, api.evidence, options));
const revalidate = (plan, variables, api) =>
    inRepository(() => revalidateSources(plan, variables, api.request, api.evidence));

// A metadata-only push can happen either before selection or between its two reads.
function advanceMeta(api, frozenSha, {after = 0, change} = {}) {
    const next = 'e'.repeat(40);
    let reads = 0;
    const prefix = '/repos/diplodoc-platform/diplodoc/';
    const original = api.request;
    api.request = async (path) => {
        if (path === prefix + 'branches/master' && ++reads > after) return {commit: {sha: next}};
        if (!path.startsWith(prefix + 'git/trees/' + next)) return original(path);
        const snapshot = await original(path.replace(next, frozenSha));
        if (path.endsWith('?recursive=1')) change?.(snapshot);
        return snapshot;
    };
}

async function refreshedGroup() {
    const api = apiFixture();
    api.addPull('alpha', 1);
    const plan = await select(api);
    const variables = {
        ...env,
        GITHUB_REPOSITORY: 'diplodoc-platform/infra',
        GITHUB_REF: 'refs/heads/master',
        DEPENDENCY_TRAIN_REFRESH_RECEIPT: JSON.stringify({
            toolSha: plan.toolSha,
            metapackageSha: plan.metapackageSha,
            cliSha: plan.cli.sha,
            dependency: plan.cohort.dependency,
            sources: plan.selected,
            baseline: plan.cohort.baseline || [],
        }),
    };
    return {api, plan, variables};
}

test('Morning keeps the original plan through metadata-only pushes during selection and publish', async () => {
    for (const after of [0, 1, 2]) {
        const {api, plan, variables} = await refreshedGroup();
        advanceMeta(api, plan.metapackageSha, {after});
        const selected = await select(api, variables);
        assert.equal(selected.id, plan.id);
        assert.equal(selected.metapackageSha, plan.metapackageSha);
        assert.deepEqual(selected.graph, plan.graph);
        await revalidate(selected, variables, api);
    }
});

test('Automatic publication without Refresh checks live inputs, and a receipt cannot be rebound', async () => {
    const {api, plan, variables} = await refreshedGroup();
    advanceMeta(api, plan.metapackageSha);
    await revalidate(plan, env, api);
    const changed = {...plan, metapackageSha: 'e'.repeat(40)};
    changed.id = planId(changed);
    await assert.rejects(revalidate(changed, variables, api), /Canonical cohort metapackageSha/);
    const other = await refreshedGroup();
    advanceMeta(other.api, other.plan.metapackageSha, {
        change: ({tree}) => {
            tree[0].sha = 'f'.repeat(40);
        },
    });
    await assert.rejects(revalidate(other.plan, env, other.api), /diplodoc package input changed/);
});

test('Morning rejects a changed gitlink even outside the selected package, including at publication', async () => {
    for (const after of [0, 1, 2]) {
        const {api, plan, variables} = await refreshedGroup();
        advanceMeta(api, plan.metapackageSha, {
            after,
            change: ({tree}) => {
                tree.find((entry) => entry.path === 'packages/unrelated').sha = 'd'.repeat(40);
            },
        });
        const error = /diplodoc package input changed.*packages\/unrelated/;
        if (after === 2)
            await assert.rejects(revalidate(await select(api, variables), variables, api), error);
        else await assert.rejects(select(api, variables), error);
    }
});

test('Morning fails closed on a truncated snapshot and still pins CLI and source heads', async () => {
    const {api, plan, variables} = await refreshedGroup();
    const original = api.request;
    advanceMeta(api, plan.metapackageSha, {
        change: (tree) => {
            tree.truncated = true;
        },
    });
    await assert.rejects(select(api, variables), /Incomplete metapackage tree/);
    api.request = original;
    advanceMeta(api, plan.metapackageSha);
    const advanced = api.request;
    api.request = (path) =>
        path.endsWith('/cli/branches/master') ? {commit: {sha: 'c'.repeat(40)}} : advanced(path);
    await assert.rejects(select(api, variables), /CLI advanced/);
    api.request = advanced;
    const changed = structuredClone(plan);
    changed.selected[0].sha = 'f'.repeat(40);
    changed.id = planId(changed);
    await assert.rejects(revalidate(changed, variables, api), /Canonical cohort selected/);
});

test('Morning batches whole independent groups, rechecks canonical inputs and keeps fallbacks single', async () => {
    const api = apiFixture();
    const first = api.addPull('alpha', 1, {dependency: '@types/a'});
    api.addPull('beta', 2, {dependency: '@types/a'});
    const third = api.addPull('gamma', 3, {dependency: '@types/b'});
    api.addPull('delta', 4, {dependency: '@types/c'});
    const batch = {...env, DEPENDENCY_TRAIN_BATCH_SIZE: '3'};
    const plain = await select(api);
    assert.deepEqual(
        plain.selected.map((item) => item.repo),
        ['alpha', 'beta'],
    );
    assert.equal((await select(api, {...batch, DEPENDENCY_TRAIN_BATCH_SIZE: '1'})).id, plain.id);
    const plan = await select(api, batch, {includeAlternatives: true});
    assert.equal(plan.cohort.batch, true);
    assert.deepEqual(
        plan.selected.map((item) => item.repo),
        ['alpha', 'beta', 'delta', 'gamma'],
    );
    assert.deepEqual(
        plan.cohort.dependency.related.map((item) => item.name),
        ['@types/b', '@types/c'],
    );
    assert.equal(plan.alternatives.length, 2);
    assert.ok(plan.alternatives.every((item) => !item.cohort.batch));
    await revalidate(plan, batch, api);
    await revalidate(plan.alternatives[0], {...batch, TRAIN_GROUP_OFFSET: '1'}, api);
    await assert.rejects(revalidate(plan, env, api), /Canonical cohort/);
    const two = await select(api, {...batch, DEPENDENCY_TRAIN_BATCH_SIZE: '2'});
    assert.equal(two.selected.length, 3);
    const targeted = await select(api, {
        ...batch,
        GITHUB_EVENT_NAME: 'workflow_dispatch',
        DEPENDENCY_TRAIN_COHORT_TARGET: '@types/a@1.1.0',
    });
    assert.equal(targeted.id, plain.id);
    await assert.rejects(select(api, {...batch, DEPENDENCY_TRAIN_BATCH_SIZE: '4'}), /BATCH_SIZE/);
    api.hold(third, plan.cohort.dependency);
    await assert.rejects(revalidate(plan, batch, api));
    assert.equal((await select(api, batch)).selected.length, 0);
    const newer = structuredClone(plan.cohort.dependency);
    newer.related[0].version = '1.2.0';
    api.hold(third, newer);
    assert.deepEqual(
        (await select(api, batch)).selected.map((item) => item.repo),
        ['gamma'],
    );
    third.labels = [];
    api.hold(first, {name: '@types/a', version: '1.1.0'});
    assert.deepEqual(
        (await select(api, batch)).selected.map((item) => item.repo),
        ['delta', 'gamma'],
    );
});

test('Refresh pins the primary while publication rechecks every additional source', async () => {
    const api = apiFixture();
    api.addPull('alpha', 1, {dependency: '@types/a'});
    const secondary = api.addPull('beta', 2, {dependency: '@types/b'});
    const seed = await select(api);
    const sources = seed.selected.map(({repo, number, sha, baseSha}) => ({
        repo,
        number,
        sha,
        baseSha,
    }));
    const receipt = {
        toolSha: seed.toolSha,
        metapackageSha: seed.metapackageSha,
        cliSha: seed.cli.sha,
        dependency: seed.cohort.dependency,
        baseline: [],
        sources: seed.selected,
        previousSources: sources,
    };
    const variables = {
        ...env,
        GITHUB_REPOSITORY: 'diplodoc-platform/infra',
        GITHUB_REF: 'refs/heads/master',
        DEPENDENCY_TRAIN_BATCH_SIZE: '2',
        DEPENDENCY_TRAIN_REFRESH_RECEIPT: JSON.stringify(receipt),
    };
    const plan = await select(api, variables);
    assert.deepEqual(sourceDependency(plan, 'beta'), {name: '@types/b', version: '1.1.0'});
    assert.ok((await preparationStatus(plan, async () => [], undefined, receipt)).available);
    await revalidate(plan, variables, api);
    secondary.head.sha = 'f'.repeat(40);
    await assert.rejects(revalidate(plan, variables, api));
});

test('batch contract rejects overlap, unsafe risk, incomplete sources and disguised linked updates', async () => {
    const api = apiFixture();
    api.addPull('alpha', 1, {dependency: '@types/a'});
    api.addPull('beta', 2, {dependency: '@types/b'});
    const plan = await select(api, {...env, DEPENDENCY_TRAIN_BATCH_SIZE: '2'});
    const change = (mutate) => {
        const copy = structuredClone(plan);
        mutate(copy);
        copy.id = planId(copy);
        assert.throws(() => validatePlan(copy));
    };
    change((p) => delete p.cohort.batch);
    change((p) => Object.assign(p.cohort, {integration: true}));
    change((p) => p.cohort.dependency.related.push({name: '@types/missing', version: '1.1.0'}));
    change((p) => Object.assign(p.selected[1], {risk: 'high', profile: 'document-transform'}));
    change((p) => {
        p.selected.pop();
        p.cohort.requests.pop();
    });
    change((p) => {
        for (const node of [...p.graph, ...p.selected].filter((n) => n.repo === 'alpha'))
            node.manifest.dependencies['@diplodoc/beta'] = '*';
    });
    const tampered = structuredClone(plan);
    tampered.cohort.dependency.related[0].version = '1.1.1';
    assert.throws(() => validatePlan(tampered));
});

test('automatic groups use the complete shared input across more than three repositories', async () => {
    const api = apiFixture();
    for (const [i, repo] of ['alpha', 'beta', 'gamma', 'delta'].entries()) api.addPull(repo, i + 1);
    const plan = await select(api);
    assert.equal(plan.schema, 2);
    assert.equal(plan.selected.length, 4);
    assert.deepEqual(plan.cohort.dependency, {name: '@types/example', version: '1.1.0'});
    await revalidate(plan, env, api);
    const changed = {...env, DEPENDENCY_TRAIN_REPOSITORIES: 'alpha,beta,gamma'};
    await assert.rejects(revalidate(plan, changed, api));
});

test('Morning skips a source hold, selects the next group and resumes after label removal', async () => {
    const api = apiFixture();
    const held = api.addPull('alpha', 1, {dependency: '@types/alpha'});
    api.addPull('beta', 2, {dependency: '@types/beta'});
    const original = await select(api);
    const dependency = {name: '@types/alpha', version: '1.1.0'};
    api.hold(held, dependency);

    const next = await select(api, env, {includeAlternatives: true});
    assert.equal(next.cohort.dependency.name, '@types/beta');
    assert.deepEqual(next.alternatives, []);
    assert.deepEqual(next.automaticGroups.excluded.find(({hold}) => hold)?.hold, {
        repo: 'alpha',
        number: 1,
        dependency,
    });
    await assert.rejects(revalidate(original, env, api), /Canonical cohort/);

    held.labels = [];
    assert.equal((await select(api)).id, original.id);
});

test('a label with an older version or an unrelated author does not pause a new target', async () => {
    const api = apiFixture();
    const pr = api.addPull('alpha', 1, {dependency: '@types/alpha'});
    api.hold(pr, {name: '@types/alpha', version: '1.0.9'});
    assert.equal((await select(api)).schema, 2);
    api.hold(pr, {name: '@types/alpha', version: '1.1.0'}, 'other-bot');
    assert.equal((await select(api)).schema, 2);
});

test('a linked hold matches the exact combination', () => {
    const type = {name: '@types/lodash', version: '4.17.28'};
    const dependency = {...type, related: [{name: 'lodash', version: '4.18.1'}]};
    const hold = {repo: 'alpha', number: 1, dependency};

    assert.equal(matchingHold(dependency, [hold]), hold);
    assert.equal(matchingHold(type, [hold]), undefined);
    assert.equal(matchingHold({...dependency, version: '4.17.29'}, [hold]), undefined);
});

test('Morning direct CLI lane honours a hold on the exact source version', async () => {
    const api = apiFixture();
    const held = api.addPull('cli', 2, {dependency: '@types/alpha', stale: true});
    api.addPull('cli', 3, {dependency: '@types/alpha', targetVersion: '1.1.1', stale: true});
    api.hold(held, {name: '@types/alpha', version: '1.1.0'});

    const rows = await inRepository(() =>
        inspectDirectCli({risk: {maxRisk: 'low'}, prepare: true}, api.request, api.evidence),
    );

    assert.equal(rows[0].hold.number, 2);
    assert.equal(rows[0].refresh, undefined);
    assert.equal(rows[1].refresh.number, 3);
});

test('Morning freezes up to three complete groups from the starting index and verifies the exact winner', async () => {
    const api = apiFixture();
    for (const [index, repo] of ['alpha', 'beta', 'delta', 'gamma'].entries())
        api.addPull(repo, index + 1, {dependency: `@types/${repo}`});

    const plan = await select(api, env, {includeAlternatives: true});
    const available = [plan, ...plan.alternatives];
    assert.deepEqual(
        available.map(({cohort}) => cohort.dependency.name),
        ['@types/alpha', '@types/beta', '@types/delta'],
    );
    for (const [index, attempt] of available.entries())
        await revalidate(attempt, {...env, TRAIN_GROUP_OFFSET: String(index)}, api);
    await assert.rejects(revalidate(available[1], env, api), /Canonical cohort/);
    await assert.rejects(
        revalidate(available[2], {...env, TRAIN_GROUP_OFFSET: '3'}, api),
        /Invalid automatic group offset/,
    );
    await assert.rejects(
        revalidate(
            available[1],
            {...env, TRAIN_GROUP_OFFSET: '1', DEPENDENCY_TRAIN_COHORT_PRS: 'beta#2'},
            api,
        ),
        /Only automatic groups/,
    );

    const shifted = {...env, DEPENDENCY_TRAIN_WAVE: '2'};
    const next = await select(api, shifted, {includeAlternatives: true});
    assert.deepEqual(
        next.alternatives.map(({cohort}) => cohort.dependency.name),
        ['@types/delta', '@types/gamma'],
    );
    await revalidate(next.alternatives[1], {...shifted, TRAIN_GROUP_OFFSET: '2'}, api);
});

test('Morning and its publisher revalidate the refreshed group instead of selecting a new first group', async () => {
    const api = apiFixture();
    api.addPull('alpha', 1, {dependency: '@types/alpha'});
    api.addPull('beta', 2, {dependency: '@types/beta'});
    const [first, second] = await select(api, env, {includeAlternatives: true}).then((plan) => [
        plan,
        ...plan.alternatives,
    ]);
    const sources = second.selected.map(({repo, number, sha, baseSha, risk, profile}) => ({
        repo,
        number,
        sha,
        baseSha,
        risk,
        profile,
    }));
    const refreshed = {
        ...env,
        GITHUB_REPOSITORY: 'diplodoc-platform/infra',
        GITHUB_REF: 'refs/heads/master',
        DEPENDENCY_TRAIN_REFRESH_RECEIPT: JSON.stringify({
            toolSha: env.GITHUB_SHA,
            dependency: second.cohort.dependency,
            baseline: second.cohort.baseline || [],
            sources,
        }),
    };

    const resumed = await select(api, refreshed, {includeAlternatives: true});
    assert.deepEqual(resumed.selected, second.selected);
    assert.deepEqual(resumed.alternatives, [], 'Only the refreshed group can be built');
    await revalidate(resumed, refreshed, api);
    await assert.rejects(revalidate(first, refreshed, api), /Canonical cohort/);

    const changed = JSON.parse(refreshed.DEPENDENCY_TRAIN_REFRESH_RECEIPT);
    changed.sources[0].sha = '9'.repeat(40);
    await assert.rejects(
        revalidate(
            resumed,
            {...refreshed, DEPENDENCY_TRAIN_REFRESH_RECEIPT: JSON.stringify(changed)},
            api,
        ),
        /refreshed sha changed/,
    );
});

test('direct-only helpers keep rejecting transitive updates without a Dependabot source', () => {
    const manifest = {dependencies: {direct: '^1.0.0'}};
    const lock = (direct, transitive) => ({
        packages: {
            'node_modules/direct': {version: direct},
            'node_modules/transitive': {version: transitive},
        },
    });
    const before = lock('1.0.0', '2.0.0');
    assert.deepEqual(changedInput(manifest, manifest, before, lock('1.0.1', '2.0.1')), {
        name: 'direct',
        version: '1.0.1',
    });
    assert.throws(
        () => changedInput(manifest, manifest, before, lock('1.0.0', '2.0.1')),
        /transitive-only/,
    );
});

function addNested(api, repo, number, stale = false, range = '^3.1.0') {
    const pr = api.addPull(repo, number, {stale});
    const node = api.graph.find((item) => item.repo === repo);
    const manifest = {...node.manifest, devDependencies: {parent: '1.0.0', other: '1.0.0'}};
    const nested = (version) => ({
        version,
        resolved: `https://registry.npmjs.org/minimatch/-/minimatch-${version}.tgz`,
        integrity: 'sha512-' + Buffer.alloc(64, 1).toString('base64'),
    });
    const files = (version) => ({
        'package.json': manifest,
        'package-lock.json': {
            lockfileVersion: 3,
            packages: {
                '': manifest,
                'node_modules/minimatch': nested('10.2.6'),
                'node_modules/parent': {
                    version: '1.0.0',
                    dependencies: range ? {minimatch: range} : {},
                },
                'node_modules/parent/node_modules/minimatch': nested(version),
                'node_modules/other': {version: '1.0.0', dependencies: {minimatch: '^3.1.0'}},
                'node_modules/other/node_modules/minimatch': nested(version),
            },
        },
    });
    api.addFiles(repo, node.sha, files('3.1.2'));
    api.addFiles(repo, pr.base.sha, files('3.1.2'));
    const head = files('3.1.5');
    api.addFiles(repo, pr.head.sha, head);
    return {pr, head};
}

function downstreamFixture(range = '^2.0.0', overrides = {}) {
    const api = apiFixture();
    addNested(api, 'alpha', 1);
    const [, beta] = api.graph;
    const cli = api.graph.at(-1);
    const name = '@diplodoc/cut-extension';
    const key = 'node_modules/' + name;
    const version = '2.0.1';
    const entry = (v) => ({
        version: v,
        resolved: 'https://registry.npmjs.org/' + name + '/-/cut-extension-' + v + '.tgz',
        integrity: 'sha512-' + Buffer.alloc(64, Number(v.at(-1))).toString('base64'),
    });
    beta.manifest.dependencies = {'@diplodoc/alpha': '*', [name]: range};
    const files = (node, packages) => ({
        'package.json': node.manifest,
        'package-lock.json': {lockfileVersion: 3, packages: {'': node.manifest, ...packages}},
    });
    const base = files(beta, {
        'node_modules/@diplodoc/alpha': {version: '1.0.0'},
        [key]: entry('2.0.0'),
    });
    api.addFiles('beta', beta.sha, base);
    api.addFiles(
        'cli',
        cli.sha,
        files(cli, {
            ...Object.fromEntries(
                api.graph
                    .slice(0, 4)
                    .map(({manifest}) => ['node_modules/' + manifest.name, manifest]),
            ),
            [key]: {...entry(version), ...overrides},
        }),
    );
    return {api, beta, name, version, base};
}

test('published internal dependencies require an allowed registry identity and unchanged tree', async () => {
    for (const [range, overrides, error] of [
        ['2.0.0', {}, /incoming range excludes/],
        ['^2.0.0', {resolved: 'file:cut-extension.tgz'}, /direct registry dependency/],
        ['^2.0.0', {integrity: 'sha512-invalid'}, /direct registry dependency/],
        ['^2.0.0', {hasInstallScript: true}, /provider metadata or dependencies differ/],
        [
            '*',
            {
                version: '3.0.0',
                resolved:
                    'https://registry.npmjs.org/@diplodoc/cut-extension/-/cut-extension-3.0.0.tgz',
            },
            /non-major upgrade/,
        ],
    ]) {
        const {api} = downstreamFixture(range, overrides);
        const plan = await select(api);
        await assert.rejects(
            inRepository(() => inspectBaselines(plan, api.request, 'high')),
            error,
        );
    }
});

test('Morning re-derives a registry alignment alongside a transitive Dependabot source', async () => {
    const {api, beta, name, version, base} = downstreamFixture();
    const plan = await select(api);
    const proposals = await inRepository(() => inspectBaselines(plan, api.request, 'high'));
    assert.deepEqual(
        proposals.map(({repo, changes}) => ({repo, changes})),
        [{repo: 'beta', changes: [{name, from: '2.0.0', to: version}]}],
    );
    const [item] = proposals;
    const pr = api.addPull('beta', 2, {prepared: alignmentBranch(item)});
    pr.base.repo.full_name = pr.head.repo.full_name;
    pr.user = {login: 'diplodoc-app[bot]', id: 238451397};
    api.addFiles('beta', beta.sha, base);
    const head = {...base, 'package-lock.json': item.lock};
    api.addFiles('beta', pr.head.sha, head);
    const source = {repo: 'beta', number: 2, sha: pr.head.sha};
    const complete = (sources) =>
        inRepository(() => completePlan(plan, sources, api.request, 'high'));
    const result = await complete([source]);
    assert.deepEqual(result.cohort.companions, ['alpha', 'beta']);
    assert.deepEqual(result.selected[0], plan.selected[0]);
    assert.deepEqual(result.selected[1].alignmentInputs, [{name, version}]);
    assert.notEqual(result.id, plan.id);
    await revalidate(result, env, api);
    const review = () =>
        inRepository(() =>
            reviewTarget(
                result.selected[1],
                result,
                async (route) => {
                    if (route === '/graphql')
                        return {
                            data: {
                                repository: {
                                    pullRequest: {
                                        headRefOid: pr.head.sha,
                                        baseRefOid: beta.sha,
                                        reviewDecision: 'REVIEW_REQUIRED',
                                    },
                                },
                            },
                        };
                    if (route.includes('/reviews?')) return [];
                    return api.request(route);
                },
                '',
                api.evidence,
            ),
        );
    assert.equal((await review()).reviewer, 'diplodoc-bot');
    const invalid = structuredClone(result);
    invalid.selected[0].alignmentInputs = result.selected[1].alignmentInputs;
    assert.throws(() => validatePlan(invalid), /Invalid baseline alignment/);
    const forged = structuredClone(result);
    forged.selected[1].alignmentInputs[0].version = '2.0.2';
    await assert.rejects(revalidate(forged, env, api), /Canonical cohort selected changed/);
    await assert.rejects(complete([]), /every proposed alignment/);
    await assert.rejects(complete([{...source, sha: 'b'.repeat(40)}]));
    pr.head.ref = 'codex/dependency-group-' + '0'.repeat(24);
    await assert.rejects(complete([source]));
    await assert.rejects(review(), /Alignment branch changed/);
    pr.head.ref = alignmentBranch(item);
    api.addFiles('beta', pr.head.sha, base);
    await assert.rejects(complete([source]), /alignment lock changed/);
});

test('Morning groups nested copies by exact version, preserves holds and revalidates for publication', async () => {
    const api = apiFixture();
    const {pr} = addNested(api, 'alpha', 1);
    addNested(api, 'beta', 2);
    const target = {name: 'minimatch', version: '3.1.5'};
    const plan = await select(api);
    assert.deepEqual(plan.cohort.dependency, target);
    assert.deepEqual(plan.cohort.companions, ['alpha', 'beta']);
    const summary = renderProposal(await proposalFor(plan, target, env, api.request));
    assert.match(summary, /Selected transitive lockfile updates/);
    assert.ok(summary.includes(pr.head.sha) && summary.includes('beta#2'));
    await revalidate(plan, env, api);
    api.hold(pr, target);
    assert.deepEqual((await select(api)).selected, []);
    await assert.rejects(revalidate(plan, env, api));
    api.hold(pr, {...target, version: '3.1.4'});
    assert.equal((await select(api)).selected.length, 2);
});

test('transitive Refresh cannot omit an outdated direct consumer or manufacture its PR', async () => {
    const api = apiFixture();
    addNested(api, 'alpha', 1, true);
    const refresh = () => select(api, env, {refresh: true, prepareMissing: true});
    assert.equal((await refresh()).group.sources[0].repo, 'alpha');
    assert.deepEqual((await select(api)).selected, []);
    const node = api.graph.find((item) => item.repo === 'beta');
    const manifest = {...node.manifest, dependencies: {minimatch: '^3.1.0'}};
    api.addFiles('beta', node.sha, {
        'package.json': manifest,
        'package-lock.json': {
            lockfileVersion: 3,
            packages: {'': manifest, 'node_modules/minimatch': {version: '3.1.2'}},
        },
    });
    const result = await refresh();
    assert.equal(result.group, null);
    assert.match(result.blockedGroups[0].reason, /beta/);
});

test('transitive selection rejects multiple targets, incompatible ranges, hidden edits and unreachable copies', async () => {
    for (const range of ['3.1.2', null]) {
        const api = apiFixture();
        addNested(api, 'alpha', 1, false, range);
        const result = await select(api);
        assert.deepEqual(result.selected, []);
        assert.match(result.excluded[0].reason, range ? /parent range/ : /Unreachable/);
    }
    for (const change of [
        (p) => (p['node_modules/other/node_modules/minimatch'].version = '3.1.6'),
        (p) => (p['node_modules/parent'].integrity = 'unexpected'),
        (p) =>
            (p['node_modules/parent/node_modules/minimatch'].resolved =
                'https://invalid.example/file'),
        (p) => (p['node_modules/parent/node_modules/minimatch'].integrity = ''),
        (p) => (p['node_modules/other/node_modules/minimatch'].version = '3.1.1'),
    ]) {
        const api = apiFixture();
        const {pr, head} = addNested(api, 'alpha', 1);
        change(head['package-lock.json'].packages);
        api.addFiles('alpha', pr.head.sha, head);
        assert.deepEqual((await select(api)).selected, []);
    }
});

test('Morning accepts a complete group with an Any source rule and revalidates its exact heads', async () => {
    const api = apiFixture();
    for (const [i, repo] of ['alpha', 'beta', 'gamma', 'delta'].entries()) api.addPull(repo, i + 1);
    api.evidence.fetchRequiredChecks = async (_token, _owner, repo) => [
        {context: 'Quality', appId: repo === 'delta' ? null : 15368},
    ];

    const plan = await select(api);
    assert.equal(plan.selected.length, 4);
    await revalidate(plan, env, api);

    const currentRuns = api.evidence.fetchCheckRuns;
    api.evidence.fetchCheckRuns = (token, owner, repo, head) =>
        currentRuns(token, owner, repo, repo === 'delta' ? 'b'.repeat(40) : head);
    await assert.rejects(revalidate(plan, env, api));
    assert.deepEqual((await select(api)).selected, []);
});

test('risk defaults to low; automatic fallback prioritizes whole groups and exact dispatch selects one risk', async () => {
    const api = apiFixture();
    api.addPull('alpha', 1, {dependency: 'vitest'});
    api.addPull('beta', 2, {day: 2});
    const fallback = {...env, DEPENDENCY_TRAIN_MAX_RISK: 'critical'};
    const exact = {
        ...env,
        GITHUB_EVENT_NAME: 'workflow_dispatch',
        DEPENDENCY_TRAIN_RISK_LEVEL: 'medium',
    };

    const defaultPlan = await select(api);
    assert.equal(defaultPlan.selected[0].repo, 'beta');
    assert.equal(defaultPlan.automaticGroups.groups.length, 1);

    const fallbackPlan = await select(api, fallback);
    assert.deepEqual(
        fallbackPlan.automaticGroups.groups.map(({risk}) => risk),
        ['low', 'medium'],
    );
    assert.equal(fallbackPlan.selected[0].repo, 'beta');

    const manual = await select(api, exact);
    assert.equal(manual.selected[0].repo, 'alpha');
    assert.equal(manual.selected[0].profile, 'toolchain');
    await revalidate(manual, exact, api);
    await assert.rejects(revalidate(manual, env, api));

    const downgraded = structuredClone(manual);
    Object.assign(downgraded.selected[0], {risk: 'low', profile: 'standard'});
    assert.notEqual(planId(downgraded), manual.id);
    assert.throws(() => validatePlan(downgraded));
    await assert.rejects(select(api, {...fallback, DEPENDENCY_TRAIN_MAX_RISK: 'constructor'}));
    await assert.rejects(select(api, {...exact, GITHUB_EVENT_NAME: 'schedule'}));
});

test('an exact group may combine sources of different risk and keeps the maximum', () => {
    const input = {name: 'shared', version: '1.1.0'};
    const inventory = [
        {repo: 'alpha', number: 1, risk: 'low', createdAt: '2026-11-01'},
        {repo: 'beta', number: 2, risk: 'critical', createdAt: '2026-11-02'},
    ];
    const graph = inventory.map(({repo}) => ({repo, manifest: {dependencies: {shared: '^1'}}}));
    const inputs = new Map(inventory.map(({repo, number}) => [`${repo}#${number}`, input]));
    const {groups} = automaticGroups(graph, inventory, inputs, ['alpha', 'beta']);

    assert.equal(groups[0].risk, 'critical');
    assert.equal(groups[0].requests.length, 2);
});

test('a missing or conflicting consumer blocks the entire automatic group', async () => {
    for (const conflicting of [false, true]) {
        const api = apiFixture();
        for (const [i, repo] of ['alpha', 'beta', 'gamma', 'delta'].entries())
            api.addPull(
                repo,
                i + 1,
                repo === 'delta' ? {targetVersion: conflicting ? '1.2.0' : '1.1.0'} : {},
            );
        if (!conflicting)
            api.evidence.fetchCheckRuns = async (_token, _owner, repo, sha) => ({
                check_runs:
                    repo === 'delta'
                        ? []
                        : [
                              {
                                  id: 1,
                                  name: 'Quality',
                                  app: {id: 15368},
                                  head_sha: sha,
                                  status: 'completed',
                                  conclusion: 'success',
                              },
                          ],
            });
        const plan = await select(api);
        assert.equal(plan.selected.length, 0);
        assert.ok(plan.automaticGroups.excluded.length > 0);
    }
});

test('ambiguity and a narrowed allowlist never silently shrink a group', () => {
    const graph = ['alpha', 'beta'].map((repo) => ({
        repo,
        manifest: {devDependencies: {shared: '^1'}},
    }));
    const item = (repo, number) => ({repo, number, createdAt: '2026-11-01T00:00:00Z'});
    const input = {name: 'shared', version: '1.1.0'};
    const inventory = [item('alpha', 1), item('alpha', 2), item('beta', 3)];
    const inputs = new Map(inventory.map((node) => [`${node.repo}#${node.number}`, input]));
    assert.equal(automaticGroups(graph, inventory, inputs, ['alpha', 'beta']).groups.length, 0);
    assert.equal(automaticGroups(graph, inventory.slice(1), inputs, ['alpha']).groups.length, 0);
});

test('single-input selection rejects grouped changes and floating/prerelease lock versions', () => {
    const pkg = {devDependencies: {one: '^1', two: '^1'}};
    const lock = (one, two) => ({
        packages: {'node_modules/one': {version: one}, 'node_modules/two': {version: two}},
    });
    assert.deepEqual(changedInput(pkg, pkg, lock('1.0.0', '1.0.0'), lock('1.1.0', '1.0.0')), {
        name: 'one',
        version: '1.1.0',
    });
    assert.throws(() => changedInput(pkg, pkg, lock('1.0.0', '1.0.0'), lock('1.1.0', '1.1.0')));
    assert.throws(() =>
        changedInput(pkg, pkg, lock('1.0.0', '1.0.0'), lock('1.1.0-beta.1', '1.0.0')),
    );
});

test('already updated consumers remain frozen in a complete automatic group', async () => {
    const api = apiFixture();
    for (const [i, repo] of ['alpha', 'beta', 'gamma'].entries()) api.addPull(repo, i + 1);
    const delta = api.graph.find((node) => node.repo === 'delta');
    const manifest = {...delta.manifest, devDependencies: {'@types/example': '^1.1.0'}};
    api.addFiles('delta', delta.sha, {
        'package.json': manifest,
        'package-lock.json': {
            lockfileVersion: 3,
            packages: {'': manifest, 'node_modules/@types/example': {version: '1.1.0', dev: true}},
        },
    });
    const plan = await select(api);
    assert.equal(plan.schema, 2);
    assert.equal(plan.selected.length, 3);
    assert.deepEqual(plan.cohort.baseline, [{repo: 'delta', sha: delta.sha}]);
    await revalidate(plan, env, api);
    api.addFiles('delta', delta.sha, {
        'package.json': manifest,
        'package-lock.json': {
            lockfileVersion: 3,
            packages: {'': manifest, 'node_modules/@types/example': {version: '1.0.0', dev: true}},
        },
    });
    await assert.rejects(revalidate(plan, env, api));
});

test('unchanged consumers cannot hide missing target versions or stale master snapshots', () => {
    const graph = ['alpha', 'beta'].map((repo) => ({
        repo,
        sha: repo,
        manifest: {devDependencies: {shared: '^1'}},
    }));
    const item = {repo: 'alpha', number: 1, createdAt: '2026-11-01T00:00:00Z'};
    const inputs = new Map([['alpha#1', {name: 'shared', version: '1.1.0'}]]);
    for (const current of [
        {version: '1.0.0', sha: 'beta'},
        {version: '1.1.0', sha: 'old'},
    ]) {
        assert.equal(
            automaticGroups(graph, [item], inputs, ['alpha'], new Map([['beta:shared', current]]))
                .groups.length,
            0,
        );
    }
});

test('linked sources require every consumer, exact versions and a separate rollout switch', async () => {
    const api = apiFixture();
    function lock(manifest, entries) {
        return {
            lockfileVersion: 3,
            packages: {
                '': manifest,
                ...Object.fromEntries(
                    Object.entries(entries).map(([name, version]) => [
                        `node_modules/${name}`,
                        {version, dev: true},
                    ]),
                ),
            },
        };
    }

    function inputs(repo, before, after, number) {
        const node = api.graph.find((it) => it.repo === repo);
        const manifest = {
            ...node.manifest,
            devDependencies: Object.fromEntries(
                Object.keys(before).map((name) => [name, '^4.0.0']),
            ),
        };
        const pr = number && api.addPull(repo, number);
        api.addFiles(repo, node.sha, {
            'package.json': manifest,
            'package-lock.json': lock(manifest, before),
        });
        if (pr)
            api.addFiles(repo, pr.head.sha, {
                'package.json': manifest,
                'package-lock.json': lock(manifest, after),
            });
    }

    inputs(
        'alpha',
        {lodash: '4.17.1', '@types/lodash': '4.17.1'},
        {lodash: '4.17.2', '@types/lodash': '4.17.2'},
        1,
    );
    inputs('beta', {'@types/lodash': '4.17.1'}, {'@types/lodash': '4.17.2'}, 2);
    inputs('gamma', {lodash: '4.17.2', '@types/lodash': '4.17.2'});
    const enabled = {
        ...env,
        DEPENDENCY_TRAIN_MAX_RISK: 'medium',
        DEPENDENCY_TRAIN_LINKED_UPDATES_ENABLED: 'true',
    };
    const plan = await select(api, enabled);

    assert.deepEqual(plan.cohort.dependency, {
        name: '@types/lodash',
        version: '4.17.2',
        related: [{name: 'lodash', version: '4.17.2'}],
    });
    assert.deepEqual(
        plan.selected.map(({repo}) => repo),
        ['alpha', 'beta'],
    );
    assert.deepEqual(
        plan.cohort.baseline.map(({repo}) => repo),
        ['gamma'],
    );
    await revalidate(plan, enabled, api);

    const blocked = await select(api, {
        ...enabled,
        DEPENDENCY_TRAIN_LINKED_UPDATES_ENABLED: 'false',
    });
    assert.deepEqual(blocked.selected, []);
    inputs('gamma', {lodash: '4.17.1', '@types/lodash': '4.17.2'});
    assert.deepEqual((await select(api, enabled)).selected, []);
    await assert.rejects(revalidate(plan, enabled, api));
});

module.exports = {tests};
