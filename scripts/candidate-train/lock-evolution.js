'use strict';

const assert = require('node:assert/strict');
const {isDeepStrictEqual: same} = require('node:util');
const {OWNER, SHA, SECTIONS} = require('./common');
const {registryIdentity, packageName, declaredEdges} = require('./reconcile-lock');
const {reachable} = require('./transitive');
const {satisfiesStable} = require('./peer-range');

// A stale GitHub base ref can have moved since Dependabot wrote the commit.
// Verify the original parent independently. The final tree and the refreshed
// manifest are checked against current master by Refresh and selection.
async function originalBase(pr, repo, read, request) {
    const manifest = (sha) => read(repo, sha, 'package.json').then(JSON.parse);
    const head = await manifest(pr.head.sha);
    const metadata = (pkg) =>
        Object.fromEntries(Object.entries(pkg).filter(([field]) => !SECTIONS.includes(field)));
    if (same(metadata(head), metadata(await manifest(pr.base.sha)))) return pr.base.sha;
    const prefix = '/repos/' + OWNER + '/' + repo;
    const commit = await request(prefix + '/commits/' + pr.head.sha);
    assert.equal(commit.sha, pr.head.sha);
    assert.equal(commit.author?.login, 'dependabot[bot]');
    assert.equal(commit.parents.length, 1);
    const parent = commit.parents[0].sha;
    assert.match(parent, SHA);
    assert.deepEqual(await manifest(parent), head, 'Non-dependency manifest changes');
    const diff = await request(prefix + '/compare/' + pr.base.sha + '...' + pr.head.sha);
    assert.equal(diff.merge_base_commit.sha, parent);
    assert.equal(diff.ahead_by, 1);
    assert.deepEqual(
        diff.files.map((x) => [x.filename, x.status]),
        [['package-lock.json', 'modified']],
    );
    return parent;
}

function transitiveVersions(before, after, name) {
    return new Set(
        Object.entries(after.packages)
            .filter(
                ([key, v]) =>
                    key && packageName(key) === name && before.packages[key]?.version !== v.version,
            )
            .map(([, v]) => v.version),
    );
}

// Only a bounded leaf delta owned exclusively by one upgraded direct dependency.
// A path move, unrelated churn, missing required child or peer change fails closed.
function safeTreeDelta(before, after) {
    const a = before.packages,
        b = after.packages;
    const paths = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(
        (k) => !same(a[k], b[k]),
    );
    const moved = paths.filter((k) => !a[k] || !b[k]);
    if (!moved.length || moved.length > 5 || paths.length !== moved.length + 1) return false;
    const root = paths.find((k) => a[k] && b[k]);
    if (!root || root !== 'node_modules/' + packageName(root)) return false;
    const name = packageName(root);
    if (!['dependencies', 'devDependencies'].some((s) => Object.hasOwn(a[''][s] || {}, name)))
        return false;
    if (
        !registryIdentity(name, b[root]) ||
        !satisfiesStable(b[root].version, '>' + a[root].version)
    )
        return false;
    for (const field of ['peerDependencies', 'peerDependenciesMeta', 'optionalDependencies'])
        if (!same(a[root][field], b[root][field])) return false;
    const range = a[''].dependencies?.[name] || a[''].devDependencies?.[name];
    if (!satisfiesStable(b[root].version, range)) return false;
    const leaves = new Set(moved.map(packageName));
    const stableEdges = (entry) =>
        Object.fromEntries(
            Object.entries(entry.dependencies || {}).filter(([child]) => !leaves.has(child)),
        );
    if (!same(stableEdges(a[root]), stableEdges(b[root]))) return false;
    for (const key of moved) {
        const owner = a[key] ? before : after;
        const other = a[key] ? after : before;
        const entry = owner.packages[key];
        const child = packageName(key);
        if (
            !registryIdentity(child, entry) ||
            entry.hasInstallScript ||
            entry.os ||
            entry.cpu ||
            entry.optional
        )
            return false;
        if (
            ['dependencies', 'peerDependencies', 'optionalDependencies'].some(
                (s) => Object.keys(entry[s] || {}).length,
            )
        )
            return false;
        if (Object.hasOwn(other.packages[root].dependencies || {}, child)) return false;
        if (Object.keys(other.packages).some((k) => packageName(k) === child)) return false;
        const parents = declaredEdges(owner, () => [
            'dependencies',
            'devDependencies',
            'optionalDependencies',
            'peerDependencies',
        ]).get(key);
        if (
            parents?.length !== 1 ||
            parents[0].parent !== root ||
            !satisfiesStable(entry.version, parents[0].range)
        )
            return false;
        if (!reachable(owner).has(key)) return false;
    }
    return true;
}
// A shared key for the highest release line must not hide another disagreement.
function agreeOnLines(versions) {
    const lines = new Map();
    for (const version of versions) {
        const major = version.split('.')[0];
        if (lines.has(major) && lines.get(major) !== version) return false;
        lines.set(major, version);
    }
    return true;
}
// These two standalone projects have their own PR workflows and lockfiles.
// Never turn their results into evidence for the published root package.
function separateProject(repo, files) {
    if (repo !== 'transform' || !files.length) return;
    for (const [directory, job] of [
        ['e2e', 'Verify Files'],
        ['playground', 'playground'],
    ]) {
        if (
            files.every(
                ({filename, status}) =>
                    status === 'modified' &&
                    [directory + '/package.json', directory + '/package-lock.json'].includes(
                        filename,
                    ),
            )
        )
            return {directory, job};
    }
}
module.exports = {separateProject, agreeOnLines, originalBase, transitiveVersions, safeTreeDelta};
