'use strict';

const assert = require('node:assert/strict');
const {isDeepStrictEqual} = require('node:util');
const {declares, validateDependencyTargets} = require('./cohort');
const {sourceOwnedContexts} = require('./peer-policy');
const {satisfiesStable} = require('./peer-range');
const {packageName, registryIdentity, declaredEdges} = require('./reconcile-lock');

// Follow npm resolution from runtime and build dependencies, including nested copies.
function reachable(lock) {
    const root = lock.packages[''];
    return sourceOwnedContexts({
        ...lock,
        packages: {
            ...lock.packages,
            '': {...root, dependencies: {...root.devDependencies, ...root.dependencies}},
        },
    });
}

function parentEdges(lock) {
    return declaredEdges(lock, () => ['dependencies', 'optionalDependencies', 'peerDependencies']);
}

function transitiveInput(before, after, oldLock, newLock) {
    assert.deepEqual(after, before, 'Transitive updates require an unchanged manifest');
    const {packages: previous, ...metadata} = oldLock;
    const {packages: next, ...updated} = newLock;
    assert.deepEqual(updated, metadata, 'Unrelated lockfile metadata changed');
    assert.deepEqual(Object.keys(next).sort(), Object.keys(previous).sort(), 'Lock paths changed');
    assert.deepEqual(next[''], previous[''], 'Unrelated lock root changed');
    const paths = Object.keys(next).filter((key) => !isDeepStrictEqual(previous[key], next[key]));
    assert.ok(paths.length, 'Empty transitive update');
    // Keep a single selection key. The source SHA binds every parallel major
    // and build verifies every matching provider, including nested copies.
    const name = packageName(paths[0]);
    const versions = new Map();
    for (const key of paths) {
        const version = next[key].version;
        const major = version.split('.')[0];
        assert.equal(previous[key].version.split('.')[0], major, 'Major transitive update');
        assert.ok(
            !versions.has(major) || versions.get(major) === version,
            'Ambiguous transitive version',
        );
        versions.set(major, version);
    }
    const version = [...versions.values()]
        .sort((a, b) => a.localeCompare(b, 'en', {numeric: true}))
        .at(-1);
    const target = {name, version};
    validateDependencyTargets(target);
    assert.ok(!declares(after, name), 'A direct dependency requires a direct update');
    const owned = reachable(newLock);
    const edges = parentEdges(newLock);

    for (const key of paths) {
        const entry = next[key];
        assert.ok(owned.has(key), 'Unreachable transitive lock path');
        assert.ok(
            packageName(key) === name,
            'Multiple transitive targets require a separate pilot',
        );
        assert.ok(
            satisfiesStable(previous[key].version, `<${entry.version}`),
            'Expected a transitive upgrade',
        );
        assert.ok(registryIdentity(name, entry), 'Unexpected transitive package identity');
        assert.ok(
            edges.get(key)?.every(({range}) => satisfiesStable(entry.version, range)),
            `Transitive version outside a parent range: ${key}`,
        );
    }
    return target;
}

// Schema 2 already encodes selected packages without a direct declaration as
// companions. A lock-only group has no direct source, but may need baseline alignment.
function transitiveGroup(plan) {
    return Boolean(
        plan.cohort?.companions?.length && plan.cohort.companions.length === plan.selected.length,
    );
}

module.exports = {transitiveInput, transitiveGroup, reachable, parentEdges};
