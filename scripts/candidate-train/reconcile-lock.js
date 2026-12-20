'use strict';

const assert = require('node:assert/strict');
const {isDeepStrictEqual} = require('node:util');
const {OWNER, REPO} = require('./common');
const {PACKAGE} = require('./cohort');
const {lookup, sourceOwnedContexts} = require('./peer-policy');
const {satisfiesStable} = require('./peer-range');

const MAX_EXTRA_DEPENDENCIES = 5;
const RUNTIME = ['dependencies', 'optionalDependencies', 'peerDependencies'];
const STABLE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const BRANCH = /^codex\/dependency-group-reconcile-([1-9]\d*)-([a-f0-9]{40})$/;
// Reviewed security-sensitive runtime patches eligible for frozen-lock alignment.
const BASELINE_PATCHES = new Set(['fast-xml-parser']);
const APP_RECONCILE_AUTHOR = 'diplodoc-app[bot]';
const APP_RECONCILE_AUTHOR_ID = 238451397;

function reconciliationBranch(number, sha) {
    const branch = `codex/dependency-group-reconcile-${number}-${sha}`;
    assert.match(branch, BRANCH);
    return branch;
}

function isAppPull(pr) {
    const repo = pr.base?.repo?.full_name?.split('/')[1];
    const appRepository = `${OWNER}/${repo}`;
    return (
        pr.user?.login === APP_RECONCILE_AUTHOR &&
        pr.user?.id === APP_RECONCILE_AUTHOR_ID &&
        typeof repo === 'string' &&
        REPO.test(repo) &&
        pr.base?.repo?.full_name === appRepository &&
        pr.head?.repo?.full_name === appRepository &&
        pr.base.ref === 'master'
    );
}

function reconciliationSeed(pr) {
    const match = BRANCH.exec(pr.head?.ref || '');
    if (!match || (pr.user?.login !== 'diplodoc-bot' && !isAppPull(pr))) return null;
    const number = Number(match[1]);
    if (!Number.isSafeInteger(number) || pr.number === number) return null;
    return {number, sha: match[2]};
}

function packageName(key) {
    return key.split(/(?:^|\/)node_modules\//).at(-1);
}

function registryIdentity(name, entry) {
    return (
        STABLE.test(entry?.version || '') &&
        entry.resolved ===
            `https://registry.npmjs.org/${name}/-/${name.split('/').at(-1)}-${entry.version}.tgz` &&
        /^sha512-[A-Za-z0-9+/]{86}==$/.test(entry.integrity || '')
    );
}

function declaredEdges(lock, sectionsFor) {
    const result = new Map();
    for (const [parent, entry] of Object.entries(lock.packages)) {
        for (const section of sectionsFor(parent)) {
            for (const [name, range] of Object.entries(entry[section] || {})) {
                if (!PACKAGE.test(name)) continue;
                const target = lookup(lock, parent, name);
                if (!target) continue;
                if (!result.has(target)) result.set(target, []);
                result.get(target).push({parent, name, range});
            }
        }
    }
    return result;
}

function hostProvider(cli, name, version, parent = '') {
    if (!STABLE.test(version || '')) return;
    const target = lookup(cli, parent, name);
    const provider = cli.packages[target];
    if (provider?.version === version && registryIdentity(name, provider)) return provider;
}

function scopedHostPins(manifest, cli) {
    const pins = new Map();
    for (const [parentName, override] of Object.entries(manifest.overrides || {})) {
        if (!PACKAGE.test(parentName) || !override || typeof override !== 'object') continue;
        const parent = lookup(cli, '', parentName);
        if (!parent || override['.'] !== cli.packages[parent].version) continue;

        for (const [name, version] of Object.entries(override)) {
            if (!PACKAGE.test(name)) continue;
            const provider = hostProvider(cli, name, version, parent);
            if (provider) pins.set(`${parentName}@${override['.']}>${name}`, provider);
        }
    }
    return pins;
}

function sameIdentity(left, right) {
    return (
        left &&
        right &&
        ['version', 'resolved', 'integrity'].every((field) => left[field] === right[field])
    );
}

// A frozen CLI resolution may be reused from the same package and dependency
// edge. Do not copy a hoisted provider from an unrelated consumer.
function lockedPatch(source, cli, name, key) {
    if (!BASELINE_PATCHES.has(name)) return;

    const root = source.packages[''];
    const owners = Object.keys(cli.packages).filter(
        (context) => packageName(context) === root.name,
    );
    if (!owners.length) return;

    const old = source.packages[key];
    const targets = owners.map((context) => lookup(cli, context, name));
    const target = targets[0];
    const provider = cli.packages[target];
    if (!registryIdentity(name, provider) || !registryIdentity(name, old)) return;
    if (
        provider.version.split('.').slice(0, 2).join('.') !==
            old.version.split('.').slice(0, 2).join('.') ||
        !satisfiesStable(old.version, `<${provider.version}`)
    )
        return;
    if (
        !owners.every((context, index) => {
            const owner = cli.packages[context];
            return (
                owner.version === root.version &&
                owner.dependencies?.[name] === root.dependencies[name] &&
                sameIdentity(cli.packages[targets[index]], provider)
            );
        })
    )
        return;

    // Permit a new range on the same child only if its locked identity is
    // identical in the source and in every CLI context.
    const oldChildren = Object.keys(old.dependencies || {}).sort();
    const newChildren = Object.keys(provider.dependencies || {}).sort();
    if (!isDeepStrictEqual(oldChildren, newChildren)) return;
    if (
        !newChildren.every((child) => {
            const resolution = source.packages[lookup(source, key, child)];
            return (
                resolution &&
                satisfiesStable(resolution.version, provider.dependencies[child]) &&
                targets.every((context) =>
                    sameIdentity(cli.packages[lookup(cli, context, child)], resolution),
                )
            );
        })
    )
        return;
    return provider;
}

function alignmentTargets(before, source, cli, manifest, primary) {
    const owned = sourceOwnedContexts(source);
    const overrides = scopedHostPins(manifest, cli);
    const targets = new Map();
    const suggest = (key, name, provider, locked = false) => {
        if (!key || !provider || provider.version === source.packages[key].version) return;
        if (name === primary || name.startsWith('@diplodoc/') || !owned.has(key)) return;

        assert.deepEqual(
            source.packages[key],
            before.packages[key],
            `${key}: already changed by the original PR`,
        );
        const previous = targets.get(key);
        assert.ok(
            !previous || isDeepStrictEqual(provider, previous.provider),
            `${key}: incompatible CLI pins`,
        );
        if (!previous || !locked) targets.set(key, {provider, locked});
    };

    for (const name of Object.keys(source.packages[''].dependencies || {})) {
        const key = lookup(source, '', name);
        const provider = hostProvider(cli, name, manifest.dependencies?.[name]);
        suggest(key, name, provider || lockedPatch(source, cli, name, key), !provider);
    }

    for (const parent of owned) {
        if (!parent) continue;
        const entry = source.packages[parent];
        for (const name of Object.keys({...entry.dependencies, ...entry.optionalDependencies})) {
            const selector = `${packageName(parent)}@${entry.version}>${name}`;
            suggest(lookup(source, parent, name), name, overrides.get(selector));
        }
    }
    return targets;
}

/** Pin only a proven CLI provider, keeping the source graph and every other lock entry intact. */
function reconcileLock(before, source, cli, cliManifest, primary) {
    assert.equal(before.lockfileVersion, 3);
    assert.equal(source.lockfileVersion, 3);
    assert.equal(cli.lockfileVersion, 3);
    const targets = alignmentTargets(before, source, cli, cliManifest, primary);
    const changes = [];
    const lock = structuredClone(source);
    const incoming = declaredEdges(source, (parent) =>
        parent ? RUNTIME : [...RUNTIME, 'devDependencies'],
    );

    for (const [key, {provider, locked}] of targets) {
        const name = packageName(key);
        const old = source.packages[key];
        assert.ok(registryIdentity(name, old), `${key}: unsupported source package identity`);
        assert.ok(
            satisfiesStable(old.version, `<${provider.version}`) &&
                old.version.split('.')[0] === provider.version.split('.')[0],
            `${key}: require a non-major upgrade`,
        );
        const edges = incoming.get(key);
        assert.ok(edges?.length, `${key}: no canonical incoming edges`);
        for (const {parent, range} of edges) {
            assert.ok(
                satisfiesStable(provider.version, range),
                `${parent || 'package.json'} > ${name}: ${range} excludes ${provider.version}`,
            );
        }

        // A locked patch proved all regular children above. Other metadata
        // and all children of explicitly configured pins must stay unchanged.
        const metadata = ({
            version,
            resolved,
            integrity,
            dev,
            devOptional,
            optional,
            peer,
            ...rest
        }) => rest;
        assert.deepEqual(
            metadata(
                locked && provider.dependencies
                    ? {...old, dependencies: provider.dependencies}
                    : old,
            ),
            metadata(provider),
            `${key}: provider changes package metadata`,
        );
        const {version, resolved, integrity, dependencies} = provider;
        lock.packages[key] = {...old, version, resolved, integrity};
        if (locked && dependencies) lock.packages[key].dependencies = dependencies;
        changes.push({key, name, from: old.version, to: version, edges});
    }
    assert.ok(
        new Set(changes.map(({name}) => name)).size <= MAX_EXTRA_DEPENDENCIES,
        'More than five additional dependencies',
    );
    return {lock, changes};
}

module.exports = {
    MAX_EXTRA_DEPENDENCIES,
    BASELINE_PATCHES,
    APP_RECONCILE_AUTHOR,
    APP_RECONCILE_AUTHOR_ID,
    isAppPull,
    reconciliationSeed,
    reconciliationBranch,
    reconcileLock,
    packageName,
    registryIdentity,
    declaredEdges,
};
