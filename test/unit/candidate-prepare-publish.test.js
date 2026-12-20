const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const {execFileSync} = require('node:child_process');
const yaml = require('js-yaml');
const {apiFixture} = require('../helpers/candidate-api');
const {
    assertPreparedCI,
    assertAppPreparationCI,
    assertPreparedDeepCI,
    hasAppReconciliationCI,
} = require('../../scripts/candidate-train/prepare-ci');
const {
    preparedBranch,
    assertPreparedCommit,
    preparation,
    verifyRegistryChanges,
} = require('../../scripts/candidate-train/prepare-policy');
const {generateLock, validateProposal} = require('../../scripts/candidate-train/prepare-lock');
const {publishPreparation} = require('../../scripts/candidate-train/prepare-publish');

const tests = [];
const test = (name, fn) => tests.push({name, fn});
const root = path.join(__dirname, '../..');
const dependency = {name: '@types/example', version: '1.1.0'};
const branch = preparedBranch(dependency);
const sha = (character) => character.repeat(40);

function workflowEntry(name) {
    const file = '.github/workflows/' + name;
    const blob = execFileSync('git', ['hash-object', path.join(root, 'scaffolding', file)], {
        cwd: root,
        encoding: 'utf8',
    }).trim();
    return {path: file, type: 'blob', mode: '100644', sha: blob};
}
const lockEntry = workflowEntry('package-lock.yml');

function fixture() {
    const api = apiFixture();
    const missing = api.graph
        .filter(({repo}) => ['alpha', 'beta'].includes(repo))
        .map(({repo, sha: baseSha}) => ({repo, baseSha}));
    const locks = missing.map((item) => {
        const {manifest} = api.graph.find(({repo}) => repo === item.repo);
        manifest.devDependencies[dependency.name] = '^1.0.0';
        const key = `node_modules/${dependency.name}`;
        const oldLock = {lockfileVersion: 3, packages: {'': manifest, [key]: {version: '1.0.0'}}};
        api.addFiles(item.repo, item.baseSha, {
            'package.json': manifest,
            'package-lock.json': oldLock,
        });
        const lock = structuredClone(oldLock);
        lock.packages[key] = {
            version: dependency.version,
            resolved: 'https://registry.npmjs.org/@types/example/-/example-1.1.0.tgz',
            integrity: `sha512-${Buffer.alloc(64).toString('base64')}`,
            dev: true,
        };
        return {...item, lock};
    });
    const plan = {
        toolSha: sha('a'),
        metapackageSha: sha('b'),
        group: {dependency, sources: [], missing},
    };
    const env = {
        GITHUB_REPOSITORY: 'diplodoc-platform/infra',
        GITHUB_REF: 'refs/heads/master',
        GITHUB_SHA: plan.toolSha,
        DEPENDENCY_TRAIN_PREPARE_MISSING: 'true',
        DEPENDENCY_TRAIN_MISSING_REPOS: 'alpha,beta',
        GH_TOKEN: 'reader',
        TRAIN_REFRESH_TOKEN: 'bot',
        TRAIN_GROUP_APP_TOKEN: 'app',
        TRAIN_GROUP_APP_SLUG: 'diplodoc-app',
    };
    const writes = [];
    const reports = [];
    const reviewedCI = new Map(missing.map(({repo}) => [repo, [lockEntry]]));
    const request = async (route, {method = 'GET', token, body}) => {
        const [, , owner, repo, ...parts] = route.split('/');
        const item = missing.find((item) => item.repo === repo);

        if (method === 'POST') {
            writes.push({route, token, body});
            if (parts[0] === 'git') {
                assert.equal(owner, 'diplodoc-platform');
                assert.equal(token, 'app');
                return {sha: sha(parts[1] === 'trees' ? 'c' : 'd')};
            }
            assert.equal(parts[0], 'pulls');
            assert.equal(owner, 'diplodoc-platform');
            assert.equal(token, 'app');
            return {
                number: 10,
                state: 'open',
                draft: false,
                user: {login: 'diplodoc-app[bot]', id: 238451397},
                head: {
                    sha: sha('d'),
                    ref: branch,
                    repo: {full_name: `diplodoc-platform/${repo}`},
                },
                base: {
                    ref: 'master',
                    sha: item.baseSha,
                    repo: {name: repo, full_name: 'diplodoc-platform/' + repo},
                },
            };
        }

        if (route === '/user') {
            assert.equal(token, 'bot');
            return {login: 'diplodoc-bot', id: 17};
        }
        assert.equal(token, 'reader');
        if (parts.join('/') === `git/commits/${item.baseSha}`) return {tree: {sha: sha('e')}};
        return api.request(route);
    };

    async function run(refresh) {
        const cwd = process.cwd();
        process.chdir(root);
        try {
            return await publishPreparation(plan, locks, env, request, {
                canonicalPlan: () => plan,
                ...(refresh ? {refresh} : {}),
                checkCI: (repo) => {
                    assert.ok(reviewedCI.has(repo), 'CI has not been reviewed');
                    return reviewedCI.get(repo);
                },
                report: (message) => reports.push(message),
            });
        } finally {
            process.chdir(cwd);
        }
    }
    return {run, plan, env, locks, reviewedCI, writes, reports};
}

test('validates every missing lock and its reviewed workflows before the first write', async () => {
    const extraDelta = fixture();
    extraDelta.locks[1].lock.packages['node_modules/unrelated'] = {version: '2.0.0'};
    await assert.rejects(extraDelta.run(), /Unrelated lockfile entries changed/);
    assert.deepEqual(extraDelta.writes, []);

    const invalidCI = fixture();
    invalidCI.reviewedCI.delete('beta');
    await assert.rejects(invalidCI.run(), /CI has not been reviewed/);
    assert.deepEqual(invalidCI.writes, []);

    const nonMaster = fixture();
    nonMaster.env.GITHUB_REF = 'refs/heads/topic';
    await assert.rejects(nonMaster.run());
    assert.deepEqual(nonMaster.writes, []);
});

test('both prepared PR publishers scope App writes to the selected repositories', () => {
    for (const [name, job, repos] of [
        ['dependency-refresh', 'publish-group', '${{ needs.refresh.outputs.missing }}'],
        [
            'dependency-candidate-train',
            'publish-baseline-alignment',
            "${{ needs.select.outputs['baseline-repositories'] }}",
        ],
    ]) {
        const workflow = yaml.load(
            fs.readFileSync(path.join(root, '.github/workflows', name + '.yml'), 'utf8'),
        );
        const {steps} = workflow.jobs[job];
        const app = steps.find((step) => step.id === 'app');
        assert.equal(app.with.repositories, repos);
        assert.equal(app.with['permission-contents'], 'write');
        assert.equal(app.with['permission-pull-requests'], 'write');
        const {env} = steps.find((step) => step.env?.TRAIN_GROUP_APP_TOKEN);
        assert.equal(env.TRAIN_GROUP_APP_SLUG, '${{ steps.app.outputs.app-slug }}');
        assert.equal(env.TRAIN_GROUP_APP_TOKEN, '${{ steps.app.outputs.token }}');
        if (job === 'publish-baseline-alignment') assert.equal(env.TRAIN_REFRESH_TOKEN, undefined);
    }
});

test('App rebases and transitive recovery require the exact App commit author', () => {
    const repo = {name: 'alpha', full_name: 'diplodoc-platform/alpha'};
    const user = {login: 'diplodoc-app[bot]', id: 238451397};
    const pr = {user, head: {ref: branch, repo}, base: {ref: 'master', repo}};
    assert.doesNotThrow(() => assertPreparedCommit(pr, {author: user}));
    assert.throws(() => assertPreparedCommit(pr, {author: {...user, id: 17}}), /App commit author/);
    assert.throws(
        () => assertPreparedCommit(pr, {author: {login: 'diplodoc-bot'}}),
        /another author/,
    );
});

test('the last missing repository must support App PRs before any write', async () => {
    const old = fixture();
    old.reviewedCI.set('beta', [{...lockEntry, sha: '55d2eed9b37f3da06e8ab795d648de4869e2d026'}]);
    await assert.rejects(old.run(), /beta: distribute the reviewed App lockfile/);
    assert.deepEqual(old.writes, []);
    const wrong = fixture();
    wrong.env.TRAIN_GROUP_APP_SLUG = 'other';
    await assert.rejects(wrong.run(), /diplodoc-app/);
    assert.deepEqual(wrong.writes, []);
    const deep = {risk: 'high', profile: 'document-transform'};
    assert.throws(() => assertAppPreparationCI('beta', [lockEntry], deep), /reviewed deep/);
    assert.doesNotThrow(() =>
        assertAppPreparationCI(
            'beta',
            [lockEntry, workflowEntry('dependency-risk-assessment.yml')],
            deep,
        ),
    );
});

test('publishes a group made entirely of new PRs without attempting a rebase', async () => {
    const f = fixture();
    const sources = await f.run();
    assert.deepEqual(
        sources,
        f.plan.group.missing.map(({repo, baseSha}) => ({
            repo,
            number: 10,
            sha: sha('d'),
            baseSha,
            risk: 'low',
            profile: 'standard',
        })),
    );
    assert.equal(f.writes.length, 8);
    for (const [i, {repo}] of f.plan.group.missing.entries()) {
        const [tree, commit, ref, pr] = f.writes.slice(i * 4, i * 4 + 4);
        assert.deepEqual(
            tree.body.tree.map(({path}) => path),
            ['package-lock.json'],
        );
        assert.equal(commit.body.author, undefined);
        assert.deepEqual(commit.body.parents, [f.plan.group.missing[i].baseSha]);
        assert.equal(ref.body.ref, `refs/heads/${branch}`);
        assert.equal(pr.route, `/repos/diplodoc-platform/${repo}/pulls`);
        assert.equal(pr.body.head, branch);
    }
    assert.equal(f.reports.length, 2);
});

test('refreshes existing sources before publishing and returns every group member', async () => {
    const f = fixture();
    const existing = {repo: 'gamma', number: 8, sha: sha('f'), baseSha: sha('a')};
    f.plan.group.sources.push(existing);
    const sources = await f.run(async (plan) => {
        assert.deepEqual(plan.group.sources, [existing]);
        assert.deepEqual(f.writes, []);
        return [existing];
    });
    assert.deepEqual(
        sources.map(({repo}) => repo),
        ['gamma', 'alpha', 'beta'],
    );
    assert.deepEqual(sources[0], existing);
});

test('repository workflow changes fail before prepared CI can run', async () => {
    const request = async (route) => {
        assert.equal(
            route,
            `/repos/diplodoc-platform/components/git/trees/${sha('d')}?recursive=1`,
        );
        return {
            truncated: false,
            tree: [{path: '.github/workflows', type: 'tree', sha: sha('e')}],
        };
    };
    await assert.rejects(
        assertPreparedCI('components', sha('d'), request),
        /differs from the reviewed/,
    );
    await assert.rejects(assertPreparedCI('alpha', sha('d'), request), /has not been reviewed/);
});

test('a deep group needs the exact distributed caller on the reviewed base', () => {
    const entry = workflowEntry('dependency-risk-assessment.yml');
    assert.doesNotThrow(() => assertPreparedDeepCI('tabs-extension', [entry]));
    assert.throws(
        () => assertPreparedDeepCI('tabs-extension', []),
        /reviewed deep verification caller/,
    );
    assert.throws(
        () => assertPreparedDeepCI('tabs-extension', [{...entry, sha: sha('f')}]),
        /reviewed deep verification caller/,
    );
});

test('prepares the manifest and lock together for a same-series exact pin upgrade', () => {
    const dependency = {name: 'slugify', version: '1.6.9'};
    const manifest = {dependencies: {slugify: '1.6.6'}};
    const old = {
        lockfileVersion: 3,
        packages: {'': manifest, 'node_modules/slugify': {version: '1.6.6'}},
    };
    const desired = preparation(manifest, old, dependency, true).manifest;
    const expected = {
        lockfileVersion: 3,
        packages: {
            '': desired,
            'node_modules/slugify': {
                version: '1.6.9',
                resolved: 'https://registry.npmjs.org/slugify/-/slugify-1.6.9.tgz',
                integrity: `sha512-${Buffer.alloc(64).toString('base64')}`,
            },
        },
    };
    let runs = 0;
    const lock = generateLock(
        JSON.stringify(desired),
        JSON.stringify(old),
        dependency,
        (_bin, args, {cwd}) => {
            runs++;
            const pkg = path.join(cwd, 'package.json');
            assert.deepEqual(JSON.parse(fs.readFileSync(pkg)), desired);
            assert.ok(args.includes('--ignore-scripts'));
            if (runs === 1) {
                assert.equal(args.at(-1), 'slugify@1.6.9');
                fs.writeFileSync(pkg, JSON.stringify({dependencies: {slugify: '1.6.9'}}));
            }
            fs.writeFileSync(path.join(cwd, 'package-lock.json'), JSON.stringify(expected));
        },
    );
    assert.equal(runs, 2);
    const group = {dependency, pinSeed: {repo: 'tabs-extension', number: 168}};
    const location = {repo: 'transform', baseSha: sha('a')};
    assert.equal(
        validateProposal(location, group, manifest, old, lock, [], 'high', desired)
            .verificationProfile,
        'document-transform',
    );
    assert.throws(
        () =>
            validateProposal(
                location,
                group,
                manifest,
                old,
                lock,
                [{dependency: 'slugify'}],
                'high',
                desired,
            ),
        /registered dependency pin/,
    );
    const unrelated = {...desired, scripts: {test: 'other command'}};
    assert.throws(
        () => validateProposal(location, group, manifest, old, lock, [], 'high', unrelated),
        /Unexpected prepared manifest/,
    );
});

test('App authorship requires both a reviewed workflow tree and the distributed lockfile check', async () => {
    const repo = 'components';
    const base = sha('a');
    const reviewed = '65c9be8dc55df8786d77c257d9d3a2e93d75a362';
    const blobEntry = lockEntry;
    const check = (entries, treeSha = reviewed) =>
        hasAppReconciliationCI(repo, base, async (route) => {
            assert.equal(route, `/repos/diplodoc-platform/${repo}/git/trees/${base}?recursive=1`);
            return {
                truncated: false,
                tree: [{path: '.github/workflows', type: 'tree', sha: treeSha}, ...entries],
            };
        });

    assert.equal(await check([blobEntry]), true);
    assert.equal(
        await check([{...blobEntry, sha: '55d2eed9b37f3da06e8ab795d648de4869e2d026'}]),
        true,
    );
    assert.equal(await check([{...blobEntry, sha: sha('b')}]), false);
    assert.equal(await check([{...blobEntry, mode: '120000'}]), false);
    assert.equal(await check([]), false);
    await assert.rejects(check([blobEntry], sha('c')), /differs from the reviewed/);
});

test('Algolia requires the reviewed workflow tree for prepared source PRs', async () => {
    const repo = 'algolia-extension';
    const base = sha('a');
    const check = (tree) =>
        assertPreparedCI(repo, base, async (route) => {
            assert.equal(route, `/repos/diplodoc-platform/${repo}/git/trees/${base}?recursive=1`);
            return {
                truncated: false,
                tree: [{path: '.github/workflows', type: 'tree', sha: tree}],
            };
        });

    await check('ace8f091ee94ac000b0186107ee7e6ac7451af1a');
    await check('eb83b2f64a32baa8dea0dadf665fd93342d7b41e');
    await assert.rejects(
        check('79cfc4a375d42866d6292329ddd4336268e19ca1'),
        /workflow tree differs/,
    );
    await assert.rejects(
        check('38eb0f75b7eaa8e903a15fad1210a630b40f68d0'),
        /workflow tree differs from the reviewed candidate CI/,
    );
});

test('prepared PRs in Liquid and OpenAPI require their exact reviewed workflow tree', async () => {
    const reviewed = '68d6a687d5efbd0c0f2f940b7ae603297df345df';
    const base = sha('a');
    for (const repo of ['liquid', 'openapi-extension']) {
        const check = (tree) =>
            assertPreparedCI(repo, base, async (route) => {
                assert.equal(
                    route,
                    `/repos/diplodoc-platform/${repo}/git/trees/${base}?recursive=1`,
                );
                return {
                    truncated: false,
                    tree: [{path: '.github/workflows', type: 'tree', sha: tree}],
                };
            });
        await check(reviewed);
        await assert.rejects(
            check(sha('b')),
            /workflow tree differs from the reviewed candidate CI/,
        );
    }
});

test('Client and Mermaid preparation requires the reviewed shared tree on the exact base', async () => {
    const shaOfTree = 'fdceeb352d5ec48e8a3c37b6b5f14224aa5b69f9';
    for (const repo of ['client', 'mermaid-extension']) {
        const check = (tree, truncated = false) =>
            assertPreparedCI(repo, sha('a'), async (route) => {
                assert.equal(
                    route,
                    '/repos/diplodoc-platform/' + repo + '/git/trees/' + sha('a') + '?recursive=1',
                );
                return {truncated, tree: [{path: '.github/workflows', type: 'tree', sha: tree}]};
            });
        await check(shaOfTree);
        await assert.rejects(check(sha('b')), /workflow tree differs/);
        await assert.rejects(check(shaOfTree, true), /cannot verify/);
    }
});

test('accepts the current and distribution trees for Components and Transform', async () => {
    const trees = {
        components: [
            '497eb367ebeaa37bc1c4f970b1e6eca06cfde150',
            'fa23f5cd1525692f054eb917d9dd6775d3b15d71',
        ],
        transform: [
            'c722ab7b6f3c908cac6913a41a0f9cc98c7f66cb',
            '6fd6e36179e20c252ef7e60db388a7c234307ef7',
        ],
    };

    for (const [repo, approvedTrees] of Object.entries(trees)) {
        for (const tree of approvedTrees) {
            await assertPreparedCI(repo, sha('d'), async () => ({
                truncated: false,
                tree: [{path: '.github/workflows', type: 'tree', sha: tree}],
            }));
        }
    }
});

test('prepared postcss upgrade may move only the necessary shared source-map-js provider', async () => {
    const target = {name: 'postcss', version: '8.5.34'};
    const manifest = {devDependencies: {postcss: '^8.4.27'}};
    const provider = (name, version) => ({
        version,
        resolved: `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz`,
        integrity: `sha512-${Buffer.alloc(64).toString('base64')}`,
    });
    const child = 'node_modules/source-map-js';
    const parent = 'node_modules/postcss';
    const sibling = 'node_modules/css-tree';
    const oldLock = {
        lockfileVersion: 3,
        packages: {
            '': manifest,
            [parent]: {...provider('postcss', '8.5.30'), dependencies: {'source-map-js': '^1.2.2'}},
            [child]: provider('source-map-js', '1.2.2'),
            [sibling]: {version: '1.0.0', dependencies: {'source-map-js': '^1.0.1'}},
        },
    };
    const next = structuredClone(oldLock);
    next.packages[parent] = {
        ...provider('postcss', target.version),
        dependencies: {'source-map-js': '^1.2.4'},
    };
    next.packages[child] = provider('source-map-js', '1.2.4');
    const check = () =>
        validateProposal(
            {repo: 'transform', baseSha: sha('c')},
            {dependency: target},
            manifest,
            oldLock,
            next,
            [],
            'high',
        );
    assert.ok(check().maxRisk);
    const registry = structuredClone(next);
    const read = async (url) => {
        const name = new URL(url).pathname.split('/')[1];
        const entry = registry.packages['node_modules/' + name];
        return {
            ok: true,
            json: async () => ({
                name,
                version: entry.version,
                dependencies: entry.dependencies,
                dist: {integrity: entry.integrity, tarball: entry.resolved},
            }),
        };
    };
    assert.deepEqual(await verifyRegistryChanges(oldLock, next, target, read), ['source-map-js']);
    registry.packages[parent].dependencies['source-map-js'] = '^1.2.2';
    await assert.rejects(
        verifyRegistryChanges(oldLock, next, target, read),
        /unverified registry ranges/,
    );
    next.packages[parent].dependencies['source-map-js'] = '^1.2.2';
    assert.throws(check, /Unrelated lockfile/);
    next.packages[parent].dependencies['source-map-js'] = '^1.2.4';
    next.packages[sibling].dependencies['source-map-js'] = '1.2.2';
    oldLock.packages[sibling].dependencies['source-map-js'] = '1.2.2';
    assert.throws(check, /parent range/);
    next.packages[child].resolved = 'https://invalid.invalid/tarball';
    assert.throws(check, /package identity/);
    next.packages[child] = oldLock.packages[child];
    assert.throws(check, /unresolved dependency/);
});

module.exports = {tests};
