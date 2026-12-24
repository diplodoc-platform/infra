const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {runInNewContext} = require('node:vm');
const yaml = require('js-yaml');

const common = require('../../scripts/candidate-train/common');
const planner = require('../../scripts/candidate-train/plan');
const builder = require('../../scripts/candidate-train/build');
const publisher = require('../../scripts/candidate-train/publish');

const tests = [];
const test = (name, fn) => tests.push({name, fn});
const SHA = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);
const root = path.join(__dirname, '../..');
const node = (repo, dependencies = {}, devDependencies = {}) => ({
    repo,
    sha: SHA,
    manifest: {name: `@diplodoc/${repo}`, version: '1.0.0', dependencies, devDependencies},
});

function fixturePlan() {
    const graph = [
        node('utils'),
        node('transform', {'@diplodoc/utils': '^1.0.0'}),
        node('cli', {'@diplodoc/transform': '^1.0.0'}, {}),
    ];
    const selected = [{...graph[0], number: 3, baseSha: SHA}];
    const plan = {
        schema: 1,
        toolSha: SHA,
        metapackageSha: SHA,
        cli: graph[2],
        graph,
        selected,
        readyBy: '2026-10-21T05:00:00.000Z',
    };
    plan.id = common.planId(plan);
    return plan;
}

function fixturePr() {
    return {
        number: 3,
        state: 'open',
        draft: false,
        user: {login: 'dependabot[bot]'},
        base: {ref: 'master', repo: {name: 'utils'}, sha: SHA},
        head: {sha: HEAD, repo: {full_name: 'diplodoc-platform/utils'}},
    };
}

function lock(manifest, version = '1.0.0') {
    const name = Object.keys(manifest.dependencies || {})[0] || 'parser';
    return {
        lockfileVersion: 3,
        packages: {'': structuredClone(manifest), [`node_modules/${name}`]: {version}},
    };
}

function hoistedLock() {
    return {
        lockfileVersion: 3,
        packages: {
            '': {dependencies: {cheerio: '1.2.0', entities: '4.5.0'}},
            'node_modules/cheerio': {version: '1.2.0', dependencies: {htmlparser2: '10.1.0'}},
            'node_modules/cheerio/node_modules/htmlparser2': {
                version: '10.1.0',
                dependencies: {entities: '7.0.1'},
            },
            'node_modules/cheerio/node_modules/entities': {version: '7.0.1'},
            'node_modules/entities': {version: '4.5.0'},
        },
    };
}

test('runtime proof follows dependency edges and accepts relocated exact versions', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'candidate-hoisting-test-'));
    const lock = hoistedLock();
    const oldPath = 'node_modules/cheerio/node_modules/entities';
    const relocated = 'node_modules/cheerio/node_modules/htmlparser2/node_modules/entities';

    for (const [location, manifest] of Object.entries(lock.packages)) {
        if (!location) continue;
        const target = path.join(directory, location === oldPath ? relocated : location);
        fs.mkdirSync(target, {recursive: true});
        common.write(path.join(target, 'package.json'), {
            ...manifest,
            name: location.split('/').at(-1),
        });
    }

    const proof = builder.verifyLockedTree(directory, directory, lock, new Set());
    assert.ok(proof.some((entry) => entry.path === relocated && entry.version === '7.0.1'));
    assert.ok(!proof.some((entry) => entry.path === oldPath));

    common.write(path.join(directory, relocated, 'package.json'), {
        name: 'entities',
        version: '4.5.0',
    });
    assert.throws(
        () => builder.verifyLockedTree(directory, directory, lock, new Set()),
        /Locked resolution mismatch/,
    );

    fs.unlinkSync(path.join(directory, relocated, 'package.json'));
    assert.throws(
        () => builder.verifyLockedTree(directory, directory, lock, new Set()),
        /Locked resolution mismatch/,
    );
    fs.unlinkSync(path.join(directory, 'node_modules/entities/package.json'));
    assert.throws(
        () => builder.verifyLockedTree(directory, directory, lock, new Set()),
        /Missing locked dependency/,
    );
});

test('CLI archive preflight reports both root-provider mismatches and accepts exact isolation', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'candidate-archive-preflight-'));
    const source = node('algolia-extension', {cheerio: '^1.0.0', lodash: '^4.17.21'});
    const name = source.manifest.name;
    const archivePath = path.join('node_modules', name);
    const lock = {
        lockfileVersion: 3,
        packages: {
            '': source.manifest,
            'node_modules/cheerio': {version: '1.2.0', dependencies: {undici: '^7.19.0'}},
            'node_modules/undici': {version: '7.21.0'},
            'node_modules/lodash': {version: '4.17.23'},
        },
    };
    const archives = new Map([[name, {...source, lock, digest: HEAD, lockDigest: SHA}]]);
    const install = (location, manifest) => {
        const target = path.join(directory, location);
        fs.mkdirSync(target, {recursive: true});
        common.write(path.join(target, 'package.json'), manifest);
    };
    const preflight = () =>
        builder.verifyCliArchives({graph: [source]}, directory, archives, archives);

    try {
        install(archivePath, {...source.manifest, dependencyTrain: {sourceSha: source.sha}});
        install('node_modules/cheerio', {name: 'cheerio', version: '1.2.0'});
        install('node_modules/undici', {name: 'undici', version: '7.30.2'});
        install('node_modules/lodash', {name: 'lodash', version: '4.18.1'});

        assert.throws(preflight, (error) => {
            assert.match(error.message, /CLI archive algolia-extension@.*canonical source lock/);
            assert.match(error.message, /undici \(expected 7\.21\.0, installed 7\.30\.2\)/);
            assert.match(error.message, /lodash \(expected 4\.17\.23, installed 4\.18\.1\)/);
            return true;
        });

        for (const [key, manifest] of Object.entries(lock.packages)) {
            if (key)
                install(path.join(archivePath, key), {...manifest, name: key.split('/').at(-1)});
        }

        const [proof] = preflight();
        assert.deepEqual(proof.resolutions, [
            {path: 'node_modules/cheerio', version: '1.2.0'},
            {path: 'node_modules/cheerio/node_modules/undici', version: '7.21.0'},
            {path: 'node_modules/lodash', version: '4.17.23'},
        ]);
    } finally {
        fs.rmSync(directory, {recursive: true, force: true});
    }
});

test('runtime graph retains distinct consumers, peer edges, optional paths and cycles', () => {
    const lock = hoistedLock();
    lock.packages['node_modules/cheerio'].peerDependencies = {entities: '*'};
    lock.packages['node_modules/cheerio/node_modules/htmlparser2'].dependencies.cheerio = '*';
    lock.packages[''].optionalDependencies = {native: '1.0.0'};
    lock.packages['node_modules/native'] = {version: '1.0.0', dependencies: {entities: '*'}};

    const proof = builder.runtimeVersions(lock, new Set());
    assert.ok(
        proof.some((item) => item.path === 'node_modules/entities' && item.version === '4.5.0'),
    );
    assert.ok(
        proof.some(
            (item) =>
                item.path === 'node_modules/cheerio/node_modules/entities' &&
                item.version === '7.0.1',
        ),
    );
    assert.ok(proof.some((item) => item.path.endsWith('htmlparser2/node_modules/cheerio')));
    assert.ok(
        proof.some(
            (item) => item.path === 'node_modules/native/node_modules/entities' && item.optional,
        ),
    );
    assert.deepEqual(builder.runtimeVersions(lock, new Set(['cheerio', 'entities', 'native'])), []);

    delete lock.packages['node_modules/cheerio/node_modules/htmlparser2'];
    assert.throws(
        () => builder.runtimeVersions(lock, new Set()),
        /Missing locked runtime dependency/,
    );
});

test('runtime proof rejects excessive depth instead of dropping unchecked edges', () => {
    const lock = {lockfileVersion: 3, packages: {'': {dependencies: {p0: '*'}}}};

    for (let index = 0; index < 102; index++) {
        lock.packages[`node_modules/p${index}`] = {
            version: '1.0.0',
            dependencies: index < 101 ? {[`p${index + 1}`]: '*'} : {},
        };
    }

    assert.throws(() => builder.runtimeVersions(lock, new Set()), /depth exceeds the proof limit/);
});

test('candidate allowlist supports all or explicit unique targets and excludes direct CLI updates', () => {
    assert.deepEqual(planner.allowlist('cut-extension, utils'), ['cut-extension', 'utils']);
    assert.deepEqual(planner.allowlist('all'), ['all']);
    assert.deepEqual(planner.allowlist('a,b,c,d'), ['a', 'b', 'c', 'd']);
    for (const value of ['', 'cli', 'utils,utils', '../utils', '*', 'all,utils']) {
        assert.throws(() => planner.allowlist(value));
    }
});

test('selection reports do not confuse an empty or planned train with successful validation', () => {
    const plan = fixturePlan();
    plan.excluded = [];
    assert.match(planner.renderSelection(plan), /not yet verified/);
    plan.selected = [];
    assert.match(planner.renderSelection(plan), /No candidate has been validated/);
});

test('exact PR selection rejects ambiguous inputs before making requests', async () => {
    const request = async () => assert.fail('Invalid selection must not access the API');

    for (const number of ['-1', '1.5', 'NaN', '9007199254740992']) {
        await assert.rejects(
            planner.planTrain(
                {DEPENDENCY_TRAIN_REPOSITORIES: 'utils', DEPENDENCY_TRAIN_PR_NUMBER: number},
                request,
            ),
            /Invalid source PR number/,
        );
    }

    await assert.rejects(
        planner.planTrain(
            {DEPENDENCY_TRAIN_REPOSITORIES: 'utils,transform', DEPENDENCY_TRAIN_PR_NUMBER: '160'},
            request,
        ),
        /An exact PR requires one repository/,
    );
});

test('publisher refuses preparation without explicit run approval', async () => {
    await assert.rejects(
        publisher.publish(fixturePlan(), 'must-not-be-read', {GITHUB_SHA: SHA}, async () =>
            assert.fail('Unapproved publication must not access the API'),
        ),
        /Preparation is not approved/,
    );
});

test('registered unrelated packages may have an unscoped npm name', () => {
    const plan = fixturePlan();
    const extension = node('vscode-extension');
    extension.manifest.name = 'diplodoc-vsc-extension';
    plan.graph.push(extension);
    assert.equal(common.validatePlan(plan), plan);
    assert.deepEqual(
        common.buildOrder(plan.graph, plan.selected).map((item) => item.repo),
        ['utils', 'transform', 'cli'],
    );
});

test('real Dependabot manifest and lock-only minor changes are selected', () => {
    const before = {name: '@diplodoc/utils', dependencies: {'@types/example': '^1.0.0'}};
    const after = {...before, dependencies: {'@types/example': '^1.1.0'}};
    for (const manifest of [after, before]) {
        const result = planner.assess(
            fixturePr(),
            [{filename: 'package-lock.json', status: 'modified'}],
            before,
            manifest,
            lock(before),
            lock(manifest, '1.1.0'),
            [],
        );
        assert.ok(result.summary.total > 0);
    }
});

test('selection rejects forged authors, stale locks, script edits, majors and workflow changes', () => {
    const before = {name: '@diplodoc/utils', dependencies: {'@types/example': '^1.0.0'}};
    const after = {...before, dependencies: {'@types/example': '^1.1.0'}};
    const files = [{filename: 'package-lock.json', status: 'modified'}];
    const run = (pr, changed, manifest, targetLock = lock(manifest, '1.1.0')) =>
        planner.assess(pr, changed, before, manifest, lock(before), targetLock, []);
    assert.throws(() => run({...fixturePr(), user: {login: 'someone'}}, files, after));
    assert.throws(() => run(fixturePr(), files, {...after, scripts: {prepare: 'bad'}}));
    assert.throws(() => run(fixturePr(), [{filename: '.github/workflows/x.yml'}], after));
    assert.throws(() => run(fixturePr(), files, after, lock(before)));
    const major = {...after, dependencies: {'@types/example': '^2.0.0'}};
    assert.throws(() => run(fixturePr(), files, major, lock(major, '2.0.0')));
});

test('build graph rebuilds every affected runtime consumer through CLI', () => {
    const plan = fixturePlan();
    assert.deepEqual(
        common.buildOrder(plan.graph, plan.selected).map((item) => item.repo),
        ['utils', 'transform', 'cli'],
    );
    assert.throws(() => common.buildOrder([...plan.graph, node('unrelated')], [node('unrelated')]));
});

test('components cannot be substituted without rebuilding client browser/SSR assets', () => {
    const graph = [
        node('components'),
        node('client', {}, {'@diplodoc/components': '^1.0.0'}),
        node('cli', {'@diplodoc/client': '^1.0.0'}),
    ];
    assert.deepEqual(
        common.buildOrder(graph, [graph[0]]).map((item) => item.repo),
        ['components', 'client', 'cli'],
    );
});

test('affected build cycles fail closed', () => {
    const graph = [
        node('a', {'@diplodoc/b': '^1.0.0'}),
        node('b', {'@diplodoc/a': '^1.0.0'}),
        node('cli', {'@diplodoc/a': '^1.0.0'}),
    ];
    assert.throws(() => common.buildOrder(graph, [graph[0]]));
});

test('package builds use only their modeled inputs and preserve independent dev dependencies', () => {
    const leaf = node('utils');
    const transform = node('transform', {'@diplodoc/utils': '^1.0.0'});
    const client = node('client', {}, {'@diplodoc/transform': '^1.0.0'});
    const search = node('search-extension', {}, {'@diplodoc/client': '^5.14.9'});
    const independent = node('translation');
    const plan = {graph: [leaf, transform, client, search, independent], selected: [leaf, search]};
    const archives = new Map(
        [leaf, transform, client, independent].map(({repo, manifest}) => [manifest.name, {repo}]),
    );

    assert.deepEqual(
        [...builder.sourceBuildArchives(plan, client, archives).keys()],
        ['@diplodoc/utils', '@diplodoc/transform'],
    );
    const searchArchives = builder.sourceBuildArchives(plan, search, archives);
    assert.equal(searchArchives.size, 0);
    const effectiveSearch = builder.withArchives(search.manifest, searchArchives);
    assert.deepEqual(effectiveSearch.devDependencies, search.manifest.devDependencies);
    assert.deepEqual(effectiveSearch.overrides, {});
});

test('archive specs are relocatable and preserve unrelated scripts and nested overrides', () => {
    const manifest = {
        dependencies: {'@diplodoc/utils': '^1.0.0'},
        scripts: {prepare: 'custom'},
        overrides: {'@diplodoc/utils': {parser: '1.2.3'}, other: '2.0.0'},
    };
    const result = builder.withArchives(manifest, new Map([['@diplodoc/utils', {repo: 'utils'}]]));
    assert.equal(result.dependencies['@diplodoc/utils'], 'file:dependency-train/payload/utils.tgz');
    assert.deepEqual(result.overrides['@diplodoc/utils'], {
        parser: '1.2.3',
        '.': result.dependencies['@diplodoc/utils'],
    });
    assert.deepEqual(result.scripts, manifest.scripts);
    assert.equal(result.overrides.other, '2.0.0');
});

test('only trusted opt-in archives add candidate CLI dependencies without changing source manifests', () => {
    const manifest = {
        name: '@diplodoc/cli',
        dependencies: {'@diplodoc/utils': '^1.0.0'},
        devDependencies: {'@diplodoc/yfmlint': '^1.0.0'},
        scripts: {build: 'original-build'},
    };
    const original = structuredClone(manifest);
    const archives = new Map([
        ['@diplodoc/html-extension', {repo: 'html-extension'}],
        ['@diplodoc/yfmlint', {repo: 'yfmlint'}],
        ['@diplodoc/unregistered', {repo: 'unregistered'}],
    ]);
    const result = builder.withArchives(manifest, archives);

    assert.equal(
        result.dependencies['@diplodoc/html-extension'],
        'file:dependency-train/payload/html-extension.tgz',
    );
    assert.equal(
        result.devDependencies['@diplodoc/yfmlint'],
        'file:dependency-train/payload/yfmlint.tgz',
    );
    assert.ok(!Object.hasOwn(result.dependencies, '@diplodoc/unregistered'));
    assert.deepEqual(result.scripts, manifest.scripts);
    assert.deepEqual(manifest, original);

    const ordinary = builder.withArchives({...manifest, name: '@diplodoc/client'}, archives);
    assert.ok(!Object.hasOwn(ordinary.dependencies, '@diplodoc/html-extension'));
    const forged = builder.withArchives(
        manifest,
        new Map([['@diplodoc/html-extension', {repo: 'another-extension'}]]),
    );
    assert.ok(!Object.hasOwn(forged.dependencies, '@diplodoc/html-extension'));

    const declared = builder.withArchives(
        {...manifest, devDependencies: {'@diplodoc/html-extension': '^1.0.0'}},
        archives,
    );
    assert.ok(!Object.hasOwn(declared.dependencies, '@diplodoc/html-extension'));
    assert.equal(
        declared.devDependencies['@diplodoc/html-extension'],
        'file:dependency-train/payload/html-extension.tgz',
    );
});

test('installed-resolution proof rejects a silent fallback to another locked version', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'candidate-resolution-test-'));
    fs.mkdirSync(path.join(directory, 'node_modules/parser'), {recursive: true});
    common.write(path.join(directory, 'node_modules/parser/package.json'), {
        name: 'parser',
        version: '1.0.0',
    });
    assert.throws(() =>
        builder.verifyLockedTree(
            directory,
            directory,
            lock({dependencies: {parser: '*'}}, '1.1.0'),
            new Set(),
        ),
    );
    assert.equal(
        builder.verifyLockedTree(
            directory,
            directory,
            lock({dependencies: {parser: '*'}}),
            new Set(),
        ).length,
        1,
    );
});

test('publisher accepts only canonical dependency payloads and rejects scripts, extra files and symlinks', () => {
    const plan = fixturePlan();
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'candidate-payload-test-'));
    const order = common
        .buildOrder(plan.graph, plan.selected)
        .filter((item) => item.repo !== 'cli');
    fs.mkdirSync(path.join(directory, 'dependency-train/payload'), {recursive: true});
    const manifest = builder.withArchives(
        plan.cli.manifest,
        new Map(order.map((item) => [item.manifest.name, item])),
    );
    manifest.files = ['dependency-train'];
    common.write(path.join(directory, 'package.json'), manifest);
    const registry = (item) => ({
        ...item.manifest,
        resolved: `https://registry.npmjs.org/${item.manifest.name}/-/${item.repo}-1.0.0.tgz`,
        integrity: `sha512-${require('node:crypto').createHash('sha512').update(item.repo).digest('base64')}`,
    });
    const baseline = {lockfileVersion: 3, packages: {'': plan.cli.manifest}};
    const candidate = {lockfileVersion: 3, packages: {'': manifest}};
    const locks = new Map();

    for (const item of order) {
        baseline.packages[`node_modules/${item.manifest.name}`] = registry(item);
        candidate.packages[`node_modules/${item.manifest.name}`] = {
            ...item.manifest,
            resolved: `file:dependency-train/payload/${item.repo}.tgz`,
            integrity: registry(item).integrity,
        };
        locks.set(item.repo, {
            lockfileVersion: 3,
            packages: {
                '': item.manifest,
                ...(item.repo === 'transform'
                    ? {'node_modules/@diplodoc/utils': registry(order[0])}
                    : {}),
            },
        });
    }
    common.write(path.join(directory, 'package-lock.json'), candidate);
    const packages = order.map((item) => {
        const bytes = Buffer.from(item.repo);
        fs.writeFileSync(path.join(directory, `dependency-train/payload/${item.repo}.tgz`), bytes);
        return {
            repo: item.repo,
            name: item.manifest.name,
            sourceSha: item.sha,
            archiveSha256: common.digest(bytes),
            sourceLockSha256: common.digest(JSON.stringify(locks.get(item.repo))),
            resolutions: [],
        };
    });
    common.write(path.join(directory, 'dependency-train/proof.json'), {
        schema: 1,
        trainId: plan.id,
        toolSha: SHA,
        cliBaseSha: SHA,
        packages,
    });
    const validate = () => publisher.validatePayload(plan, directory, locks, baseline);

    assert.equal(validate().length, 5);
    common.write(path.join(directory, 'package.json'), {...manifest, scripts: {prepare: 'bad'}});
    assert.throws(validate);
    common.write(path.join(directory, 'package.json'), manifest);
    fs.writeFileSync(path.join(directory, 'extra.js'), 'bad');
    assert.throws(validate);
    fs.unlinkSync(path.join(directory, 'extra.js'));
    if (process.platform !== 'win32') {
        fs.symlinkSync(path.join(directory, 'package.json'), path.join(directory, 'unexpected'));
        assert.throws(validate);
    }
});

test('manual preparation does not require enabling scheduled execution', () => {
    const workflow = yaml.load(
        fs.readFileSync(
            path.join(root, '.github/workflows/dependency-candidate-train.yml'),
            'utf8',
        ),
    );

    assert.equal(workflow.on.workflow_dispatch.inputs.dry_run.default, true);
    assert.equal(workflow.on.workflow_dispatch.inputs.pr_number.default, 0);
    assert.equal(workflow.on.workflow_dispatch.inputs.wave.default, 1);
    assert.deepEqual(Object.keys(workflow.jobs), [
        'direct-cli',
        'integration-comparisons',
        'discover',
        'refresh',
        'select',
        'build',
        'publish-baseline-alignment',
        'complete-baseline-alignment',
        'build-second',
        'build-third',
        'publish',
    ]);

    const comparison = workflow.jobs['integration-comparisons'];
    const app = comparison.steps.find((step) => step.id === 'testpack');
    assert.equal(app.with.repositories, 'testpack');
    assert.equal(app.with['permission-actions'], 'write');
    const discoverContext = {
        needs: {'integration-comparisons': {result: 'skipped'}},
        cancelled: () => false,
    };
    assert.equal(runInNewContext(comparison.if, {github: {event_name: 'schedule'}}), false);
    for (const enabled of ['', 'false', 'true']) {
        const vars = {
            DEPENDENCY_CANDIDATE_TRAIN_ENABLED: enabled,
            DEPENDENCY_TRAIN_AUTOMATIC_GROUPS_ENABLED: 'true',
        };

        assert.equal(
            runInNewContext(workflow.jobs.discover.if, {
                ...discoverContext,
                github: {event_name: 'schedule'},
                vars,
            }),
            enabled === 'true',
        );
        assert.equal(
            runInNewContext(workflow.jobs.discover.if, {
                ...discoverContext,
                github: {event_name: 'schedule'},
                vars: {...vars, DEPENDENCY_TRAIN_AUTOMATIC_GROUPS_ENABLED: 'false'},
            }),
            false,
            'Deploying the new group selector must not activate a schedule',
        );

        for (const dryRun of ['', true, false]) {
            const actual = runInNewContext(workflow.jobs.build.if, {
                needs: {
                    select: {
                        result: 'success',
                        outputs: {
                            selected: '1',
                            'preparation-available': 'true',
                            'baseline-repositories': '',
                        },
                    },
                },
                cancelled: () => false,
                vars,
                github: {event_name: 'workflow_dispatch'},
                inputs: {dry_run: dryRun},
                toJSON: JSON.stringify,
            });

            assert.equal(actual, dryRun === false);
        }

        for (const available of ['', 'false']) {
            const actual = runInNewContext(workflow.jobs.build.if, {
                needs: {
                    select: {
                        result: 'success',
                        outputs: {
                            selected: '1',
                            'preparation-available': available,
                            'baseline-repositories': '',
                        },
                    },
                },
                cancelled: () => false,
                vars,
                github: {event_name: 'workflow_dispatch'},
                inputs: {dry_run: false},
                toJSON: JSON.stringify,
            });

            assert.equal(actual, false, 'An open or unknown candidate must block a build');
        }
    }
});

test('live Morning repairs sources while dry runs and untrusted refs stay read-only', () => {
    const {jobs} = yaml.load(
        fs.readFileSync(
            path.join(root, '.github/workflows/dependency-candidate-train.yml'),
            'utf8',
        ),
    );
    const direct = jobs['direct-cli'].env.DEPENDENCY_TRAIN_DIRECT_CLI_REFRESH.slice(3, -2);
    const missing = jobs.refresh.with.prepare_missing.slice(3, -2);
    const inputs = {
        dry_run: false,
        selection_mode: 'cohort',
        cohort_prs: '',
        cohort_dependency: '',
        pr_number: 0,
        wave: 1,
    };
    const context = {
        inputs,
        github: {
            repository: 'diplodoc-platform/infra',
            ref: 'refs/heads/master',
            event_name: 'workflow_dispatch',
        },
        vars: {},
        toJSON: JSON.stringify,
    };

    context.needs = {discover: {result: 'success'}};
    context.cancelled = () => false;
    assert.equal(runInNewContext(jobs.refresh.if, context), true);
    for (const result of ['skipped', 'failure', 'cancelled']) {
        assert.equal(
            runInNewContext(jobs.refresh.if, {...context, needs: {discover: {result}}}),
            false,
        );
    }
    assert.equal(runInNewContext(jobs.refresh.if, {...context, cancelled: () => true}), false);
    assert.equal(runInNewContext(missing, context), true);
    assert.equal(runInNewContext(direct, context), true);

    const dryRun = {...context, inputs: {...inputs, dry_run: true}};
    assert.equal(runInNewContext(jobs.refresh.if, dryRun), false);
    assert.equal(runInNewContext(direct, dryRun), false);
    assert.equal(
        runInNewContext(direct, {
            ...context,
            github: {...context.github, ref: 'refs/heads/feature'},
        }),
        false,
    );

    const scheduled = {...context, github: {...context.github, event_name: 'schedule'}};
    assert.equal(runInNewContext(jobs.refresh.if, scheduled), false);
    assert.equal(runInNewContext(missing, scheduled), false);
    assert.equal(runInNewContext(direct, scheduled), false);
    scheduled.vars = {
        DEPENDENCY_TRAIN_MORNING_REFRESH_ENABLED: 'true',
        DEPENDENCY_TRAIN_PREPARE_MISSING_ENABLED: 'true',
    };
    assert.equal(runInNewContext(jobs.refresh.if, scheduled), true);
    assert.equal(runInNewContext(missing, scheduled), true);
    assert.equal(runInNewContext(direct, scheduled), true);
});

test('Morning builds a ready group even when the optional Refresh is skipped', () => {
    const {jobs} = yaml.load(
        fs.readFileSync(
            path.join(root, '.github/workflows/dependency-candidate-train.yml'),
            'utf8',
        ),
    );
    const ready = {
        result: 'success',
        outputs: {selected: '1', 'preparation-available': 'true', 'baseline-repositories': ''},
    };
    const selected = (refresh) =>
        runInNewContext(jobs.select.if, {
            needs: {discover: {result: 'success'}, refresh: {result: refresh}},
            cancelled: () => false,
        });
    const build = (result, isCancelled = false) =>
        runInNewContext(jobs.build.if, {
            needs: {select: {...ready, result}},
            github: {event_name: 'schedule'},
            vars: {DEPENDENCY_CANDIDATE_TRAIN_ENABLED: 'true'},
            cancelled: () => isCancelled,
        });

    // Without an explicit status function GitHub adds success(), which rejects the skipped ancestor.
    assert.match(jobs.build.if, /!cancelled\(\)/);
    assert.equal(selected('skipped'), true);
    assert.equal(build('success'), true);
    assert.equal(selected('failure'), false);

    for (const result of ['failure', 'skipped', 'cancelled']) {
        assert.equal(build(result), false);
    }
    assert.equal(build('success', true), false);
});

test('baseline drift waits for verified companion PRs before building CLI', () => {
    const {jobs} = yaml.load(
        fs.readFileSync(
            path.join(root, '.github/workflows/dependency-candidate-train.yml'),
            'utf8',
        ),
    );
    const context = {
        needs: {
            select: {
                result: 'success',
                outputs: {
                    selected: '1',
                    'preparation-available': 'true',
                    'baseline-repositories': 'translation',
                },
            },
        },
        inputs: {dry_run: false, cohort_prs: '', selection_mode: 'cohort'},
        github: {
            repository: 'diplodoc-platform/infra',
            ref: 'refs/heads/master',
            event_name: 'workflow_dispatch',
        },
        vars: {DEPENDENCY_TRAIN_PREPARE_MISSING_ENABLED: 'true'},
        cancelled: () => false,
        toJSON: JSON.stringify,
    };
    const build = (result) =>
        runInNewContext(
            jobs.build.if.replaceAll('needs.complete-baseline-alignment', 'needs.baseline'),
            {...context, needs: {...context.needs, baseline: {result}}},
        );
    const expression = jobs['publish-baseline-alignment'].if;
    const complete = jobs['complete-baseline-alignment'].if.replaceAll(
        'needs.publish-baseline-alignment',
        'needs.publish',
    );
    for (const result of ['success', 'skipped', 'failure', 'cancelled']) {
        assert.equal(
            runInNewContext(complete, {...context, needs: {...context.needs, publish: {result}}}),
            result === 'success',
        );
        assert.equal(
            runInNewContext(expression, {
                ...context,
                needs: {select: {...context.needs.select, result}},
            }),
            result === 'success',
        );
    }
    for (const condition of [expression, complete]) {
        assert.equal(runInNewContext(condition, {...context, cancelled: () => true}), false);
    }
    assert.equal(runInNewContext(expression, context), true);
    assert.equal(build('skipped'), false);
    assert.equal(build('failure'), false);
    assert.equal(build('success'), true);
    assert.equal(
        runInNewContext(expression, {...context, inputs: {...context.inputs, dry_run: true}}),
        false,
    );
    assert.equal(
        runInNewContext(expression, {
            ...context,
            github: {...context.github, ref: 'refs/heads/topic'},
        }),
        false,
    );
});

test('Morning advances only after a reported dependency mismatch and publishes at most one payload', () => {
    const workflow = yaml.load(
        fs.readFileSync(
            path.join(root, '.github/workflows/dependency-candidate-train.yml'),
            'utf8',
        ),
    );
    const {jobs} = workflow;
    for (const [index, name] of ['build', 'build-second', 'build-third'].entries()) {
        assert.equal(jobs[name].uses, './.github/workflows/dependency-candidate-build.yml');
        assert.equal(jobs[name].with['group-offset'], String(index));
    }
    for (const [name, previousName, attempts] of [
        ['build-second', 'build', '2'],
        ['build-third', 'build-second', '3'],
    ]) {
        const condition = jobs[name].if.replaceAll(`needs.${previousName}`, 'previous');
        const needs = {select: {result: 'success', outputs: {attempts}}};
        assert.match(condition, /!cancelled\(\)/);
        const next = (result, passed, isCancelled = false) =>
            runInNewContext(condition, {
                needs,
                previous: {result, outputs: {passed}},
                cancelled: () => isCancelled,
            });
        for (const [passed, expected] of [
            ['', false],
            ['false', true],
            ['true', false],
        ])
            assert.equal(next('success', passed), expected);
        for (const result of ['skipped', 'failure', 'cancelled']) {
            assert.equal(next(result, 'false'), false);
        }
        assert.equal(next('success', 'false', true), false);
    }

    const publish = jobs.publish.if
        .replaceAll(/needs\.(build-second|build-third)/g, 'needs["$1"]')
        .replaceAll(' != ', ' !== ')
        .replaceAll(' == ', ' === ');
    const empty = {result: 'skipped', outputs: {'payload-artifact': ''}};
    const needs = {build: empty, 'build-second': empty, 'build-third': empty};
    const canPublish = (state) => runInNewContext(publish, {needs: state, cancelled: () => false});
    assert.equal(canPublish(needs), false);
    assert.equal(
        canPublish({
            ...needs,
            'build-second': {result: 'success', outputs: {'payload-artifact': '123'}},
        }),
        true,
    );
    assert.equal(
        canPublish({
            ...needs,
            'build-third': {result: 'failure', outputs: {'payload-artifact': '123'}},
        }),
        false,
    );
});

test('only a dependency resolution mismatch can request a fallback attempt', () => {
    const mismatch = new common.CandidateResolutionMismatch('wrong installed version');
    const reports = [];
    const run = (error, allowFallback) =>
        builder.runAttempt(
            {},
            '',
            allowFallback,
            () => {
                if (error) throw error;
            },
            (message) => reports.push(message),
        );

    assert.equal(run(null, true), true);
    assert.equal(run(mismatch, true), false);
    assert.throws(() => run(mismatch, false), /wrong installed version/);
    assert.throws(() => run(new Error('tests failed'), true), /tests failed/);
    assert.deepEqual(reports, ['wrong installed version']);
});

test('Morning exposes separate outcomes for ops without starting a build', () => {
    const workflow = yaml.load(
        fs.readFileSync(
            path.join(root, '.github/workflows/dependency-candidate-train.yml'),
            'utf8',
        ),
    );
    const runName = workflow['run-name'];
    const expression = runName.slice(runName.indexOf('${{') + 3, -2).trim();
    for (const dryRun of [true, false]) {
        assert.equal(
            runInNewContext(expression, {
                github: {event_name: 'workflow_dispatch'},
                inputs: {dry_run: dryRun},
            }),
            dryRun ? 'dry-run' : 'prepare',
        );
    }
    assert.equal(
        runInNewContext(expression, {github: {event_name: 'schedule'}, inputs: {}}),
        'prepare',
    );

    const attempts = workflow.jobs.select.outputs.attempts.slice(3, -2).trim();
    assert.equal(
        runInNewContext(attempts.replace('steps.open-candidate', 'steps.open'), {
            steps: {open: {outputs: {replacing: 'true'}}, plan: {outputs: {attempts: '3'}}},
        }),
        '1',
        'Replacing a stale candidate must keep the same group',
    );

    const steps = workflow.jobs.select.steps;
    const empty = steps.find((step) => step.name === 'No eligible dependency group');
    const blocked = steps.find(
        (step) => step.name === 'Preparation blocked by an open CLI candidate',
    );
    const open = steps.find((step) => step.id === 'open-candidate');
    const initialBlock = {
        needs: {refresh: {outputs: {blocked: 'true'}}},
        steps: {plan: {outputs: {selected: '0'}}},
    };
    assert.equal(runInNewContext(empty.if, initialBlock), false);
    assert.equal(
        runInNewContext(blocked.if.replace('steps.open-candidate', 'steps.open'), initialBlock),
        true,
    );

    for (const selected of ['0', '1']) {
        for (const available of ['false', 'true']) {
            const state = {
                steps: {plan: {outputs: {selected}}, open: {outputs: {available}}},
                needs: {refresh: {outputs: {}}},
            };
            assert.equal(runInNewContext(empty.if, state), selected === '0');
            assert.equal(runInNewContext(open.if, state), selected !== '0');
            assert.equal(
                runInNewContext(blocked.if.replace('steps.open-candidate', 'steps.open'), state),
                selected !== '0' && available === 'false',
            );
        }
    }
});

test('Morning prepares one automatic apply group only on master', () => {
    const load = (name) =>
        yaml.load(fs.readFileSync(path.join(root, `.github/workflows/${name}.yml`), 'utf8'));
    const {jobs} = load('dependency-candidate-train');
    const gate = jobs.refresh;
    const github = {
        event_name: 'workflow_dispatch',
        repository: 'diplodoc-platform/infra',
        ref: 'refs/heads/master',
    };
    const inputs = {
        dry_run: false,
        selection_mode: 'cohort',
        cohort_prs: '',
        cohort_dependency: '',
        pr_number: 0,
        wave: 1,
    };
    const allowed = (event, dispatch, flag = '') =>
        runInNewContext(gate.if, {
            needs: {discover: {result: 'success'}},
            cancelled: () => false,
            github: {...github, ...event},
            inputs: {...inputs, ...dispatch},
            vars: {DEPENDENCY_TRAIN_MORNING_REFRESH_ENABLED: flag},
            toJSON: JSON.stringify,
        });
    assert.equal(allowed(), true);
    assert.equal(allowed({ref: 'refs/heads/codex/test'}), false);
    for (const override of [
        {dry_run: true},
        {selection_mode: 'wave'},
        {cohort_prs: 'transform#1'},
        {cohort_dependency: 'lodash'},
        {pr_number: 1},
        {wave: 2},
    ]) {
        assert.equal(allowed({}, override), false);
    }
    assert.equal(allowed({event_name: 'schedule'}), false);
    assert.equal(allowed({event_name: 'schedule'}, {}, 'true'), true);
    assert.equal(jobs.refresh.uses, './.github/workflows/dependency-refresh.yml');
    assert.deepEqual(Object.keys(jobs.refresh.secrets), [
        'INFRA_APPROVER_PAT',
        'INFRA_APP_ID',
        'INFRA_APP_PRIVATE_KEY',
    ]);
    const refresh = load('dependency-refresh').jobs;
    for (const job of [refresh.refresh, refresh['publish-group']]) {
        const token = job.steps.find((step) => step.id === 'evidence');
        assert.equal(token.with.repositories, 'components');
        assert.deepEqual(
            Object.keys(token.with).filter((key) => key.startsWith('permission-')),
            ['permission-actions'],
        );
        assert.equal(token.with['permission-actions'], 'read');
        assert.equal(runInNewContext(token.if, {github}), true);
        assert.equal(
            runInNewContext(token.if, {github: {...github, ref: 'refs/heads/topic'}}),
            false,
        );
        const readers = job.steps.filter((step) => step.env?.TRAIN_COMPONENT_LOG_TOKEN);
        assert.equal(readers.length, 1);
        assert.match(readers[0].run, /candidate-train\/(refresh|prepare-publish)\.js$/);
    }
    const publishMissing = refresh['publish-group'].if;
    for (const result of ['success', 'failure', 'skipped', 'cancelled']) {
        assert.equal(
            runInNewContext(publishMissing, {
                github,
                inputs,
                needs: {refresh: {result, outputs: {missing: 'alpha'}}},
                cancelled: () => false,
            }),
            result === 'success',
        );
    }
    const inline = {
        inputs: {from_morning: true},
        github: {
            workflow_ref:
                'diplodoc-platform/infra/.github/workflows/dependency-candidate-train.yml@refs/heads/master',
        },
    };
    assert.equal(runInNewContext(refresh.refresh.if, inline), true);
    assert.equal(runInNewContext(refresh.refresh.if, {...inline, github: {}}), false);
    for (const receipt of ['', 'prepared']) {
        assert.equal(
            runInNewContext(refresh.reconcile.if.replace('needs.publish-group', 'needs.publish'), {
                ...inline,
                cancelled: () => false,
                needs: {publish: {outputs: {receipt: ''}}, refresh: {outputs: {receipt}}},
            }),
            Boolean(receipt),
        );
    }
    assert.match(
        jobs.select.steps.find(({id}) => id === 'plan').env.DEPENDENCY_TRAIN_REFRESH_RECEIPT,
        /needs\.refresh\.outputs\.receipt/,
    );
    for (const result of ['success', 'skipped', 'failure', 'cancelled']) {
        assert.equal(
            runInNewContext(jobs.select.if, {
                cancelled: () => false,
                needs: {discover: {result: 'success'}, refresh: {result}},
            }),
            ['success', 'skipped'].includes(result),
        );
    }
});

test('manual wave accepts string and numeric inputs without JSON quotes or a zero fallback', () => {
    const workflow = yaml.load(
        fs.readFileSync(
            path.join(root, '.github/workflows/dependency-candidate-train.yml'),
            'utf8',
        ),
    );
    const expression = workflow.env.DEPENDENCY_TRAIN_WAVE.slice(3, -2).trim();

    const format = (pattern, value) => {
        assert.equal(pattern, '{0}');
        return String(value);
    };

    for (const wave of [0, 1, 2, '0', '1', '2']) {
        assert.equal(
            runInNewContext(expression, {
                github: {event_name: 'workflow_dispatch'},
                inputs: {wave},
                format,
            }),
            String(wave),
        );
    }
    assert.equal(
        runInNewContext(expression, {
            github: {event_name: 'schedule'},
            inputs: {},
            format,
        }),
        '1',
    );
});

test('manual zero wave remains invalid before any candidate lookup', async () => {
    await assert.rejects(
        planner.planTrain(
            {DEPENDENCY_TRAIN_REPOSITORIES: 'all', DEPENDENCY_TRAIN_WAVE: '0'},
            async () => assert.fail('An invalid wave must not access the API'),
        ),
        /Invalid wave number/,
    );
});

test('publisher installs locked tooling without lifecycle scripts before credentials or validation', () => {
    const workflow = yaml.load(
        fs.readFileSync(
            path.join(root, '.github/workflows/dependency-candidate-train.yml'),
            'utf8',
        ),
    );
    const steps = workflow.jobs.publish.steps;
    const install = steps.findIndex((step) => step.run === 'npm ci --ignore-scripts');
    const credentials = steps.findIndex((step) => JSON.stringify(step).includes('secrets.'));
    const validation = steps.findIndex((step) => step.run?.includes('candidate-train/publish.js'));

    assert.ok(install >= 0, 'A fresh publisher checkout needs its trusted tooling dependencies');
    assert.ok(install < credentials && install < validation);
    assert.ok(!JSON.stringify(steps.slice(0, install + 1)).includes('secrets.'));
});

test('Morning grants scoped Actions retry only to the live wait steps', () => {
    const load = (file) => yaml.load(fs.readFileSync(path.join(root, '.github', file), 'utf8'));
    const refresh = load('workflows/dependency-refresh.yml').jobs;
    const morning = load('workflows/dependency-candidate-train.yml').jobs;
    for (const name of ['refresh', 'publish-group', 'publish-reconciliation']) {
        const steps = refresh[name].steps;
        const wait = steps.find((s) => s.uses === './.github/actions/wait-source-ci');
        assert.ok(steps.findIndex((s) => s.id === 'apply') < steps.indexOf(wait));
        assert.equal(wait.with.receipt, '${{ steps.apply.outputs.receipt }}');
        const env = {
            inputs: {from_morning: true},
            steps: {apply: {outputs: {receipt: 'ready'}}},
            github: {
                workflow_ref:
                    'diplodoc-platform/infra/.github/workflows/dependency-candidate-train.yml@refs/heads/master',
            },
            vars: {MACOS_RUNNER_RETRY_ENABLED: 'true'},
        };
        assert.equal(runInNewContext(wait.if, env), true);
        for (const patch of [
            {inputs: {}},
            {github: {}},
            {vars: {}},
            {steps: {apply: {outputs: {receipt: ''}}}},
        ])
            assert.equal(runInNewContext(wait.if, {...env, ...patch}), false);
    }
    const wait = load('actions/wait-source-ci/action.yml').runs.steps;
    assert.equal(wait[1].run, 'node scripts/candidate-train/refresh-receipt.js');
    assert.match(wait[0].with.repositories, /inputs\.receipt.*sources\.\*\.repo/);
    for (const steps of [
        wait,
        morning['direct-cli'].steps,
        morning['complete-baseline-alignment'].steps,
    ]) {
        const mint = steps.find((s) => s.id === 'capacity');
        assert.equal(mint.with.owner, 'diplodoc-platform');
        assert.deepEqual(
            Object.keys(mint.with).filter((k) => k.startsWith('permission-')),
            ['permission-actions'],
        );
        assert.equal(mint.with['permission-actions'], 'write');
        assert.ok(mint.with.repositories);
        assert.equal(steps.filter((s) => s.env?.TRAIN_MACOS_RETRY_TOKEN).length, 1);
    }
});

test('GitHub preparation cannot access internal APIs or notification credentials', () => {
    const source = fs.readFileSync(
        path.join(root, '.github/workflows/dependency-candidate-train.yml'),
        'utf8',
    );
    const workflow = yaml.load(source);

    assert.ok(!JSON.stringify(workflow.jobs.build).includes('secrets.'));
    assert.ok(!JSON.stringify(workflow.jobs.select).includes('secrets.'));
    assert.ok(!JSON.stringify(workflow.jobs.discover).includes('secrets.'));
    assert.doesNotMatch(
        source,
        /TRAIN_(?:CI|REVIEW|MESSENGER|CA)|OBSERVER_RUNNER|preflight|observe\.js|notify\.js/,
    );

    const reusable = yaml.load(
        fs.readFileSync(
            path.join(root, '.github/workflows/dependency-candidate-build.yml'),
            'utf8',
        ),
    );
    assert.ok(!JSON.stringify(reusable).includes('secrets.'));
    for (const job of [workflow.jobs.select, reusable.jobs.build, workflow.jobs.publish]) {
        const checkout = job.steps.find((step) => step.uses?.startsWith('actions/checkout@'));

        assert.equal(checkout.with.ref, '${{ github.sha }}');
        assert.equal(checkout.with['persist-credentials'], false);
    }

    assert.equal(
        workflow.jobs.publish.steps.find((step) => step.id === 'app').with.repositories,
        'cli',
    );

    for (const filename of fs.readdirSync(path.join(root, 'scripts/candidate-train'))) {
        const code = fs.readFileSync(path.join(root, 'scripts/candidate-train', filename), 'utf8');

        assert.doesNotMatch(
            code,
            /\/merges|\/start_ci_checks|StartAction|distribute-infra|npm.*publish|yandex-team|mssngr|TRAIN_(?:CI|REVIEW|MESSENGER)_TOKEN/,
        );
    }
});

test('candidate body is a public handoff and does not certify internal results', () => {
    const body = publisher.candidateBody(
        fixturePlan(),
        'https://github.com/diplodoc-platform/infra/actions/runs/1',
    );

    assert.match(body, /NOT successful document verification/);
    assert.match(body, /exact PR\/SHA and tooling SHA/);
    assert.doesNotMatch(body, /yandex-team|mssngr/);
});

test('installed host peer checks include the frozen provider and its context-specific children', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'candidate-host-peer-'));
    try {
        const original = 'node_modules/host/node_modules/react';
        const actual = 'node_modules/consumer/node_modules/react';
        const lock = {
            lockfileVersion: 3,
            packages: {
                '': {},
                [original]: {version: '18.3.1', dependencies: {helper: '^1.0.0'}},
                [`${original}/node_modules/helper`]: {version: '1.0.0'},
                'node_modules/helper': {version: '9.0.0'},
            },
        };
        for (const [key, manifest] of Object.entries({
            [actual]: {name: 'react', version: '18.3.1'},
            [`${actual}/node_modules/helper`]: {name: 'helper', version: '1.0.0'},
        })) {
            fs.mkdirSync(path.join(directory, key), {recursive: true});
            common.write(path.join(directory, key, 'package.json'), manifest);
        }
        assert.deepEqual(builder.verifyInstalledPeer(directory, lock, 'react', original, actual), [
            {path: 'node_modules/helper', version: '1.0.0'},
        ]);
        common.write(path.join(directory, actual, 'node_modules/helper/package.json'), {
            name: 'helper',
            version: '1.1.0',
        });
        assert.throws(
            () => builder.verifyInstalledPeer(directory, lock, 'react', original, actual),
            /Locked resolution mismatch/,
        );
        common.write(path.join(directory, actual, 'package.json'), {
            name: 'react',
            version: '18.3.2',
        });
        assert.throws(
            () => builder.verifyInstalledPeer(directory, lock, 'react', original, actual),
            /Frozen CLI peer installation mismatch/,
        );
    } finally {
        fs.rmSync(directory, {recursive: true, force: true});
    }
});

module.exports = {tests};
