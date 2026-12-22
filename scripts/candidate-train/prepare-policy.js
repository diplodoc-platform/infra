'use strict';

const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {isDeepStrictEqual} = require('node:util');
const {PACKAGE, declares} = require('./cohort');
const {lookup} = require('./peer-policy');
const {
    MAX_EXTRA_DEPENDENCIES,
    isAppPull,
    declaredEdges,
    packageName,
    registryIdentity,
} = require('./reconcile-lock');
const {OWNER} = require('./common');
const {satisfiesStable} = require('./peer-range');
const {filterEntriesForRepo} = require('../generate-dependency-policy');
const {transitiveInput, reachable, parentEdges} = require('./transitive');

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

function alignmentBranch({repo, baseSha, lock}) {
    const id = createHash('sha256')
        .update(JSON.stringify(['cohort-baseline', repo, baseSha, lock]))
        .digest('hex')
        .slice(0, 24);
    return `codex/dependency-group-${id}`;
}

function isPreparedSource(pr) {
    return (
        (pr.user?.login === BOT || isAppPull(pr)) &&
        pr.head?.repo?.full_name === `${OWNER}/${pr.base?.repo?.name}` &&
        /^codex\/dependency-group-[a-f0-9]{24}$/.test(pr.head?.ref || '')
    );
}

function assertPreparedCommit(pr, commit) {
    assert.ok(isPreparedSource(pr));
    assert.equal(commit.author?.login, pr.user.login, 'Stale head was edited by another author');
    if (isAppPull(pr)) assert.equal(commit.author.id, pr.user.id, 'Unexpected App commit author');
}

// The immutable prepared commit binds the transitive update to its original PR.
async function assertTransitiveSource(pr, target, request) {
    if (pr.user.login === 'dependabot[bot]') return;
    assert.ok(isPreparedSource(pr));
    assert.equal(pr.head.ref, preparedBranch(target));
    const prefix = `/repos/${OWNER}/${pr.base.repo.name}`;
    const head = await request(`${prefix}/commits/${pr.head.sha}`);
    assert.equal(head.sha, pr.head.sha);
    assertPreparedCommit(pr, head);
    assert.deepEqual(
        head.parents.map(({sha}) => sha),
        [pr.base.sha],
    );
    const seed = /\n\nReplaces-Dependabot: #([1-9]\d*) ([a-f0-9]{40})$/.exec(head.commit.message);
    assert.ok(seed, 'Missing Dependabot replacement evidence');
    const original = await request(`${prefix}/pulls/${seed[1]}`);
    assert.equal(original.user.login, 'dependabot[bot]');
    assert.equal(original.head.repo.full_name, pr.head.repo.full_name);
    assert.ok(original.head.ref.startsWith('dependabot/npm_and_yarn/'));
    assert.equal(original.base.ref, 'master');
    assert.equal(original.head.sha, seed[2], 'Dependabot source changed');
}

function lockedVersion(lock, name) {
    return lock.packages?.[`node_modules/${name}`]?.version;
}

function assertLeaf(entry) {
    const allowed = new Set([
        'version',
        'resolved',
        'integrity',
        'license',
        'bin',
        'engines',
        'funding',
        'dev',
    ]);
    assert.ok(
        Object.keys(entry).every((key) => allowed.has(key)),
        'Expected a simple transitive leaf',
    );
}

// Reconstruct one declaration from trusted master, never copy a PR manifest.
// A range can only narrow within its existing bounds. Exact patch pins stay exact.
function recoveryRange(manifest, name) {
    const sections = SECTIONS.filter((key) => Object.hasOwn(manifest[key] || {}, name));
    assert.ok(
        sections.length === 1 && sections[0] !== 'peerDependencies',
        'Expected one installed declaration',
    );
    const range = manifest[sections[0]][name];
    assert.match(range, /^[~^]?\d+\.\d+\.\d+$/);
    return range;
}

function preparation(manifest, lock, {name, version}, allowPin = false, originalRange) {
    if (originalRange !== undefined)
        assert.equal(recoveryRange(manifest, name), originalRange, 'Master declaration changed');
    const sections = SECTIONS.filter((section) => Object.hasOwn(manifest[section] || {}, name));
    if (!sections.length) {
        // Only a hoisted leaf with unchanged resolution can be regenerated independently.
        const key = `node_modules/${name}`;
        const old = lock.packages[key];
        assert.ok(
            registryIdentity(name, old) && reachable(lock).has(key),
            'Missing transitive provider',
        );
        assert.ok(
            satisfiesStable(version, `>${old.version}`) &&
                version.split('.')[0] === old.version.split('.')[0],
            'Expected a non-major transitive upgrade',
        );
        assert.ok(
            parentEdges(lock)
                .get(key)
                ?.every(({range}) => satisfiesStable(version, range)),
            'Transitive upgrade outside a parent range',
        );
        assertLeaf(old);
        return {section: null, manifest};
    }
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
    if (originalRange !== undefined) {
        const operator = STABLE.test(range) ? '' : range[0];
        const allowed = operator
            ? satisfiesStable(version, range)
            : current === range &&
              current.split('.').slice(0, 2).join('.') === version.split('.').slice(0, 2).join('.');
        assert.ok(
            allowed &&
                satisfiesStable(current, range) &&
                lock.packages[''][section]?.[name] === range,
            'Incompatible manifest recovery',
        );
        return {
            section,
            manifest: {...manifest, [section]: {...manifest[section], [name]: operator + version}},
        };
    }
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
async function verifyRegistryChanges(before, after, target, request = fetch, verifySingle = false) {
    const changed = Object.keys(after.packages).filter(
        (key) => key && !isDeepStrictEqual(before.packages[key], after.packages[key]),
    );
    if (changed.length < 2 && !verifySingle) return [];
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
        if (verifySingle && name === target.name && !declares(before.packages[''], name)) {
            for (const field of ['bin', 'engines', 'license', 'funding'])
                assert.deepEqual(
                    entry[field],
                    metadata[field],
                    `Unverified leaf metadata: ${field}`,
                );
        }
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
    const {'': root, [key]: oldEntry, ...unchanged} = current;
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
    if (section === null) {
        assert.equal(extra.length, 0, 'Only the root transitive provider may change');
        assertLeaf(entry);
        assert.equal(entry.dev, oldEntry.dev, 'Transitive dev flag changed');
        assert.deepEqual(transitiveInput(manifest, updated, before, after), target);
    }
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
    assertTransitiveSource,
    preparedBranch,
    alignmentBranch,
    isPreparedSource,
    assertPreparedCommit,
    lockedVersion,
    recoveryRange,
    preparation,
    assertUnregisteredPin,
    validatePinSeed,
    verifyRegistryChanges,
    validatePreparedLock,
    touchesInput,
};
