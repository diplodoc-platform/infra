'use strict';

const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {PACKAGE} = require('./cohort');
const {OWNER} = require('./common');
const {satisfiesStable} = require('./peer-range');
const {filterEntriesForRepo} = require('../generate-dependency-policy');

const BOT = 'diplodoc-bot';
const APP = 'diplodoc-app[bot]';
const APP_ID = 238451397;
const BRANCH_PREFIX = 'codex/dependency-group-';
const SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
const STABLE = /^\d+\.\d+\.\d+$/;

function preparedBranch({name, version}, app = false) {
    assert.match(name, PACKAGE);
    assert.match(version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
    const id = createHash('sha256').update(`${name}@${version}`).digest('hex').slice(0, 24);
    return BRANCH_PREFIX + (app ? 'prepared-' : '') + id;
}

function isTrainAppSource(pr) {
    return (
        pr.user?.login === APP &&
        pr.user?.id === APP_ID &&
        pr.base?.ref === 'master' &&
        pr.base?.repo?.full_name === `${OWNER}/${pr.base?.repo?.name}` &&
        pr.head?.repo?.full_name === pr.base.repo.full_name
    );
}

function isPreparedSource(pr) {
    const branch = pr.head?.ref || '';
    if (isTrainAppSource(pr)) {
        return /^codex\/dependency-group-prepared-[a-f0-9]{24}$/.test(branch);
    }
    return (
        pr.user?.login === BOT &&
        pr.head?.repo?.full_name === `${OWNER}/${pr.base?.repo?.name}` &&
        /^codex\/dependency-group-[a-f0-9]{24}$/.test(branch)
    );
}

function isAlignmentSource(pr) {
    return (
        isTrainAppSource(pr) &&
        /^codex\/dependency-group-alignment-[a-f0-9]{24}$/.test(pr.head?.ref || '')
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
    assert.deepEqual(remaining, unchanged, 'Unrelated lockfile entries changed');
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
    isTrainAppSource,
    isAlignmentSource,
    BOT,
    preparedBranch,
    isPreparedSource,
    lockedVersion,
    preparation,
    assertUnregisteredPin,
    validatePinSeed,
    validatePreparedLock,
    touchesInput,
};
