'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');
const {safeTreeDelta, originalBase} = require('../../scripts/candidate-train/lock-evolution');
const {transitiveInput} = require('../../scripts/candidate-train/transitive');
const {verifyCohortInput} = require('../../scripts/candidate-train/build');
const {assess} = require('../../scripts/candidate-train/plan');
const {
    migration,
    verifyMigration,
    peerSeed,
    families,
    peerBranch,
    generateMigration,
} = require('../../scripts/candidate-train/peer-proposal');
const {publishReview} = require('../../scripts/candidate-train/peer-review');

const tests = [];
const test = (name, fn) => tests.push({name, fn});
const pkg = (name, version, dependencies = {}) => ({
    version,
    dependencies,
    integrity: 'sha512-' + Buffer.alloc(64, 1).toString('base64'),
    resolved:
        'https://registry.npmjs.org/' +
        name +
        '/-/' +
        name.split('/').at(-1) +
        '-' +
        version +
        '.tgz',
});
const sha = 'a'.repeat(40);
const source = {
    user: {login: 'dependabot[bot]'},
    number: 83,
    state: 'open',
    draft: false,
    head: {
        ref: 'dependabot/npm_and_yarn/vitest-5.0.2',
        sha,
        repo: {full_name: 'diplodoc-platform/ajv'},
    },
    base: {ref: 'master', repo: {name: 'ajv'}, sha: 'b'.repeat(40)},
};
const lockOnly = [{filename: 'package-lock.json', status: 'modified'}];
const lock = (packages) => ({lockfileVersion: 3, packages});
const root = {dependencies: {lib: '^2.0.0'}};
const old = lock({
    '': root,
    'node_modules/lib': pkg('lib', '2.1.0', {leaf: '^1.0.0'}),
    'node_modules/leaf': pkg('leaf', '1.0.1'),
});
const after = lock({'': root, 'node_modules/lib': pkg('lib', '2.1.1')});
test('only exclusive leaf additions and removals are eligible and major protection still applies', () => {
    assert.ok(safeTreeDelta(old, after));
    const introduced = structuredClone(old);
    introduced.packages['node_modules/lib'] = pkg('lib', '2.1.2', {leaf: '^1.0.0'});
    assert.ok(safeTreeDelta(after, introduced));
    for (const change of [
        {hasInstallScript: true},
        {os: ['darwin']},
        {dependencies: {stray: '1.0.0'}},
        {integrity: 'fake'},
        {optional: true},
    ]) {
        const unsafe = structuredClone(introduced);
        Object.assign(unsafe.packages['node_modules/leaf'], change);
        assert.equal(safeTreeDelta(after, unsafe), false);
    }
    const unrelated = structuredClone(introduced);
    unrelated.packages['node_modules/lib'].dependencies.stray = '1.0.0';
    assert.equal(safeTreeDelta(after, unrelated), false);
    const shared = structuredClone(old);
    shared.packages[''].dependencies.leaf = '^1';
    assert.equal(safeTreeDelta(shared, after), false);
    const major = structuredClone(after);
    major.packages['node_modules/lib'] = pkg('lib', '3.0.0');
    assert.throws(
        () => assess(source, lockOnly, root, root, old, major, [], {maxRisk: 'critical'}),
        /major/,
    );
});
test('cross-spawn locks every parallel major and verifies the secondary installed path', () => {
    const tree = (six, seven) =>
        lock({
            '': {dependencies: {a: '1', b: '1'}},
            'node_modules/a': pkg('a', '1.0.0', {'cross-spawn': '^6.0.0'}),
            'node_modules/b': pkg('b', '1.0.0', {'cross-spawn': '^7.0.0'}),
            'node_modules/a/node_modules/cross-spawn': pkg('cross-spawn', six),
            'node_modules/cross-spawn': pkg('cross-spawn', seven),
        });
    const before = tree('6.0.6', '7.0.6'),
        updated = tree('6.0.10', '7.1.2');
    const dependency = transitiveInput({}, {}, before, updated);
    assert.deepEqual(dependency, {name: 'cross-spawn', version: '7.1.2'});
    assert.throws(() => transitiveInput({}, {}, before, tree('7.1.2', '7.1.2')), /major/i);
    assert.throws(() => transitiveInput({}, {}, before, tree('6.0.1', '7.1.2')), /upgrade/);
    const os = require('node:os');
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'peer-input-')));
    const check = () =>
        verifyCohortInput(
            {cohort: {dependency, companions: ['pkg']}, selected: [{}]},
            {repo: 'pkg'},
            updated,
            dir,
        );
    try {
        for (const [key, value] of Object.entries(updated.packages)) {
            fs.mkdirSync(path.join(dir, key), {recursive: true});
            fs.writeFileSync(
                path.join(dir, key, 'package.json'),
                JSON.stringify({...value, name: key.split('/').at(-1)}),
            );
        }
        check();
        fs.writeFileSync(
            path.join(dir, 'node_modules/a/node_modules/cross-spawn/package.json'),
            JSON.stringify({name: 'cross-spawn', version: '6.0.6'}),
        );
        assert.throws(check, /transitive input changed/);
    } finally {
        fs.rmSync(dir, {recursive: true, force: true});
    }
});
test('manifest drift requires the exact parent and a lock-only merge-base diff', async () => {
    const parent = 'c'.repeat(40);
    const read = async (_, id) =>
        JSON.stringify({version: id === source.base.sha ? '1.1.0' : '1.0.0'});
    const diff = {merge_base_commit: {sha: parent}, ahead_by: 1, files: lockOnly};
    const request = async (route) =>
        route.includes('/compare/') ? diff : {sha, parents: [{sha: parent}], author: source.user};
    assert.equal(await originalBase(source, 'ajv', read, request), parent);
    diff.files = [...lockOnly, {filename: 'package.json', status: 'modified'}];
    await assert.rejects(originalBase(source, 'ajv', read, request));
    diff.files = lockOnly;
    diff.merge_base_commit.sha = sha;
    await assert.rejects(originalBase(source, 'ajv', read, request));
});
const family = families[0];
const manifest = {devDependencies: {vitest: '^2.0.0', '@vitest/coverage-v8': '^2.0.0'}};
const base = lock({
    '': manifest,
    'node_modules/vitest': pkg('vitest', '2.1.9'),
    'node_modules/@vitest/coverage-v8': pkg('@vitest/coverage-v8', '2.1.9'),
});
const proposed = {devDependencies: {...manifest.devDependencies, vitest: '^5.0.2'}};
const head = lock({...base.packages, '': proposed, 'node_modules/vitest': pkg('vitest', '5.0.2')});
const files = [...lockOnly, {filename: 'package.json', status: 'modified'}];
const seed = peerSeed(source, files, manifest, proposed, base, head);
test('review suggestions use a native source, ignore holds, and never admit a major into Morning', () => {
    assert.equal(seed.name, 'vitest');
    for (const pr of [
        {...source, draft: true},
        {...source, user: {login: 'other'}},
        {...source, labels: [{name: 'dependency-train:hold'}]},
    ])
        assert.equal(peerSeed(pr, files, manifest, proposed, base, head), undefined);
    assert.equal(
        peerSeed(source, files, manifest, {...proposed, scripts: {test: 'skip'}}, base, head),
        undefined,
    );
    assert.throws(
        () => assess(source, files, manifest, proposed, base, head, [], {maxRisk: 'critical'}),
        /major/,
    );
    assert.throws(() => migration(manifest, base, [seed, seed], family), /Ambiguous/);
    assert.throws(
        () =>
            migration(
                manifest,
                base,
                [seed, {...seed, name: '@vitest/coverage-v8', version: '5.0.3'}],
                family,
            ),
        /Mismatched/,
    );
});
test('peer dry-run pins exact versions before restoring ranges and rejects unrelated lock changes', () => {
    const proposal = migration(manifest, base, [seed], family);
    const targets = proposal.targets;
    assert.equal(targets[1].version, '5.0.2');
    assert.notEqual(peerBranch(targets), peerBranch([targets[0]]));
    const next = lock({
        ...head.packages,
        '': proposal.manifest,
        'node_modules/@vitest/coverage-v8': {
            ...pkg('@vitest/coverage-v8', '5.0.2'),
            peerDependencies: {vitest: '5.0.2'},
        },
    });
    const verify = (l) => verifyMigration(base, l, proposal.manifest, targets, [seed]);
    verify(next);
    for (const patch of [
        {peerDependencies: {vitest: '2.1.9'}},
        {version: '5.0.3'},
        {resolved: 'file:local'},
    ]) {
        const bad = structuredClone(next);
        Object.assign(bad.packages['node_modules/@vitest/coverage-v8'], patch);
        assert.throws(() => verify(bad));
    }
    const changed = structuredClone(next);
    changed.packages['node_modules/other'] = pkg('other', '1.0.0');
    assert.throws(() => verify(changed), /Unrelated/);
    assert.throws(
        () =>
            verifyMigration(base, next, proposal.manifest, targets, [{...seed, integrity: 'fake'}]),
        /archive/i,
    );
    const calls = [];
    generateMigration(proposal.manifest, base, targets, [seed], (cmd, args, opts) => {
        assert.equal(cmd, 'npm');
        assert.deepEqual(Object.keys(opts.env), ['PATH']);
        assert.ok(args.includes('--ignore-scripts'));
        const pkg = JSON.parse(fs.readFileSync(path.join(opts.cwd, 'package.json')));
        calls.push(args[0]);
        if (args[0] === 'install') {
            assert.equal(pkg.devDependencies.vitest, '5.0.2');
            fs.writeFileSync(path.join(opts.cwd, 'package-lock.json'), JSON.stringify(next));
        } else {
            assert.ok(args.includes('--dry-run'));
            assert.equal(pkg.devDependencies.vitest, '^5.0.2');
        }
    });
    assert.deepEqual(calls, ['install', 'ci']);
});
test('draft publication is bound to the exact master, trusted reviewer and selected repository', async () => {
    const env = {
        GITHUB_REF: 'refs/heads/master',
        GITHUB_REPOSITORY: 'diplodoc-platform/infra',
        PEER_REPO: 'ajv',
    };
    const item = {repo: 'ajv', baseSha: sha};
    const read = async (route) => {
        assert.ok(route.endsWith('branches/master'));
        return {commit: {sha: 'c'.repeat(40)}};
    };
    await assert.rejects(publishReview(item, env, read));
    await assert.rejects(publishReview(item, {...env, GITHUB_REF: 'refs/heads/dev'}, assert.fail));
    await assert.rejects(publishReview(item, {...env, PEER_REPO: 'other'}, assert.fail));
});
test('distributed and local Dependabot groups isolate major Vitest adapters', () => {
    for (const dir of ['', 'scaffolding']) {
        const config = yaml.load(
            fs.readFileSync(
                path.resolve(__dirname, '../..', dir, '.github/dependabot.yml'),
                'utf8',
            ),
        );
        const groups = config.updates[0].groups;
        assert.deepEqual(groups['vitest-major'].patterns, family);
        assert.deepEqual(groups['vitest-major']['update-types'], ['major']);
        assert.deepEqual(groups['vitest-coverage']['update-types'], ['minor', 'patch']);
        assert.deepEqual(groups['mermaid-layout'].patterns, families[1]);
    }
});
test('matching primary versions cannot hide divergent secondary lines', () => {
    const {agreeOnLines} = require('../../scripts/candidate-train/lock-evolution');
    assert.ok(agreeOnLines(['6.0.10', '7.1.2', '6.0.10']));
    assert.ok(!agreeOnLines(['7.1.2', '6.0.10', '7.1.2', '6.0.9']));
});
test('a linked proposal only creates a draft at verified sources and cannot write after a head change', async () => {
    const env = {
        GITHUB_REF: 'refs/heads/master',
        GITHUB_REPOSITORY: 'diplodoc-platform/infra',
        PEER_REPO: 'ajv',
        GH_TOKEN: 'read',
        TRAIN_GROUP_APP_TOKEN: 'app',
        TRAIN_GROUP_APP_SLUG: 'diplodoc-app',
    };
    const {manifest: updated, targets} = migration(manifest, base, [seed], family);
    const next = lock({
        ...head.packages,
        '': updated,
        'node_modules/@vitest/coverage-v8': {
            ...pkg('@vitest/coverage-v8', '5.0.2'),
            peerDependencies: {vitest: '5.0.2'},
        },
    });
    const item = {
        repo: 'ajv',
        baseSha: sha,
        targets,
        manifest: updated,
        lock: next,
        sources: [seed],
    };
    const files = {'package.json': manifest, 'package-lock.json': base};
    const live = structuredClone(source);
    live.labels = [];
    const writes = [];
    const workflow = (filename) => {
        const name = '.github/workflows/' + filename;
        const template = fs.readFileSync(path.resolve(__dirname, '../../scaffolding', name));
        const digest = require('node:crypto')
            .createHash('sha1')
            .update('blob ' + template.length + '\0')
            .update(template)
            .digest('hex');
        return {path: name, mode: '100644', type: 'blob', sha: digest};
    };
    const lockWorkflow = workflow('package-lock.yml');
    const deepWorkflow = workflow('dependency-risk-assessment.yml');
    const request = async (route, {token, method, body}) => {
        if (method === 'POST') {
            writes.push(route);
            if (route.endsWith('/pulls')) {
                assert.equal(token, 'app');
                assert.equal(body.draft, true);
                assert.equal(body.head, peerBranch(targets));
                return {
                    ...live,
                    draft: body.draft,
                    user: {login: 'diplodoc-app[bot]', id: 238451397},
                    number: 123,
                    head: {...live.head, ref: body.head},
                    base: {
                        ...live.base,
                        repo: {name: 'ajv', full_name: 'diplodoc-platform/ajv'},
                        sha,
                    },
                };
            }
            assert.equal(token, 'app');
            return {sha};
        }
        assert.equal(token, 'read');
        if (route.endsWith('/branches/master')) return {commit: {sha}};
        if (route.endsWith('?recursive=1'))
            return {
                truncated: false,
                tree: [
                    {
                        type: 'tree',
                        path: '.github/workflows',
                        sha: require('../../scripts/reviewed-workflow-trees.json').ajv[0],
                    },
                    lockWorkflow,
                    deepWorkflow,
                ],
            };
        if (route.includes('/git/trees/'))
            return {
                truncated: false,
                tree: Object.keys(files).map((path) => ({path, type: 'blob', sha: path})),
            };
        if (route.includes('/git/blobs/'))
            return {
                encoding: 'base64',
                size: 1024,
                content: Buffer.from(JSON.stringify(files[route.split('/').at(-1)])).toString(
                    'base64',
                ),
            };
        if (route.includes('/pulls?state=open')) return [live];
        if (route.includes('/pulls?state=all')) return [];
        if (route.includes('/git/commits/')) return {tree: {sha}};
        assert.fail(route);
    };
    live.head.sha = 'f'.repeat(40);
    await assert.rejects(publishReview(item, env, request));
    assert.equal(writes.length, 0);
    live.head.sha = sha;
    const metadata =
        (mismatch = false) =>
        async (url) => {
            const target = targets.find(({name, version}) =>
                url.endsWith('/' + encodeURIComponent(name) + '/' + version),
            );
            const entry = next.packages['node_modules/' + target.name];
            return {
                ok: true,
                json: async () => ({
                    ...target,
                    peerDependencies: entry.peerDependencies,
                    dist: {
                        tarball: entry.resolved,
                        integrity: mismatch ? 'changed' : entry.integrity,
                    },
                }),
            };
        };
    for (const entry of [lockWorkflow, deepWorkflow]) {
        const original = entry.sha;
        entry.sha = '0'.repeat(40);
        await assert.rejects(
            publishReview(item, env, request, metadata()),
            /distribute the reviewed/,
        );
        entry.sha = original;
    }
    await assert.rejects(
        publishReview(item, {...env, TRAIN_GROUP_APP_SLUG: 'other'}, request, metadata()),
    );
    await assert.rejects(publishReview(item, env, request, metadata(true)), /changed/);
    assert.equal(writes.length, 0);
    assert.equal((await publishReview(item, env, request, metadata())).number, 123);
    assert.equal(writes.length, 4);
});
test('standalone lockfiles are isolated and cannot hide mixed root changes', () => {
    const {separateProject} = require('../../scripts/candidate-train/lock-evolution');
    for (const folder of ['e2e', 'playground']) {
        const nested = files.map((f) => ({...f, filename: folder + '/' + f.filename}));
        assert.equal(separateProject('transform', nested).directory, folder);
        assert.equal(separateProject('other', nested), undefined);
        assert.equal(separateProject('transform', [...nested, ...lockOnly]), undefined);
        assert.equal(separateProject('transform', [{...nested[0], status: 'renamed'}]), undefined);
    }
});
module.exports = {tests};
