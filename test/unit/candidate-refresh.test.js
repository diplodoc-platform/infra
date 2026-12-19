const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {mock} = require('node:test');
const {apiFixture} = require('../helpers/candidate-api');
const {mismatchEvidence, mismatchRequest} = require('./candidate-deep-profile.test');
const {generateLock, validateProposal} = require('../../scripts/candidate-train/prepare-lock');
const {planTrain, assess} = require('../../scripts/candidate-train/plan');
const {
    assertNoCompetingPull,
    closeReplacedPull,
} = require('../../scripts/candidate-train/prepare-plan');
const {
    preparedBranch,
    preparation,
    verifyRegistryChanges,
} = require('../../scripts/candidate-train/prepare-policy');
const {
    applyRefresh,
    closeObsoleteSources,
    inTemporaryDirectory,
} = require('../../scripts/candidate-train/refresh');

const tests = [];
const test = (name, fn) => tests.push({name, fn});
const sha = (character) => character.repeat(40);
const namespace = 'diplodoc-platform';
const env = {
    GITHUB_EVENT_NAME: 'schedule',
    GITHUB_SHA: sha('a'),
    DEPENDENCY_TRAIN_SELECTION_MODE: 'cohort',
    DEPENDENCY_TRAIN_REPOSITORIES: 'all',
};

test('Refresh retries temporary cleanup and keeps the operation result if ENOTEMPTY persists', async () => {
    const directories = [];
    const remove = fs.rmSync;
    const cleanupError = Object.assign(new Error('directory not empty after retries'), {
        code: 'ENOTEMPTY',
    });
    const warn = mock.method(console, 'warn', () => {});
    const cleanup = mock.method(fs, 'rmSync', (directory, options) => {
        if (!directories.includes(directory)) return remove(directory, options);
        assert.equal(options.recursive, true);
        assert.ok(options.maxRetries > 0);
        throw cleanupError;
    });
    try {
        assert.equal(
            await inTemporaryDirectory((directory) => {
                directories.push(directory);
                return 'tree already verified';
            }),
            'tree already verified',
        );

        const verificationError = new Error('rebase tree differs');
        await assert.rejects(
            inTemporaryDirectory((directory) => {
                directories.push(directory);
                throw verificationError;
            }),
            (error) => error === verificationError,
        );
        assert.equal(warn.mock.callCount(), 2);
    } finally {
        cleanup.mock.restore();
        warn.mock.restore();
        for (const directory of directories) remove(directory, {recursive: true, force: true});
    }
});

async function select(api, variables = env, {refresh = true, ...options} = {}) {
    const cwd = process.cwd();
    process.chdir(path.join(__dirname, '../..'));

    try {
        return await planTrain(variables, api.request, api.evidence, {refresh, ...options});
    } finally {
        process.chdir(cwd);
    }
}

test('Refresh skips the held source group before rebase and selects a different group', async () => {
    const api = apiFixture();
    const held = api.addPull('alpha', 1, {dependency: '@types/alpha', stale: true});
    api.addPull('beta', 2, {dependency: '@types/beta', stale: true});
    api.hold(held, {name: '@types/alpha', version: '1.1.0'});
    const examined = [];

    const result = await select(api, env, {
        isEmptyRebase: ({repo}) => {
            examined.push(repo);
            return false;
        },
    });

    assert.equal(result.group.dependency.name, '@types/beta');
    assert.deepEqual(examined, ['beta']);
    assert.match(result.blockedGroups.find(({hold}) => hold).reason, /alpha#1/);
});

test('Refresh checks stale PRs against the current package version rather than the old PR version', async () => {
    const api = apiFixture();
    const stale = api.addPull('alpha', 1, {stale: true});
    api.addPull('beta', 2);
    const alpha = api.graph.find(({repo}) => repo === 'alpha');
    const current = {
        ...alpha.manifest,
        version: '1.0.1',
        devDependencies: {'@types/example': '^1.0.0'},
    };
    const lock = (manifest) => ({
        lockfileVersion: 3,
        packages: {'': manifest, 'node_modules/@types/example': {version: '1.0.0'}},
    });
    api.addFiles('alpha', alpha.sha, {'package.json': current, 'package-lock.json': lock(current)});

    const plan = await select(api);
    assert.equal(plan.group.dependency.name, '@types/example');
    assert.equal(plan.group.sources[0].sha, stale.head.sha);
    assert.equal(plan.group.sources[0].refreshTo, alpha.sha);
    assert.equal((await select(api, env, {refresh: false})).selected.length, 0);

    const request = api.request;
    api.request = async (route) =>
        route.endsWith('/alpha/branches/master') ? {commit: {sha: sha('e')}} : request(route);
    api.addFiles('alpha', sha('e'), {'package.json': {...current, version: '1.0.2'}});

    const unsynced = await select(api);
    assert.equal(unsynced.group, null);
    assert.match(unsynced.excluded[0].reason, /Update metapackage submodules/);

    api.addFiles('alpha', sha('e'), {'package.json': {...current, devDependencies: {}}});
    assert.match((await select(api)).excluded[0].reason, /no longer a direct dependency/);
});

test('refresh selects stale PRs only in a complete group and Morning still requires current heads', async () => {
    const api = apiFixture();
    const stale = api.addPull('alpha', 1, {stale: true});
    api.addPull('beta', 2);
    const plan = () => select(api);

    assert.equal((await plan()).group.dependency.name, '@types/example');
    assert.deepEqual(
        (await plan()).group.sources.map((item) => [item.repo, Boolean(item.refreshTo)]),
        [
            ['alpha', true],
            ['beta', false],
        ],
    );
    assert.equal((await select(api, env, {refresh: false})).selected.length, 0);
    assert.equal((await select(api, {...env, DEPENDENCY_TRAIN_REPOSITORIES: 'alpha'})).group, null);

    stale.rebaseable = false;
    assert.equal((await plan()).group, null);
    stale.rebaseable = true;
    stale.commits = 2;
    assert.equal((await plan()).group, null);
});

test('only Refresh can rebase a stale native source with a completed failed required check', async () => {
    const api = apiFixture();
    const pr = api.addPull('alpha', 1, {stale: true});
    const current = api.addPull('beta', 2, {dependency: '@types/other'});
    const fetchChecks = api.evidence.fetchCheckRuns;
    let update = {conclusion: 'failure'};
    api.evidence.fetchCheckRuns = async (...args) => {
        const checks = await fetchChecks(...args);
        Object.assign(checks.check_runs[0], update);
        return checks;
    };

    assert.deepEqual(
        (await select(api)).group.sources.map((item) => item.sha),
        [pr.head.sha],
    );
    assert.deepEqual((await select(api, env, {refresh: false})).selected, []);
    assert.equal(
        (await select(api, env, {includeCurrent: true})).group.sources[0].sha,
        pr.head.sha,
    );
    assert.equal(current.base.sha, api.graph.find((node) => node.repo === 'beta').sha);
    for (update of [
        {status: 'in_progress'},
        {conclusion: 'skipped'},
        {conclusion: 'cancelled'},
        {head_sha: sha('f')},
        {app: {id: 42}},
    ]) {
        assert.equal((await select(api)).group, null);
    }
    update = {conclusion: 'failure'};
    pr.rebaseable = false;
    assert.equal((await select(api)).group, null);
    pr.rebaseable = true;
    api.evidence.fetchRequiredChecks = async () => [];
    assert.equal((await select(api)).group, null);
});

test('Refresh retries a failed comparison only after successful builds on the same attempt', async () => {
    const api = apiFixture();
    const pr = api.addPull('alpha', 1, {stale: true, dependency: 'postcss'});
    const source = {repo: 'alpha', sha: pr.head.sha, profile: 'document-transform'};
    const evidence = mismatchEvidence(source, sha('a'));
    const request = mismatchRequest(source, evidence, api.request);
    const jobs = [evidence.prepare, ...evidence.producers].map((job) => ({
        ...job,
        status: 'completed',
        conclusion: 'success',
    }));
    jobs.push({...evidence.check, id: 123});
    api.request = async (route) =>
        route.endsWith('/attempts/2/jobs?per_page=100&page=1') ? {jobs} : request(route);
    const fetchChecks = api.evidence.fetchCheckRuns;
    api.evidence.fetchCheckRuns = async (...args) => {
        const checks = await fetchChecks(...args);
        checks.check_runs.push(evidence.check);
        return checks;
    };
    const high = {...env, DEPENDENCY_TRAIN_MAX_RISK: 'high'};
    assert.equal((await select(api, high)).group.sources[0].sha, pr.head.sha);
    assert.equal((await select(api, high, {refresh: false})).selected.length, 0);
    jobs[3].id++;
    assert.equal((await select(api, high)).group, null);
    jobs[3].id--;
    jobs[1].conclusion = 'failure';
    assert.equal((await select(api, high)).group, null);
    jobs[1].conclusion = 'success';
    jobs[2].head_sha = sha('b');
    assert.equal((await select(api, high)).group, null);
});

function stalePreparedProfile() {
    const api = apiFixture();
    const dependency = {name: 'postcss', version: '1.1.0'};
    const pr = api.addPull('alpha', 1, {
        dependency: dependency.name,
        prepared: preparedBranch(dependency),
        stale: true,
    });
    const source = {repo: 'alpha', sha: pr.head.sha, profile: 'document-transform'};
    const evidence = mismatchEvidence(source, sha('a'));
    const request = mismatchRequest(source, evidence, api.request);
    const step = (name, conclusion = 'success') => ({name, status: 'completed', conclusion});
    const jobs = [evidence.prepare, ...evidence.producers, evidence.check].map((job) => ({
        ...job,
        run_id: 42,
        run_attempt: 2,
        status: 'completed',
        conclusion: 'success',
    }));
    Object.assign(jobs[2], {
        conclusion: 'failure',
        steps: [
            step('Run standalone candidate checks'),
            step('Build candidate testpack dependency graph'),
            step('Run changed package tests in metapackage context', 'failure'),
        ],
    });
    Object.assign(jobs[3], {
        id: 123,
        conclusion: 'failure',
        steps: [step('Require complete builds', 'failure')],
    });
    api.request = async (route) =>
        route.endsWith('/attempts/2/jobs?per_page=100&page=1') ? {jobs} : request(route);
    const fetchChecks = api.evidence.fetchCheckRuns;
    api.evidence.fetchCheckRuns = async (...args) => {
        const checks = await fetchChecks(...args);
        checks.check_runs.push(evidence.check);
        return checks;
    };
    const plan = (refresh = true) =>
        select(
            api,
            {...env, DEPENDENCY_TRAIN_MAX_RISK: 'high'},
            {
                refresh,
                prepareMissing: refresh,
                includeCurrent: true,
            },
        );
    return {api, pr, jobs, plan, evidence, dependency};
}

test('Refresh rebases an existing prepared lock update after a workspace test failure without accepting the old check', async () => {
    const {api, pr, plan, dependency} = stalePreparedProfile();
    const current = api.graph.find(({repo}) => repo === 'alpha').sha;
    const result = await plan();
    assert.deepEqual(result.group?.dependency, dependency, JSON.stringify(result.excluded));
    assert.equal(result.group.sources.length, 1);
    const [item] = result.group.sources;
    assert.equal(item.prepared, true);
    assert.equal(item.sha, pr.head.sha);
    assert.equal(item.refreshTo, current);
    assert.deepEqual((await plan(false)).selected, []);
    pr.base.sha = current;
    assert.equal((await plan()).group, null);
    assert.deepEqual((await plan(false)).selected, []);
});

test('Refresh rejects unrelated failures, incomplete job evidence and unverified prepared sources', async () => {
    for (const mutate of [
        ({jobs}) => {
            jobs[1].conclusion = 'failure';
        },
        ({jobs}) => {
            jobs[2].steps[2].name = 'Run standalone candidate checks';
        },
        ({jobs}) => {
            jobs[2].steps[0].conclusion = 'failure';
        },
        ({jobs}) => {
            jobs[2].steps.pop();
        },
        ({jobs}) => {
            jobs[2].run_attempt++;
        },
        ({jobs}) => {
            jobs[2].head_sha = sha('e');
        },
        ({jobs}) => {
            jobs[3].id++;
        },
        ({jobs}) => {
            jobs[3].steps = [];
        },
        ({jobs}) => {
            jobs.push(jobs[2]);
        },
        ({pr}) => {
            pr.rebaseable = false;
        },
        ({pr}) => {
            pr.head.ref = preparedBranch({name: 'postcss', version: '1.2.0'});
        },
        ({api, pr, dependency}) => api.hold(pr, dependency),
        ({api}) => {
            api.evidence.fetchRequiredChecks = async () => [{context: 'Other', appId: 15368}];
        },
        ({evidence}) => {
            evidence.check.app.id = 42;
        },
    ]) {
        const fixture = stalePreparedProfile();
        mutate(fixture);
        assert.equal((await fixture.plan()).group, null, String(mutate));
    }
});

test('a proved baseline mismatch makes a stale source eligible only for Refresh', async () => {
    const api = apiFixture();
    const pr = api.addPull('alpha', 1, {stale: true, dependency: 'postcss'});
    const source = {
        repo: 'alpha',
        number: pr.number,
        sha: pr.head.sha,
        baseSha: pr.base.sha,
        refreshTo: api.graph.find(({repo}) => repo === 'alpha').sha,
        risk: 'high',
        profile: 'document-transform',
    };
    const meta = sha('a');
    const evidence = mismatchEvidence(source, meta);
    api.request = mismatchRequest(source, evidence, api.request);
    const fetchChecks = api.evidence.fetchCheckRuns;
    api.evidence.fetchCheckRuns = async (...args) => {
        const checks = await fetchChecks(...args);
        return {...checks, check_runs: [...checks.check_runs, evidence.check]};
    };
    const high = {...env, DEPENDENCY_TRAIN_MAX_RISK: 'high'};

    const refresh = await select(api, high);
    assert.deepEqual(refresh.group.sources, [source]);
    assert.equal((await select(api, high, {refresh: false})).selected.length, 0);
    evidence.artifact.expired = true;
    assert.equal((await select(api, high)).group, null);
    evidence.artifact.expired = false;
    pr.rebaseable = false;
    assert.equal((await select(api, high)).group, null);
});

test('Refresh drops the first group when its only source would rebase empty', async () => {
    const api = apiFixture();
    const obsolete = api.addPull('alpha', 1, {stale: true});
    api.addPull('beta', 2, {stale: true, dependency: '@types/other'});
    assert.equal((await select(api)).group.dependency.name, '@types/example');

    const inspected = [];
    const result = await select(api, env, {
        isEmptyRebase: async (source) => {
            inspected.push(source.repo);
            return source.sha === obsolete.head.sha;
        },
    });
    assert.deepEqual(inspected, ['alpha', 'beta']);
    assert.deepEqual(
        result.obsolete.map(({number, sha}) => ({number, sha})),
        [{number: 1, sha: obsolete.head.sha}],
    );
    assert.equal(result.group.dependency.name, '@types/other');
    assert.deepEqual(
        result.group.sources.map(({repo}) => repo),
        ['beta'],
    );

    const targeted = await select(api, env, {
        includeCurrent: true,
        target: '@types/example@1.1.0',
        isEmptyRebase: async (source) => source.sha === obsolete.head.sha,
    });
    assert.equal(targeted.group, null);
    assert.deepEqual(targeted.obsolete, result.obsolete);
});

test('Refresh rechecks cohort completeness after dropping an empty source', async () => {
    const api = apiFixture();
    api.addPull('alpha', 1, {stale: true});
    api.addPull('beta', 2, {stale: true});
    const result = await select(api, env, {
        isEmptyRebase: async ({repo}) => repo === 'alpha',
    });

    assert.equal(result.obsolete.length, 1);
    assert.equal(result.group, null);
    assert.match(result.blockedGroups[0].reason, /Missing or ambiguous eligible PRs: alpha/);
});

function installFixture(api, repo, name, range = '^1.0.0') {
    const item = api.graph.find((node) => node.repo === repo);
    item.manifest.devDependencies[name] = range;
    api.addFiles(repo, item.sha, {
        'package.json': item.manifest,
        'package-lock.json': {
            lockfileVersion: 3,
            packages: {'': item.manifest, [`node_modules/${name}`]: {version: '1.0.0', dev: true}},
        },
    });
}

test('prepares only one viable group, honours ranges and leaves default Refresh unchanged', async () => {
    const api = apiFixture();
    api.addPull('alpha', 1);
    api.addPull('beta', 2, {dependency: '@types/other'});
    installFixture(api, 'gamma', '@types/example', '~1.0.0');
    installFixture(api, 'delta', '@types/other');

    assert.equal((await select(api)).group, null);
    const result = await select(api, env, {prepareMissing: true});
    assert.equal(result.group.dependency.name, '@types/other');
    assert.deepEqual(
        result.group.missing.map(({repo}) => repo),
        ['delta'],
    );
    assert.match(result.preparationBlocked[0].reason, /ranges do not allow/);
    const targeted = await select(api, env, {prepareMissing: true, target: '@types/example@1.1.0'});
    assert.equal(targeted.group, null);
    assert.match(targeted.preparationBlocked[0].reason, /ranges do not allow/);

    installFixture(api, 'gamma', '@types/example');
    api.requests.length = 0;
    const first = await select(api, env, {prepareMissing: true});
    assert.equal(first.group.dependency.name, '@types/example');
    assert.deepEqual(
        first.group.missing.map(({repo}) => repo),
        ['gamma'],
    );
    assert.ok(!api.requests.some((route) => route.includes('/delta/pulls?state=all')));
});

test('does not duplicate a pending update with the same dependency, even if CI is red', async () => {
    const api = apiFixture();
    api.addPull('alpha', 1);
    const existing = api.addPull('beta', 2);
    existing.user.login = 'someone';
    const options = {prepareMissing: true};

    const plan = await select(api, env, options);
    assert.equal(plan.group, null);
    assert.match(plan.preparationBlocked[0].reason, /beta#2 already changes/);
});

test('an addressed red exact-pin seed supplies a target but never enters the candidate sources', async () => {
    const api = apiFixture();
    const seed = api.addPull('alpha', 7, {dependency: 'slugify', targetVersion: '1.0.1'});
    installFixture(api, 'alpha', 'slugify', '1.0.0');
    installFixture(api, 'beta', 'slugify', '1.0.0');
    installFixture(api, 'gamma', 'slugify');
    const before = api.graph.find(({repo}) => repo === 'alpha').manifest;
    const after = {...before, devDependencies: {slugify: '1.0.1'}};
    api.addFiles('alpha', seed.head.sha, {
        'package.json': after,
        'package-lock.json': {
            lockfileVersion: 3,
            packages: {
                '': after,
                'node_modules/slugify': {
                    version: '1.0.1',
                    resolved: 'https://registry.npmjs.org/slugify/-/slugify-1.0.1.tgz',
                    integrity: `sha512-${Buffer.alloc(64).toString('base64')}`,
                },
            },
        },
    });

    const settings = {...env, DEPENDENCY_TRAIN_MAX_RISK: 'high'};
    const addressed = {prepareMissing: true, target: 'slugify@1.0.1'};
    assert.equal((await select(api, settings, {prepareMissing: true})).group, null);
    const result = await select(api, settings, addressed);
    const {group} = result;
    assert.ok(group, JSON.stringify(result));
    assert.deepEqual(group.pinSeed, {
        repo: 'alpha',
        number: 7,
        sha: seed.head.sha,
        baseSha: seed.base.sha,
    });
    assert.deepEqual(group.sources, []);
    assert.deepEqual(
        group.missing.map(({repo}) => repo),
        ['alpha', 'beta', 'gamma'],
    );

    const human = api.addPull('beta', 8, {dependency: 'slugify', targetVersion: '1.0.1'});
    human.user.login = 'maintainer';
    const blocked = await select(api, settings, addressed);
    assert.equal(blocked.group, null);
    assert.match(blocked.preparationBlocked[0].reason, /beta#8 already changes slugify/);
});

test('Morning with an exact target cannot select a different ready group', async () => {
    const api = apiFixture();
    api.addPull('alpha', 1);
    const settings = {
        ...env,
        GITHUB_EVENT_NAME: 'workflow_dispatch',
        DEPENDENCY_TRAIN_COHORT_TARGET: '@types/missing@1.1.0',
    };
    assert.equal((await select(api, settings, {refresh: false})).selected.length, 0);
    settings.DEPENDENCY_TRAIN_COHORT_TARGET = '@types/example@1.1.0';
    const plan = await select(api, settings, {refresh: false});
    assert.deepEqual(plan.cohort.dependency, {name: '@types/example', version: '1.1.0'});
});

test('a same-version feature may coexist with a fresh lock-only PR, never substitute for it', async () => {
    const name = '@gravity-ui/icons';
    const current = sha('a'),
        base = sha('b'),
        head = sha('c');
    const proposed = {baseSha: current, dependency: {name, version: '2.24.1'}};
    const pr = {
        number: 529,
        user: {type: 'User', login: 'maintainer'},
        labels: [],
        base: {ref: 'master', sha: current},
        head: {
            sha: head,
            ref: 'codex/client-v6-source',
            repo: {full_name: 'diplodoc-platform/client'},
        },
    };
    const files = ['package.json', 'package-lock.json', 'src/client/app.tsx'].map((filename) => ({
        filename,
        status: 'modified',
    }));
    const request = async (route) =>
        route.includes('/compare/') ? {merge_base_commit: {sha: base}} : files;
    const ranges = {[current]: '^2.11.0', [base]: '^2.11.0', [head]: '^2.22.0'};
    const versions = {[base]: '2.24.0', [head]: '2.24.1'};
    const read = (_repo, ref, file) =>
        JSON.stringify(
            file === 'package.json'
                ? {dependencies: {[name]: ranges[ref]}}
                : {packages: {['node_modules/' + name]: {version: versions[ref]}}},
        );
    const check = (patch = {}, proposal = proposed) =>
        assertNoCompetingPull(
            'client',
            name,
            [{...pr, ...patch}],
            read,
            request,
            undefined,
            proposal,
        );
    await check();
    const blocked = /client#529 already changes/;
    for (const patch of [
        {user: {login: 'dependabot[bot]', type: 'Bot'}},
        {user: {login: 'diplodoc-bot', type: 'User'}},
        {labels: [{name: 'dependency-train:hold'}]},
        {head: {...pr.head, repo: {full_name: 'outside/client'}}},
        {head: {...pr.head, ref: 'codex/dependency-group-old'}},
        {base: {...pr.base, sha: base}},
    ])
        await assert.rejects(check(patch), blocked);
    await assert.rejects(check({}, {...proposed, recovery: {}}), blocked);
    ranges[current] = '2.24.0';
    await assert.rejects(check(), blocked);
    ranges[current] = '^2.11.0';
    ranges[head] = '^3.0.0';
    await assert.rejects(check(), blocked);
    ranges[head] = '^2.22.0';
    versions[head] = '2.24.2';
    await assert.rejects(check(), blocked);
    versions[head] = '2.24.1';
    for (const filename of [
        'README.md',
        'src/a.test.ts',
        'src/fixtures/a.js',
        '.github/workflows/test.yml',
    ]) {
        files[2].filename = filename;
        await assert.rejects(check(), blocked);
    }
    files.pop();
    await assert.rejects(check(), blocked);
});

test('a stale PR touching an unrelated lock entry does not reserve an update from newer master', async () => {
    const name = 'example';
    const manifest = JSON.stringify({devDependencies: {example: '^1.0.0'}});
    const [current, base, head] = [sha('a'), sha('b'), sha('c')];
    const lock = {
        [current]: {'node_modules/example': {version: '1.1.0'}},
        [base]: {'node_modules/example': {version: '1.0.0'}},
        [head]: {
            'node_modules/example': {version: '1.0.0'},
            'node_modules/unrelated': {version: '2.0.0'},
        },
    };
    const pr = {number: 1, base: {sha: current}, head: {sha: head}};
    const read = (_repo, sha, file) =>
        file === 'package.json' ? manifest : JSON.stringify({packages: lock[sha]});
    const request = async (route) =>
        route.includes('/compare/')
            ? {merge_base_commit: {sha: base}}
            : [{filename: 'package-lock.json'}];
    await assertNoCompetingPull('alpha', name, [pr], read, request);

    lock[head]['node_modules/example'].version = '1.2.0';
    await assert.rejects(
        assertNoCompetingPull('alpha', name, [pr], read, request),
        /alpha#1 already changes example/,
    );
});

test('a later lock-only target can replace a Dependabot offer whose companions are already on master', async () => {
    const name = '@types/lodash';
    const manifest = JSON.stringify({devDependencies: {[name]: '^4.17.5', lodash: '^4.17.5'}});
    const [current, base, head] = [sha('a'), sha('b'), sha('c')];
    const types = 'node_modules/@types/lodash';
    const lodash = 'node_modules/lodash';
    const lock = {
        [base]: {[types]: {version: '4.17.23'}, [lodash]: {version: '4.17.23'}},
        [head]: {[types]: {version: '4.17.27'}, [lodash]: {version: '4.18.1'}},
        [current]: {[types]: {version: '4.17.23'}, [lodash]: {version: '4.18.1'}},
    };
    const pr = {
        number: 180,
        user: {login: 'dependabot[bot]'},
        base: {sha: base},
        head: {
            sha: head,
            ref: 'dependabot/npm_and_yarn/multi',
            repo: {full_name: `${namespace}/alpha`},
        },
    };
    const read = (_repo, sha, file) =>
        file === 'package.json'
            ? manifest
            : JSON.stringify({lockfileVersion: 3, packages: lock[sha]});
    const request = async (route) =>
        route.includes('/compare/')
            ? {merge_base_commit: {sha: base}}
            : [{filename: 'package-lock.json', status: 'modified'}];
    const proposed = {baseSha: current, dependency: {name, version: '4.17.28'}};
    const check = () =>
        assertNoCompetingPull('alpha', name, [pr], read, request, undefined, proposed);

    await check();
    lock[current][lodash].version = '4.17.23';
    await assert.rejects(check(), /alpha#180 already changes @types\/lodash/);
    lock[current][lodash].version = '4.18.1';
    lock[head][types].version = '4.17.29';
    await assert.rejects(check(), /alpha#180 already changes @types\/lodash/);
    lock[head][types].version = '4.17.27';
    pr.user.login = 'contributor';
    await assert.rejects(check(), /alpha#180 already changes @types\/lodash/);
});

test('Morning requires green exact-head CI and the bot identity for a prepared PR', async () => {
    const api = apiFixture();
    const dependency = {name: '@types/example', version: '1.1.0'};
    api.addPull('alpha', 1);
    const prepared = api.addPull('beta', 2, {prepared: preparedBranch(dependency)});
    const selectMorning = () => select(api, env, {refresh: false});
    assert.deepEqual(
        (await selectMorning()).selected.map(({repo}) => repo),
        ['alpha', 'beta'],
    );

    const existingCheck = api.evidence.fetchCheckRuns;
    api.evidence.fetchCheckRuns = (...args) =>
        args[2] === 'beta' ? {check_runs: []} : existingCheck(...args);
    assert.equal((await selectMorning()).selected.length, 0);
    const pending = await select(api, env, {prepareMissing: true});
    assert.equal(pending.group, null);
    assert.match(pending.preparationBlocked[0].reason, /prepared PR already exists/);

    api.evidence.fetchCheckRuns = existingCheck;
    prepared.user.login = 'someone';
    assert.equal((await selectMorning()).selected.length, 0);
    prepared.user.login = 'diplodoc-bot';
    prepared.head.repo = {full_name: 'diplodoc-bot/beta', fork: true};
    assert.equal((await selectMorning()).selected.length, 0);

    prepared.head.repo = {full_name: `${namespace}/beta`};
    prepared.state = 'closed';
    const result = await select(api, env, {prepareMissing: true});
    assert.equal(result.group, null);
    assert.match(result.preparationBlocked[0].reason, /prepared PR already exists/);
});

function applicationFixture() {
    const prefix = `/repos/${namespace}`;
    const first = {repo: 'alpha', number: 1, sha: sha('a'), baseSha: sha('b'), refreshTo: sha('c')};
    const second = {repo: 'beta', number: 2, sha: sha('d'), baseSha: sha('e')};
    const third = {repo: 'gamma', number: 3, sha: sha('1'), baseSha: sha('2'), refreshTo: sha('3')};
    const sources = [first, second, third];
    const metapackageSha = sha('4');
    const masters = new Map(sources.map((item) => [item.repo, item.refreshTo || item.baseSha]));
    masters.set('diplodoc', metapackageSha);
    masters.set('delta', sha('6'));
    const writes = [];
    const verified = [];
    const rules = new Map();
    const refreshed = new Map([
        [first.repo, sha('5')],
        [third.repo, sha('7')],
    ]);
    const pr = (item) => {
        const repo = {full_name: `${namespace}/${item.repo}`};
        return {
            number: item.number,
            node_id: `PR_${item.repo}`,
            state: 'open',
            draft: false,
            user: {login: 'dependabot[bot]'},
            head: {sha: item.sha, ref: 'dependabot/npm_and_yarn/example', repo},
            base: {sha: item.baseSha, ref: 'master', repo},
            rebaseable: true,
            commits: 1,
        };
    };
    const plan = {metapackageSha, group: {sources, baseline: [{repo: 'delta', sha: sha('6')}]}};
    return {
        first,
        masters,
        rules,
        writes,
        verified,
        plan,
        refreshed,
        request: async (route, options) => {
            if (route === '/user') return {login: 'diplodoc-bot'};
            for (const [repo, value] of masters)
                if (route === `${prefix}/${repo}/branches/master`) return {commit: {sha: value}};
            for (const item of sources)
                if (route === `${prefix}/${item.repo}/pulls/${item.number}`) return pr(item);
            for (const item of sources)
                if (route === `${prefix}/${item.repo}/commits/${item.sha}`)
                    return {sha: item.sha, author: {login: 'dependabot[bot]'}};
            if (route.includes('/rules/branches/')) return rules.get(route) || [];
            assert.equal(route, '/graphql');
            assert.equal(options.method, 'POST');
            assert.match(options.body.query, /updateMethod: REBASE/);
            const item = sources.find((item) => options.body.variables.id === `PR_${item.repo}`);
            assert.ok(item.refreshTo);
            assert.equal(options.body.variables.head, item.sha);
            writes.push(item.repo);
            return {
                data: {
                    updatePullRequestBranch: {
                        pullRequest: {
                            number: item.number,
                            headRefOid: refreshed.get(item.repo),
                            baseRefOid: item.refreshTo,
                        },
                    },
                },
            };
        },
        prepare: (_directory, item) => async (head) => {
            assert.equal(head, refreshed.get(item.repo));
            verified.push(item.repo);
        },
    };
}

test('preflights the complete group and verifies each stale source after the exact-head rebase', async () => {
    const f = applicationFixture();
    const sources = await applyRefresh(f.plan, f.request, f.prepare);
    assert.deepEqual(
        sources.map(({repo, sha, baseSha}) => ({repo, sha, baseSha})),
        f.plan.group.sources.map((item) => ({
            repo: item.repo,
            sha: f.refreshed.get(item.repo) || item.sha,
            baseSha: item.refreshTo || item.baseSha,
        })),
    );
    assert.deepEqual(f.writes, ['alpha', 'gamma']);
    assert.deepEqual(f.verified, f.writes);
});

test('closes only the PR proved empty without rebasing it or touching its branch', async () => {
    const f = applicationFixture();
    const plan = {...f.plan, group: null, obsolete: [f.first]};
    const route = `/repos/${namespace}/alpha/pulls/1`;
    const reports = [];
    let closed = false;
    const request = async (target, options) => {
        if (!options) return f.request(target);
        assert.equal(target, route);
        assert.deepEqual(options, {method: 'PATCH', body: {state: 'closed'}});
        assert.equal(closed, false);
        closed = true;
        return {...(await f.request(route)), state: 'closed', merged: false};
    };

    await closeObsoleteSources(
        plan,
        request,
        (_directory, source) => {
            assert.deepEqual(source, f.first);
            return null;
        },
        (...entry) => reports.push(entry),
    );
    assert.equal(closed, true);
    assert.equal(reports[0][1], f.first.sha);
    assert.match(reports[0][2], /Closed without merging/);
    assert.deepEqual(f.writes, []);
});

test('refuses closure if the tree is nonempty or the head or master changed after proof', async () => {
    for (const change of ['nonempty', 'head', 'master']) {
        const f = applicationFixture();
        const plan = {...f.plan, obsolete: [f.first]};
        let proved = false;
        const request = async (route, options) => {
            assert.equal(options, undefined, 'Refusing must leave all PRs untouched');
            const response = await f.request(route);
            if (proved && change === 'head' && route.endsWith('/alpha/pulls/1')) {
                response.head.sha = sha('8');
            }
            return response;
        };
        const prepare = () => {
            proved = true;
            if (change === 'master') f.masters.set('alpha', sha('8'));
            return change === 'nonempty' ? () => {} : null;
        };

        await assert.rejects(closeObsoleteSources(plan, request, prepare), {
            message: new RegExp(
                {nonempty: 'rebase is not empty', head: 'head advanced', master: 'master advanced'}[
                    change
                ],
            ),
        });
    }
});

test('a PR planned for rebase that now has an empty patch fails before any rebase', async () => {
    const f = applicationFixture();
    await assert.rejects(
        applyRefresh(f.plan, f.request, () => null),
        /rebase is empty; rerun Refresh/,
    );
    assert.deepEqual(f.writes, []);
});

test('confirms a stale mutation response even when GitHub takes 90 seconds to expose the new head', async () => {
    const f = applicationFixture();
    const {first} = f;
    let elapsed = 0;
    let polls = 0;

    const request = async (route, options) => {
        const response = await f.request(route, options);
        if (route === '/graphql' && f.writes.length === 1) {
            response.data.updatePullRequestBranch.pullRequest.headRefOid = first.sha;
            response.data.updatePullRequestBranch.pullRequest.baseRefOid = first.baseSha;
        }
        if (route.endsWith('/alpha/pulls/1') && f.writes.length === 1) {
            polls++;
            if (elapsed >= 90_000) {
                response.head.sha = f.refreshed.get(first.repo);
                response.base.sha = first.refreshTo;
            }
        }
        return response;
    };

    const sources = await applyRefresh(f.plan, request, f.prepare, undefined, async (ms) => {
        elapsed += ms;
    });
    assert.equal(sources[0].sha, f.refreshed.get(first.repo));
    assert.equal(sources[0].baseSha, first.refreshTo);
    assert.ok(polls > 5);
    assert.ok(elapsed >= 90_000 && elapsed < 105_000);
    assert.deepEqual(f.writes, ['alpha', 'gamma']);
    assert.deepEqual(f.verified, f.writes);
});

test('a rebase that never exposes a new head makes no further writes', async () => {
    const f = applicationFixture();
    let elapsed = 0;
    const request = async (route, options) => {
        const response = await f.request(route, options);
        if (route === '/graphql') {
            response.data.updatePullRequestBranch.pullRequest.headRefOid = f.first.sha;
        }
        return response;
    };

    await assert.rejects(
        applyRefresh(f.plan, request, f.prepare, undefined, async (ms) => {
            elapsed += ms;
        }),
        /alpha#1: GitHub did not expose a new head/,
    );
    assert.deepEqual(f.writes, ['alpha']);
    assert.deepEqual(f.verified, []);
    assert.equal(elapsed, 180_000);
});

test('a moved fresh peer, moved baseline, or conflicting patch prevents any write', async () => {
    for (const repo of ['beta', 'delta', 'gamma']) {
        const f = applicationFixture();
        if (repo !== 'gamma') f.masters.set(repo, sha('f'));
        const prepare = (directory, item) => {
            if (repo === 'gamma' && item.repo === repo) throw Error('conflict in expected tree');
            return f.prepare(directory, item);
        };
        await assert.rejects(applyRefresh(f.plan, f.request, prepare));
        assert.deepEqual(f.writes, []);
    }
});

test('requires a manual refresh if a source or target ruleset requires signed commits', async () => {
    for (const ref of ['master', 'dependabot/npm_and_yarn/example']) {
        const f = applicationFixture();
        f.rules.set(`/repos/${namespace}/alpha/rules/branches/${encodeURIComponent(ref)}`, [
            {type: 'required_signatures'},
        ]);
        await assert.rejects(applyRefresh(f.plan, f.request, f.prepare), /requires signed commits/);
        assert.deepEqual(f.writes, []);
    }
});

test('tree proof failure stops the group before the next PR is updated', async () => {
    const f = applicationFixture();
    await assert.rejects(
        applyRefresh(f.plan, f.request, () => async () => {
            throw Error('Rebase changed the expected tree');
        }),
        /expected tree/,
    );
    assert.deepEqual(f.writes, ['alpha']);
});

function staleLockGroup() {
    const api = apiFixture();
    const pr = api.addPull('alpha', 7, {targetVersion: '1.0.1', stale: true});
    const name = '@types/example';
    const install = (repo, version, head) => {
        const node = api.graph.find((item) => item.repo === repo);
        const manifest = {...node.manifest, devDependencies: {[name]: '^1.0.0'}};
        api.addFiles(repo, head || node.sha, {
            'package.json': manifest,
            'package-lock.json': {
                lockfileVersion: 3,
                packages: {'': manifest, [`node_modules/${name}`]: {version, dev: true}},
            },
        });
    };
    install('alpha', '1.0.1', pr.head.sha);
    install('beta', '1.0.2');
    install('cli', '1.0.4');
    const run = (target = '') => select(api, env, {prepareMissing: true, target});
    return {api, pr, install, run, name};
}

test('Refresh raises an outdated lock target to the lowest common baseline and excludes the old SHA', async () => {
    const {pr, run, name} = staleLockGroup();
    const {group} = await run();
    assert.deepEqual(group.dependency, {name, version: '1.0.2'});
    assert.deepEqual(group.replacements, [{repo: 'alpha', number: 7, sha: pr.head.sha}]);
    assert.deepEqual(group.sources, []);
    assert.deepEqual(
        group.baseline.map((x) => x.repo),
        ['beta'],
    );
    assert.deepEqual(
        group.missing.map((x) => x.repo),
        ['alpha'],
    );
    assert.equal((await run(name + '@1.0.1')).group, null);
    assert.equal((await run(name + '@1.0.3')).group, null);
    const exact = await run(name + '@1.0.4');
    assert.deepEqual(exact.group.dependency, {name, version: '1.0.4'});
    assert.deepEqual(
        exact.group.missing.map((x) => x.repo),
        ['alpha', 'beta'],
    );
});

test('retargeting observes holds, major boundaries, competing PRs and precise scope', async () => {
    const {api, pr, name, run, install} = staleLockGroup();
    api.hold(pr, {name, version: '1.0.2'});
    assert.equal((await run()).group, null);
    pr.labels = [];
    install('beta', '2.0.0');
    assert.equal((await run()).group, null);
    install('beta', '1.0.2');
    const limited = await select(
        api,
        {...env, DEPENDENCY_TRAIN_REPOSITORIES: 'alpha'},
        {prepareMissing: true, target: name + '@1.0.4'},
    );
    assert.equal(limited.group, null);
    const manual = api.addPull('alpha', 8);
    manual.user.login = 'maintainer';
    assert.equal((await run()).group, null);
});

test('only an independent npm tooling update requiring a higher version can coexist', async () => {
    const pr = {
        number: 1258,
        base: {sha: sha('b')},
        user: {login: 'dependabot[bot]'},
        head: {
            sha: sha('c'),
            repo: {full_name: namespace + '/alpha'},
            ref: 'dependabot/npm_and_yarn/multi-123',
        },
    };
    const proposed = {
        retarget: true,
        baseSha: sha('b'),
        dependency: {name: 'postcss', version: '8.5.32'},
    };
    const current = {devDependencies: {postcss: '^8.4.27', vite: '^8.1.4'}};
    const newer = structuredClone(current);
    const lock = (version, vite, range) => ({
        packages: {
            'node_modules/postcss': {version},
            'node_modules/vite': {version: vite, dependencies: {postcss: range}},
        },
    });
    const base = lock('8.5.30', '8.1.4', '^8.4.43');
    const head = lock('8.5.35', '8.4.4', '^8.5.35');
    const read = (_, id, file) =>
        JSON.stringify(
            file === 'package.json'
                ? id === pr.head.sha
                    ? newer
                    : current
                : id === pr.head.sha
                  ? head
                  : base,
        );
    const request = async (route) =>
        route.includes('/compare/')
            ? {merge_base_commit: {sha: sha('b')}}
            : ['package.json', 'package-lock.json'].map((filename) => ({
                  filename,
                  status: 'modified',
              }));
    const check = () =>
        assertNoCompetingPull('alpha', 'postcss', [pr], read, request, undefined, proposed);
    await check();
    proposed.retarget = false;
    await assert.rejects(check(), /already changes/);
    proposed.retarget = true;
    newer.devDependencies.postcss = '^8.5.35';
    await assert.rejects(check(), /already changes/);
    newer.devDependencies.postcss = current.devDependencies.postcss;
    head.packages['node_modules/vite'].dependencies.postcss = '^8.4.43';
    await assert.rejects(check(), /already changes/);
});

test('only a verified replacement closes the old lock-only PR on its original SHA', async () => {
    const {api, pr, name, install} = staleLockGroup();
    const item = {repo: 'alpha', number: 10, sha: sha('c'), commit: sha('e')};
    const target = {name, version: '1.0.2'};
    pr.labels = [];
    install('alpha', target.version, item.commit);
    const writes = [];
    const head = pr.head.sha;
    const request = async (route, options) => {
        if (route.endsWith('/git/commits/' + item.sha))
            return {message: 'update\n\nReplaces-Dependabot: #7 ' + head};
        if (route.endsWith('/git/commits/' + head)) return {parents: [{sha: pr.base.sha}]};
        if (!options) return api.request(route);
        writes.push([route, options.method]);
        return {state: 'closed', merged: false, head: {sha: head}};
    };
    pr.head.sha = sha('d');
    await closeReplacedPull(item, target, request);
    pr.head.sha = head;
    pr.labels = [{name: 'dependency-train:hold'}];
    await closeReplacedPull(item, target, request);
    pr.labels = [];
    await closeReplacedPull(item, {name, version: '1.0.3'}, request);
    assert.deepEqual(writes, []);
    await closeReplacedPull(item, target, request);
    assert.deepEqual(writes, [
        ['/repos/diplodoc-platform/alpha/pulls/7', 'PATCH'],
        ['/repos/diplodoc-platform/alpha/issues/7/comments', 'POST'],
    ]);
});

test('Morning resumes from the bot replacement alone and keeps the higher consumer on its exact SHA', async () => {
    const {api, name, run} = staleLockGroup();
    const {group} = await run();
    const replacement = api.addPull('alpha', 10, {
        prepared: preparedBranch(group.dependency),
        targetVersion: '1.0.2',
    });
    const receipt = {
        toolSha: env.GITHUB_SHA,
        dependency: group.dependency,
        baseline: group.baseline,
        sources: [
            {
                repo: 'alpha',
                number: 10,
                sha: replacement.head.sha,
                baseSha: replacement.base.sha,
                risk: 'low',
                profile: 'standard',
            },
        ],
    };
    const resume = () =>
        select(
            api,
            {
                ...env,
                GITHUB_REPOSITORY: namespace + '/infra',
                GITHUB_REF: 'refs/heads/master',
                DEPENDENCY_TRAIN_REFRESH_RECEIPT: JSON.stringify(receipt),
            },
            {refresh: false},
        );
    const result = await resume();
    assert.deepEqual(result.cohort.dependency, {name, version: '1.0.2'});
    assert.deepEqual(
        result.selected.map(({sha}) => sha),
        [replacement.head.sha],
    );
    api.evidence.fetchCheckRuns = async () => ({check_runs: []});
    await assert.rejects(resume(), /no longer eligible/);
});

test('failed stale lock maintenance can only seed a replacement on a verified parent and head', async () => {
    const {api, pr, run, commit} = conflictingLock(true);
    pr.mergeable = true;
    pr.rebaseable = true;
    const job = {
        name: 'Update package-lock.json',
        head_sha: pr.head.sha,
        app: {id: 15368},
        status: 'completed',
        conclusion: 'failure',
        id: 10,
    };
    api.evidence.fetchCheckRuns = async () => ({check_runs: [job]});
    const result = await run();
    assert.deepEqual(result.group?.sources, [], JSON.stringify(result.excluded));
    assert.equal(result.group.replacements[0].sha, pr.head.sha);
    assert.equal((await run({prepareMissing: false})).group, null);
    job.head_sha = sha('1');
    assert.equal((await run()).group, null);
    job.head_sha = pr.head.sha;
    job.status = 'queued';
    assert.equal((await run()).group, null);
    job.status = 'completed';
    commit.parents = [];
    assert.equal((await run()).group, null);
});

test('a current dev-tool migration may independently require a newer transitive leaf', async () => {
    const repo = 'alpha',
        name = 'flatted',
        tool = '@vitest/ui',
        baseSha = sha('b'),
        head = sha('c');
    const before = {devDependencies: {[tool]: '^2.1.9'}},
        after = {devDependencies: {[tool]: '^5.1.2'}};
    const lock = (version, range, leaf) => ({
        packages: {
            '': before,
            ['node_modules/' + tool]: {version, dependencies: {flatted: range}},
            'node_modules/flatted': {version: leaf, dev: true},
        },
    });
    const old = lock('2.1.9', '^3.3.1', '3.3.3'),
        next = lock('5.1.2', '^3.4.4', '3.6.1');
    next.packages[''] = after;
    const pr = {
        number: 8,
        user: {login: 'dependabot[bot]'},
        base: {sha: baseSha},
        head: {
            sha: head,
            repo: {full_name: namespace + '/' + repo},
            ref: 'dependabot/npm_and_yarn/vitest',
        },
    };
    const read = async (_, id, file) =>
        JSON.stringify(
            file === 'package.json' ? (id === head ? after : before) : id === head ? next : old,
        );
    const request = async (route) =>
        route.includes('compare')
            ? {merge_base_commit: {sha: baseSha}}
            : ['package.json', 'package-lock.json'].map((filename) => ({
                  filename,
                  status: 'modified',
              }));
    const check = () =>
        assertNoCompetingPull(repo, name, [pr], read, request, undefined, {
            baseSha,
            dependency: {name, version: '3.4.2'},
            recovery: {number: 7},
        });
    await check();
    next.packages['node_modules/flatted'].dev = false;
    await assert.rejects(check(), /already changes/);
    next.packages['node_modules/flatted'].dev = true;
    next.packages['node_modules/' + tool].dependencies.flatted = '^3.3.1';
    await assert.rejects(check(), /already changes/);
});
function conflictingLock(transitive = false) {
    const api = apiFixture();
    const repo = 'alpha';
    const name = transitive ? 'baseline-browser-mapping' : '@types/example';
    const target = {name, version: '1.1.0'};
    const pr = api.addPull(repo, 7, {stale: true, rebaseable: false, dependency: name});
    pr.mergeable = false;
    pr.labels = [];
    const commit = {
        sha: pr.head.sha,
        parents: [{sha: pr.base.sha}],
        author: {login: 'dependabot[bot]'},
    };
    const node = api.graph.find((n) => n.repo === repo);
    const manifest = {
        ...node.manifest,
        devDependencies: transitive ? {parent: '^1.0.0'} : {[name]: '^1.0.0'},
    };
    const key = 'node_modules/' + name;
    function install(sha, version, dev = true, range = '^1.0.0', parent = '1.0.0') {
        const lock = {
            lockfileVersion: 3,
            packages: {
                '': manifest,
                ...(transitive
                    ? {'node_modules/parent': {version: parent, dependencies: {[name]: range}}}
                    : {}),
                [key]: {
                    version,
                    ...(dev ? {dev} : {}),
                    resolved: `https://registry.npmjs.org/${name}/-/${name.split('/').at(-1)}-${version}.tgz`,
                    integrity: `sha512-${Buffer.alloc(64, 1).toString('base64')}`,
                },
            },
        };
        api.addFiles(repo, sha, {'package.json': manifest, 'package-lock.json': lock});
        return lock;
    }
    const original = install(pr.base.sha, '1.0.0', false);
    const proposed = install(pr.head.sha, target.version, false);
    install(node.sha, '1.0.0');
    const request = api.request;
    api.request = async (route) =>
        route.endsWith('/commits/' + pr.head.sha) ? commit : request(route);
    const variables = {...env, DEPENDENCY_TRAIN_MAX_RISK: 'high'};
    const run = (options = {}) => select(api, variables, {prepareMissing: true, ...options});
    return {api, pr, node, commit, run, variables, target, install, original, proposed, manifest};
}

test('rebuilds a conflicting lock-only source on current master without trusting its head or CI', async () => {
    const {api, pr, node, run, target} = conflictingLock();
    const {group} = await run();
    assert.deepEqual(group.dependency, target);
    assert.deepEqual(group.sources, []);
    assert.deepEqual(group.missing, [{repo: 'alpha', baseSha: node.sha}]);
    assert.deepEqual(group.replacements, [
        {
            repo: 'alpha',
            number: 7,
            sha: pr.head.sha,
            baseSha: pr.base.sha,
            integrity: `sha512-${Buffer.alloc(64, 1).toString('base64')}`,
        },
    ]);
    assert.deepEqual(api.checkCalls, []);
    assert.equal((await run({prepareMissing: false})).group, null);
    assert.equal((await run({target: target.name + '@1.2.0'})).group, null);
    api.hold(pr, target);
    assert.equal((await run()).group, null);
});

test('rejects unknown conflict status, changed author, wrong parent, manifest edits and unrelated lock edits', async () => {
    for (const mutate of [
        (f) => {
            f.pr.mergeable = null;
        },
        (f) => {
            f.pr.rebaseable = null;
        },
        (f) => {
            f.pr.commits = 2;
        },
        (f) => {
            f.commit.author.login = 'other';
        },
        (f) => {
            f.commit.parents[0].sha = sha('c');
        },
        (f) => {
            f.pr.head.repo.full_name = 'other/alpha';
        },
        (f) => {
            f.pr.draft = true;
        },
        (f) => {
            f.api.addFiles('alpha', f.pr.head.sha, {
                'package.json': {...f.manifest, devDependencies: {'@types/example': '^1.1.0'}},
                'package-lock.json': f.proposed,
            });
        },
        (f) => {
            f.proposed.packages['node_modules/extra'] = {version: '1.0.0'};
            f.api.addFiles('alpha', f.pr.head.sha, {
                'package.json': f.manifest,
                'package-lock.json': f.proposed,
            });
        },
    ]) {
        const f = conflictingLock();
        mutate(f);
        assert.equal((await f.run()).group, null, String(mutate));
    }
});

test('a recovered transitive leaf requires a compatible current parent and fresh exact CI', async () => {
    const {api, node, run, target, install, variables, pr} = conflictingLock(true);
    install(node.sha, '1.0.0', true, '~1.0.0');
    const blocked = await run();
    assert.equal(blocked.group, null);
    assert.match(blocked.preparationBlocked[0].reason, /outside a parent range/);
    install(node.sha, '1.0.0');
    const group = (await run()).group;
    assert.deepEqual(group.dependency, target);
    assert.deepEqual(group.sources, []);
    const replacement = api.addPull('alpha', 10, {prepared: preparedBranch(target)});
    install(node.sha, '1.0.0');
    install(replacement.head.sha, target.version);
    const request = api.request;
    const commit = {
        sha: replacement.head.sha,
        author: {login: 'diplodoc-bot'},
        parents: [{sha: node.sha}],
        commit: {message: `update\n\nReplaces-Dependabot: #7 ${pr.head.sha}`},
    };
    api.request = async (route) =>
        route.endsWith('/commits/' + replacement.head.sha) ? commit : request(route);
    const resume = () => select(api, variables, {refresh: false});
    const result = await resume();
    assert.deepEqual(result.cohort.companions, ['alpha']);
    assert.deepEqual(
        result.selected.map((item) => item.sha),
        [replacement.head.sha],
    );
    commit.commit.message = 'update';
    await assert.rejects(resume(), /Missing Dependabot replacement evidence/);
    api.evidence.fetchCheckRuns = async () => ({check_runs: []});
    assert.deepEqual((await resume()).selected, []);
});

test('a conflicting older parent PR can coexist only when it needs and accepts the isolated leaf upgrade', async () => {
    const {api, run, node, install} = conflictingLock(true);
    const parent = api.addPull('alpha', 8, {stale: true, rebaseable: false});
    parent.mergeable = false;
    install(parent.base.sha, '1.0.0', false);
    install(node.sha, '1.0.0');
    install(parent.head.sha, '1.0.5', false, '^1.0.4', '1.0.1');
    assert.deepEqual(
        (await run()).group.replacements.map((x) => x.number),
        [7],
    );
    install(parent.head.sha, '1.0.5', false, '~1.0.4', '1.0.1');
    assert.equal((await run()).group, null);
    install(parent.head.sha, '1.1.0', false, '^1.0.4', '1.0.1');
    assert.equal((await run()).group, null);
});

test('pilot reasons distinguish manifest majors, nested majors and lock path changes', () => {
    const {pr, original, proposed, manifest} = conflictingLock();
    const assessReason = (lock, reason) => {
        assert.throws(
            () =>
                assess(
                    pr,
                    [{filename: 'package-lock.json', status: 'modified'}],
                    manifest,
                    manifest,
                    original,
                    lock,
                    [],
                    {maxRisk: 'critical'},
                ),
            reason,
        );
    };
    const dep = 'node_modules/@types/example';
    const extra = 'node_modules/tool/node_modules/helper';
    proposed.packages[extra] = {version: '1.0.0'};
    assessReason(proposed, /added helper/);
    original.packages[extra] = {version: '0.3.0'};
    assessReason(proposed, /transitive major helper/);
    proposed.packages[dep].version = '2.0.0';
    assessReason(proposed, /direct major @types\/example/);
    proposed.packages[dep].version = '1.1.0';
    delete proposed.packages[extra];
    assessReason(proposed, /removed helper/);
});

test('generates one leaf from npm with master flags and verifies the exact Dependabot archive', async () => {
    const {target, manifest, run, install, node} = conflictingLock(true);
    const {group} = await run();
    const current = install(node.sha, '1.0.0');
    const key = 'node_modules/' + target.name;
    const leaf = {
        ...current.packages[key],
        version: '1.1.0',
        resolved: current.packages[key].resolved.replace('1.0.0', '1.1.0'),
    };
    delete leaf.dev;
    const lock = generateLock(
        JSON.stringify(manifest),
        JSON.stringify(current),
        target,
        (_bin, args, {cwd}) => {
            assert.ok(args.includes('--ignore-scripts'));
            assert.equal(args.at(-1), target.name + '@' + target.version);
            assert.deepEqual(JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'))), {
                private: true,
            });
            fs.writeFileSync(
                path.join(cwd, 'package-lock.json'),
                JSON.stringify({packages: {[key]: leaf}}),
            );
        },
    );
    const check = () =>
        validateProposal(group.missing[0], group, manifest, current, lock, [], 'high');
    assert.equal(check().maxRisk, 'medium');
    assert.deepEqual(lock, {
        ...current,
        packages: {...current.packages, [key]: {...leaf, dev: true}},
    });
    const metadata = {
        name: target.name,
        version: target.version,
        dist: {integrity: leaf.integrity, tarball: leaf.resolved},
    };
    const verify = () =>
        verifyRegistryChanges(
            current,
            lock,
            target,
            async () => ({ok: true, json: async () => metadata}),
            true,
        );
    await verify();
    metadata.dependencies = {surprise: '1.0.0'};
    await assert.rejects(verify(), /unverified registry ranges/);
    lock.packages[key].integrity = 'sha512-' + Buffer.alloc(64, 2).toString('base64');
    assert.throws(check, /Rebuilt archive differs/);
    lock.packages[key].integrity = leaf.integrity;
    lock.packages[key].dev = false;
    assert.throws(check, /dev flag changed/);
    lock.packages[key].dev = true;
    lock.packages[key].hasInstallScript = true;
    assert.throws(check, /simple transitive leaf/);
});

test('only closes a recovered original after its exact archive was merged', async () => {
    const {api, pr, target, install, manifest} = conflictingLock(true);
    const item = {repo: 'alpha', number: 10, sha: sha('c'), commit: sha('e')};
    const merged = install(item.commit, target.version);
    const writes = [];
    const request = async (route, options) => {
        if (route.endsWith('/git/commits/' + item.sha))
            return {message: 'update\n\nReplaces-Dependabot: #7 ' + pr.head.sha};
        if (route.endsWith('/git/commits/' + pr.head.sha)) return {parents: [{sha: pr.base.sha}]};
        if (!options) return api.request(route);
        writes.push(options.method);
        return {state: 'closed', merged: false, head: {sha: pr.head.sha}};
    };
    merged.packages['node_modules/' + target.name].integrity =
        'sha512-' + Buffer.alloc(64, 2).toString('base64');
    api.addFiles('alpha', item.commit, {'package.json': manifest, 'package-lock.json': merged});
    await closeReplacedPull(item, target, request);
    assert.deepEqual(writes, []);
    install(item.commit, target.version);
    await closeReplacedPull(item, target, request);
    assert.deepEqual(writes, ['PATCH', 'POST']);
});

test('keeps a complete group ahead of recovery and retains other consumers in the recovered group', async () => {
    const {api, run, target} = conflictingLock();
    api.addPull('beta', 8, {dependency: target.name, stale: true});
    const recovered = await run();
    assert.deepEqual(
        recovered.group.sources.map((item) => item.repo),
        ['beta'],
    );
    assert.deepEqual(
        recovered.group.missing.map((item) => item.repo),
        ['alpha'],
    );
    api.addPull('gamma', 9, {dependency: '@types/other', stale: true});
    const complete = await run();
    assert.equal(complete.group.dependency.name, '@types/other');
    assert.equal(complete.group.replacements, undefined);
});

test('only a proven historical Actions matrix can retry a stale source with renamed jobs', async () => {
    const {canRetryChecks} = require('../../scripts/candidate-train/refresh-checks');
    const api = apiFixture();
    const pr = api.addPull('alpha', 7, {stale: true});
    const current = api.graph.find((n) => n.repo === 'alpha').sha;
    const names = (node) =>
        ['ubuntu', 'windows', 'macos'].map((os) => 'test (' + os + '-latest, ' + node + ')');
    const required = [...names(24), 'Build Storybook', 'Quality'].map((context) => ({
        context,
        appId: null,
    }));
    const jobs = [...names('22.21.1'), 'Quality'].map((name) => ({
        name,
        head_sha: pr.head.sha,
        status: 'completed',
        conclusion: 'success',
        app: {id: 15368},
    }));
    const blob = (data) => ({
        size: 512,
        encoding: 'base64',
        content: Buffer.from(JSON.stringify(data)).toString('base64'),
    });
    const entry = (path, id) => ({
        path: '.github/workflows/' + path + '.yml',
        mode: '100644',
        type: 'blob',
        sha: sha(id),
    });
    const request = async (route) => {
        if (route.includes('/git/trees/')) {
            const old = route.includes(pr.base.sha);
            return {
                truncated: false,
                tree: [
                    entry('tests', old ? 'd' : 'e'),
                    ...(old ? [] : [entry('pr-storybook', 'f')]),
                ],
            };
        }
        if (route.endsWith(sha('f')))
            return blob({jobs: {build_storybook: {name: 'Build Storybook'}}});
        return blob({
            jobs: {
                test: {
                    strategy: {
                        matrix: {
                            os: ['ubuntu-latest', 'windows-latest', 'macos-latest'],
                            'node-version': [route.endsWith(sha('d')) ? '22.21.1' : 24],
                        },
                    },
                },
            },
        });
    };
    const check = (runs = jobs, contexts = required, read = request) =>
        canRetryChecks(pr, current, {check_runs: runs}, contexts, read);
    assert.equal(await check(), true);
    for (const override of [
        {app: {id: 0}},
        {head_sha: sha('f')},
        {conclusion: 'cancelled'},
        {conclusion: 'skipped'},
        {status: 'queued'},
        {name: names(21)[0]},
    ])
        assert.equal(await check([{...jobs[0], ...override}, ...jobs.slice(1)]), false);
    assert.equal(await check(jobs.slice(1)), false);
    assert.equal(await check([...jobs, jobs[0]]), false);
    assert.equal(await check([...jobs, {...jobs[0], name: names(24)[0], status: 'queued'}]), false);
    assert.equal(await check(jobs, [...required, {context: 'Other', appId: null}]), false);
    assert.equal(await check(jobs, required, async () => ({truncated: true})), false);
    assert.equal(
        await check(jobs, required, (route) => request(route.replace(pr.base.sha, current))),
        false,
    );
    api.evidence.fetchCheckRuns = async () => ({check_runs: jobs});
    api.evidence.fetchRequiredChecks = async () => required;
    const read = (route) =>
        (route.includes('/alpha/git/trees/') && route.includes('?recursive=1')) ||
        /\/blobs\/[def]{40}$/.test(route)
            ? request(route)
            : api.request(route);
    const historical = {...api, request: read};
    const plan = await select(historical);
    assert.equal(plan.group?.sources[0].refreshTo, current);
    assert.equal((await select(historical, env, {refresh: false})).selected.length, 0);
    pr.base.sha = current;
    assert.equal((await select(historical, env, {includeCurrent: true})).group, null);
});

test('conflict recovery preserves patch pins and refuses a different range or major', () => {
    const rebuild = (range, version) => {
        const root = {dependencies: {example: range}};
        const lock = {packages: {'': root, 'node_modules/example': {version: '1.0.0'}}};
        return preparation(root, lock, {name: 'example', version}, false, range).manifest
            .dependencies.example;
    };
    assert.equal(rebuild('1.0.0', '1.0.1'), '1.0.1');
    assert.equal(rebuild('~1.0.0', '1.0.1'), '~1.0.1');
    assert.throws(() => rebuild('1.0.0', '1.1.0'));
    assert.throws(() => rebuild('~1.0.0', '1.1.0'));
    assert.throws(() => rebuild('^1.0.0', '2.0.0'));
    assert.throws(() => rebuild('*', '1.0.1'));
});

function conflictingManifest() {
    const f = conflictingLock();
    const after = {...f.manifest, devDependencies: {[f.target.name]: '^' + f.target.version}};
    const next = {...f.proposed, packages: {...f.proposed.packages, '': after}};
    f.api.addFiles('alpha', f.pr.head.sha, {'package.json': after, 'package-lock.json': next});
    const request = f.api.request;
    f.api.request = async (route) =>
        route.includes('/pulls/7/files?')
            ? ['package.json', 'package-lock.json'].map((filename) => ({
                  filename,
                  status: 'modified',
              }))
            : request(route);
    return {...f, after, next};
}

test('rebuilds one narrowed direct range and its lock from master with the original archive identity', async () => {
    const f = conflictingManifest();
    const plan = await f.run();
    assert.ok(plan.group, JSON.stringify(plan));
    assert.deepEqual(plan.group.sources, []);
    assert.equal(plan.group.replacements[0].originalRange, '^1.0.0');
    const validate = (manifest, lock) =>
        validateProposal(
            plan.group.missing[0],
            plan.group,
            f.manifest,
            f.original,
            lock,
            [],
            'high',
            manifest,
        );
    assert.deepEqual(validate(f.after, f.next).replacementTarget, f.target);
    assert.throws(() => validate(f.manifest, f.next));
    const other = structuredClone(f.next);
    other.packages['node_modules/' + f.target.name].integrity =
        'sha512-' + Buffer.alloc(64, 2).toString('base64');
    assert.throws(() => validate(f.after, other), /archive differs/);
    assert.equal((await f.run({prepareMissing: false})).group, null);
    f.api.hold(f.pr, f.target);
    assert.equal((await f.run()).group, null);
});

test('rejects unrelated edits, wider declarations, stale roots and a moved master declaration', async () => {
    for (const change of [
        (f) => {
            f.after.scripts = {test: 'other'};
        },
        (f) => {
            f.after.devDependencies[f.target.name] = '*';
        },
        (f) => {
            f.after.devDependencies[f.target.name] = '~1.1.0';
        },
        (f) => {
            f.after.devDependencies.other = '1.0.0';
        },
        (f) => {
            f.next.packages[''] = f.manifest;
        },
        (f) => {
            f.next.packages['node_modules/extra'] = {version: '1.0.0'};
        },
        (f) =>
            f.api.addFiles('alpha', f.node.sha, {
                'package.json': {...f.manifest, devDependencies: {[f.target.name]: '^1.0.1'}},
                'package-lock.json': f.original,
            }),
    ]) {
        const f = conflictingManifest();
        change(f);
        f.api.addFiles('alpha', f.pr.head.sha, {
            'package.json': f.after,
            'package-lock.json': f.next,
        });
        assert.equal((await f.run()).group, null, String(change));
    }
});

module.exports = {tests};
