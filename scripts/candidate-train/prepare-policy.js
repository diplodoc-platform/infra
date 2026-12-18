'use strict';

const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {isDeepStrictEqual} = require('node:util');
const {PACKAGE, declares} = require('./cohort');
const {lookup} = require('./peer-policy');
const {
    MAX_EXTRA_DEPENDENCIES,
    declaredEdges,
    packageName,
    registryIdentity,
} = require('./reconcile-lock');
const {OWNER} = require('./common');
const {satisfiesStable} = require('./peer-range');
const {filterEntriesForRepo} = require('../generate-dependency-policy');

const BOT = 'diplodoc-bot';
const BRANCH_PREFIX = 'codex/dependency-group-';
const SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
const STABLE = /^\d+\.\d+\.\d+$/;

function preparedBranch({name, version}) {
    assert.match(name, PACKAGE);
    assert.match(version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
    const id = createHash('sha256').update(`${name}@${version}`).digest('hex').slice(0, 24);
    return BRANCH_PREFIX + id;
}

function isPreparedSource(pr) {
    return (
        pr.user?.login === BOT &&
        pr.head?.repo?.full_name === `${OWNER}/${pr.base?.repo?.name}` &&
        /^codex\/dependency-group-[a-f0-9]{24}$/.test(pr.head?.ref || '')
    );
}

function lockedVersion(lock, name) {
    return lock.packages?.[`node_modules/${name}`]?.version;
}

function preparation(manifest, lock, {name, version}, allowPin = false) {
    const sections = SECTIONS.filter((section) => Object.hasOwn(manifest[section] || {}, name));
    const installed = sections.filter((section) => section !== 'peerDependencies');
    assert.equal(installed.length, 1, 'Expected one installed direct dependency declaration');
    const [section] = installed;
    const range = manifest[section][name];
    const current = lockedVersion(lock, name);
    assert.ok(current, 'No installed direct version to update');
    assert.ok(
        satisfiesStable(current, `<${version}`),
        'Target must be an upgrade from the installed version',
    );
    if (sections.every((key) => satisfiesStable(version, manifest[key][name]))) {
        return {section, manifest};
    }

    assert.ok(
        allowPin &&
            STABLE.test(range) &&
            range === current &&
            range.split('.').slice(0, 2).join('.') === version.split('.').slice(0, 2).join('.') &&
            sections.every(
                (key) => key === section || satisfiesStable(version, manifest[key][name]),
            ),
        'Declared ranges do not allow the target version',
    );
    return {
        section,
        manifest: {...manifest, [section]: {...manifest[section], [name]: `^${version}`}},
    };
}

function assertUnregisteredPin(repo, name, registry) {
    assert.ok(
        !filterEntriesForRepo(registry, repo).some((entry) => entry.dependency === name),
        `${repo}: a registered dependency pin requires a separate update`,
    );
}

// Follow only newly mandatory upgrades, resolving each edge in its own npm context.
// A shared provider must still satisfy *all* parents, including peers and build tools.
function validateRequiredChildren(manifest, before, after, primary, extra) {
    assert.ok(extra.length <= MAX_EXTRA_DEPENDENCIES, 'Too many required lockfile updates');
    const edges = declaredEdges(after, (parent) =>
        parent ? ['dependencies', 'optionalDependencies', 'peerDependencies'] : SECTIONS,
    );
    const required = new Set([primary]);
    for (const parent of required) {
        const previous = before.packages[parent];
        const entry = after.packages[parent];
        for (const [name, range] of Object.entries(entry.dependencies || {})) {
            const key = lookup(after, parent, name);
            assert.ok(
                key && satisfiesStable(after.packages[key].version, range),
                `${parent}: unresolved dependency ${name}`,
            );
            if (satisfiesStable(before.packages[key].version, range)) continue;
            const oldRange = previous.dependencies?.[name];
            assert.ok(
                oldRange && satisfiesStable(before.packages[key].version, oldRange),
                `${parent}: no verified previous range for ${name}`,
            );
            required.add(key);
        }
    }

    for (const key of extra) {
        const name = packageName(key);
        assert.match(name, PACKAGE);
        const old = before.packages[key];
        const entry = after.packages[key];
        assert.ok(
            required.has(key) && !declares(manifest, name),
            'Unrelated lockfile entries changed',
        );
        assert.ok(
            registryIdentity(name, old) && registryIdentity(name, entry),
            `${key}: unexpected transitive package identity`,
        );
        assert.ok(
            old.version.split('.')[0] === entry.version.split('.')[0] &&
                satisfiesStable(entry.version, `>${old.version}`),
            `${key}: expected a non-major upgrade`,
        );
        assert.ok(
            edges.get(key)?.every(({range}) => satisfiesStable(entry.version, range)),
            `${key}: transitive upgrade outside a parent range`,
        );
    }
}

// The privileged job independently verifies the range changes in the secretless npm artifact.
async function verifyRegistryChanges(before, after, target, request = fetch) {
    const changed = Object.keys(after.packages).filter(
        (key) => key && !isDeepStrictEqual(before.packages[key], after.packages[key]),
    );
    if (changed.length < 2) return [];
    assert.ok(changed.length <= MAX_EXTRA_DEPENDENCIES + 1);
    for (const key of changed) {
        const name = packageName(key);
        const entry = after.packages[key];
        assert.match(name, PACKAGE);
        assert.ok(registryIdentity(name, entry));
        const response = await request(
            `https://registry.npmjs.org/${encodeURIComponent(name)}/${entry.version}`,
            {redirect: 'error', signal: AbortSignal.timeout(15000)},
        );
        assert.ok(response.ok, `Missing registry metadata for ${name}@${entry.version}`);
        const metadata = await response.json();
        assert.equal(metadata.name, name);
        assert.equal(metadata.version, entry.version);
        assert.equal(metadata.dist.integrity, entry.integrity);
        assert.equal(metadata.dist.tarball, entry.resolved);
        for (const section of ['dependencies', 'optionalDependencies', 'peerDependencies'])
            assert.deepEqual(
                entry[section] || {},
                metadata[section] || {},
                `${name}: unverified registry ranges`,
            );
    }
    return changed.filter((key) => key !== `node_modules/${target.name}`).map(packageName);
}

function validatePreparedLock(manifest, before, after, target, updated = manifest) {
    const {section} = preparation(manifest, before, target, updated !== manifest);
    assert.equal(before.lockfileVersion, 3);
    const key = `node_modules/${target.name}`;
    const {packages: current, ...lock} = before;
    const {packages: next, ...updatedLock} = after;
    assert.deepEqual(updatedLock, lock, 'Lockfile metadata changed');
    const {'': root, [key]: _oldEntry, ...unchanged} = current;
    const {'': nextRoot, [key]: entry, ...remaining} = next;
    const expectedRoot =
        updated === manifest
            ? root
            : {
                  ...root,
                  [section]: {...root[section], [target.name]: updated[section][target.name]},
              };
    assert.deepEqual(nextRoot, expectedRoot, 'Unrelated lockfile root changes');
    assert.deepEqual(
        Object.keys(remaining).sort(),
        Object.keys(unchanged).sort(),
        'Unrelated lockfile entries changed',
    );
    const extra = Object.keys(remaining).filter(
        (path) => !isDeepStrictEqual(remaining[path], unchanged[path]),
    );
    if (extra.length || entry?.dependencies) {
        if (extra.length)
            assert.equal(updated, manifest, 'Unexpected transitive changes with a pin update');
        validateRequiredChildren(manifest, before, after, key, extra);
    }
    assert.equal(entry?.version, target.version);
    const basename = target.name.split('/').at(-1);
    assert.equal(
        entry.resolved,
        `https://registry.npmjs.org/${target.name}/-/${basename}-${target.version}.tgz`,
        'Unexpected npm package archive',
    );
    assert.match(entry.integrity, /^sha512-[A-Za-z0-9+/]{86}==$/);
}

// A red Dependabot PR can propose a version. Its commits and CI are never used as group evidence.
function validatePinSeed(repo, before, after, oldLock, newLock, target, registry) {
    const {section, manifest} = preparation(before, oldLock, target, true);
    assert.notEqual(manifest, before, 'Expected one exact patch pin upgrade');
    assertUnregisteredPin(repo, target.name, registry);
    const pinned = {...before, [section]: {...before[section], [target.name]: target.version}};
    assert.deepEqual(after, pinned);
    validatePreparedLock(before, oldLock, newLock, target, pinned);
}

function touchesInput(before, after, oldLock, newLock, name) {
    return (
        lockedVersion(oldLock, name) !== lockedVersion(newLock, name) ||
        SECTIONS.some((section) => before[section]?.[name] !== after[section]?.[name])
    );
}

module.exports = {
    BOT,
    preparedBranch,
    isPreparedSource,
    lockedVersion,
    preparation,
    assertUnregisteredPin,
    validatePinSeed,
    verifyRegistryChanges,
    validatePreparedLock,
    touchesInput,
};
