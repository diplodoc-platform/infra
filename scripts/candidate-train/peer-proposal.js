'use strict';

const assert = require('node:assert/strict');
const {isDeepStrictEqual: same} = require('node:util');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {OWNER, SECTIONS, SHA, pages, fileAt} = require('./common');
const {matchingHoldTargets, HOLD_LABEL} = require('./holds');
const {satisfiesStable} = require('./peer-range');
const {registryIdentity, packageName, declaredEdges} = require('./reconcile-lock');
const {createHash} = require('node:crypto');
const {assertPreparedCI, assertPreparedDeepCI} = require('./prepare-ci');
const {lookup} = require('./peer-policy');

// Dependabot may open only one half. Infer the other version only for
// adapters that track their host release. Never infer a new package.
const families = [
    ['vitest', '@vitest/coverage-v8', '@vitest/ui'],
    ['mermaid', '@mermaid-js/layout-elk'],
    ['@typescript-eslint/parser', '@typescript-eslint/eslint-plugin'],
    ['@rspack/core', '@rspack/cli'],
    ['stylelint', '@gravity-ui/stylelint-config'],
];
const synchronized = new Set(['vitest', '@typescript-eslint/parser']);
const fields = ['dependencies', 'devDependencies'];
const record = (lock, name) => lock.packages['node_modules/' + name];
function section(manifest, name) {
    const hits = SECTIONS.filter((field) => Object.hasOwn(manifest[field] || {}, name));
    return hits.length === 1 && fields.includes(hits[0]) ? hits[0] : undefined;
}

function peerSeed(pr, files, before, after, oldLock, newLock) {
    if (
        pr.user?.login !== 'dependabot[bot]' ||
        pr.draft !== false ||
        pr.state !== 'open' ||
        pr.base.ref !== 'master' ||
        pr.head.repo?.full_name !== OWNER + '/' + pr.base.repo.name ||
        !pr.head.ref?.startsWith('dependabot/npm_and_yarn/') ||
        pr.labels?.some((l) => l.name === HOLD_LABEL) ||
        !files.length ||
        !files.every(
            (f) =>
                f.status === 'modified' &&
                ['package.json', 'package-lock.json'].includes(f.filename),
        )
    )
        return;
    const versions = {};
    for (const family of families) {
        const changed = family.filter(
            (name) =>
                section(after, name) &&
                record(oldLock, name)?.version !== record(newLock, name)?.version,
        );
        if (changed.length !== 1) continue;
        const [name] = changed;
        const field = section(after, name);
        const entry = record(newLock, name);
        if (
            section(before, name) !== field ||
            !registryIdentity(name, entry) ||
            !satisfiesStable(entry.version, after[field][name])
        )
            return;
        const expected = structuredClone(before);
        expected[field][name] = after[field][name];
        if (!same(expected, after)) return;
        versions[name] = {version: entry.version, integrity: entry.integrity};
    }
    const names = Object.keys(versions);
    if (names.length !== 1) return;
    const [name] = names;
    return {repo: pr.base.repo.name, number: pr.number, sha: pr.head.sha, name, ...versions[name]};
}

function migration(manifest, lock, seeds, family) {
    const current = family.filter((name) => section(manifest, name));
    assert.ok(current.length >= 2, 'No installed peer family');
    const proposed = structuredClone(manifest);
    const targets = [];
    for (const name of current) {
        const sources = seeds.filter((s) => s.name === name);
        assert.ok(sources.length <= 1, 'Ambiguous peer target');
        const version = sources[0]?.version || (synchronized.has(family[0]) && seeds[0].version);
        assert.ok(version && satisfiesStable(version, '*'), 'Missing exact peer target');
        if (synchronized.has(family[0]))
            assert.equal(version, seeds[0].version, 'Mismatched adapter versions');
        const field = section(manifest, name);
        const range = manifest[field][name];
        const installed = record(lock, name).version;
        assert.match(range, /^[~^]?\d+\.\d+\.\d+$/);
        assert.ok(satisfiesStable(version, '>' + installed), 'Already current or downgrade');
        assert.ok(!manifest.overrides?.[name], 'Pinned by override');
        proposed[field][name] = range.replace(/\d.*$/, version);
        targets.push({name, version});
    }
    assert.ok(seeds.every((seed) => current.includes(seed.name)));
    return {manifest: proposed, targets};
}

function verifyMigration(before, lock, manifest, targets, seeds) {
    assert.equal(lock.lockfileVersion, 3);
    for (const field of SECTIONS)
        assert.deepEqual(lock.packages[''][field] || {}, manifest[field] || {});
    let linked = false;
    for (const {name, version} of targets) {
        const entry = record(lock, name);
        assert.equal(entry?.version, version, 'Resolved an unexpected peer version');
        const seed = seeds.find((item) => item.name === name);
        if (seed) assert.equal(entry.integrity, seed.integrity, 'Archive differs from Dependabot');
        for (const peer of targets) {
            const range = entry.peerDependencies?.[peer.name];
            if (!range) continue;
            assert.ok(satisfiesStable(peer.version, range), 'Incompatible peer range');
            linked = true;
        }
    }
    assert.ok(linked, 'No peer edge between the selected packages');
    // npm may move a provider into the production graph without changing
    // the archive (e.g. acorn when updating Mermaid).
    function closure(tree) {
        const paths = new Set(targets.map(({name}) => 'node_modules/' + name));
        for (const key of paths) {
            const entry = tree.packages[key];
            assert.ok(entry, 'Missing family provider');
            for (const name of Object.keys({
                ...entry.dependencies,
                ...entry.optionalDependencies,
                ...entry.peerDependencies,
            })) {
                const child = lookup(tree, key, name);
                if (child) paths.add(child);
            }
        }
        return paths;
    }
    const oldPaths = closure(before),
        paths = closure(lock);
    const parents = declaredEdges(lock, (key) =>
        key ? ['dependencies', 'optionalDependencies', 'peerDependencies'] : SECTIONS,
    );
    for (const key of new Set([...Object.keys(before.packages), ...Object.keys(lock.packages)])) {
        const old = before.packages[key],
            entry = lock.packages[key];
        if (!key || same(old, entry)) continue;
        if (
            old &&
            entry &&
            (oldPaths.has(key) || paths.has(key)) &&
            same({...old, dev: entry.dev}, {...entry, dev: entry.dev})
        )
            continue;
        // A newly introduced edge can require an upgrade of a hoisted
        // provider previously used only outside the family (e.g. tinyglobby).
        const links = parents.get(key) || [];
        const required =
            old &&
            entry &&
            !oldPaths.has(key) &&
            paths.has(key) &&
            old.version.split('.')[0] === entry.version.split('.')[0] &&
            satisfiesStable(entry.version, '>' + old.version) &&
            links.some(
                ({parent, range}) => paths.has(parent) && !satisfiesStable(old.version, range),
            ) &&
            links.every(({range}) => satisfiesStable(entry.version, range));
        assert.ok(
            required || ((!old || oldPaths.has(key)) && (!entry || paths.has(key))),
            'Unrelated dependency drift: ' + key,
        );
        if (entry)
            assert.ok(
                registryIdentity(packageName(key), entry),
                'Unexpected package origin: ' + key,
            );
    }
}

// Use only master files, never PR scripts, .npmrc or package metadata as commands.
function generateMigration(manifest, lock, targets, seeds, run = execFileSync) {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'peer-proposal-'));
    const output = path.join(cwd, 'package-lock.json');
    try {
        const exact = structuredClone(manifest);
        for (const {name, version} of targets) exact[section(manifest, name)][name] = version;
        const pkg = path.join(cwd, 'package.json');
        fs.writeFileSync(pkg, JSON.stringify(exact));
        fs.writeFileSync(output, JSON.stringify(lock));
        const args = [
            '--ignore-scripts',
            '--no-audit',
            '--no-fund',
            '--no-workspaces',
            '--registry=https://registry.npmjs.org',
            '--userconfig=./empty.npmrc',
            '--globalconfig=./global.npmrc',
            '--cache=./cache',
            '--fetch-retries=1',
        ];
        const options = {
            cwd,
            env: {PATH: process.env.PATH},
            timeout: 120000,
            stdio: ['ignore', 'ignore', 'pipe'],
        };
        run('npm', ['install', '--package-lock-only', ...args], options);
        const result = JSON.parse(fs.readFileSync(output, 'utf8'));
        // Restore the project's range style only after npm locked the requested versions.
        for (const {name} of targets) {
            const field = section(manifest, name);
            result.packages[''][field][name] = manifest[field][name];
        }
        fs.writeFileSync(pkg, JSON.stringify(manifest));
        fs.writeFileSync(output, JSON.stringify(result));
        verifyMigration(lock, result, manifest, targets, seeds);
        run('npm', ['ci', '--dry-run', ...args], options);
        return result;
    } finally {
        fs.rmSync(cwd, {recursive: true, force: true, maxRetries: 3});
    }
}

async function preparePeerGroup(seeds, holds, request, target = '', generate = generateMigration) {
    const failures = [];
    let attempts = 0;
    for (const repo of [...new Set(seeds.map((s) => s.repo))].sort()) {
        for (const family of families) {
            const sources = seeds.filter((s) => s.repo === repo && family.includes(s.name));
            if (!sources.length || (!synchronized.has(family[0]) && sources.length < 2)) continue;
            if (target && !sources.some((s) => s.name + '@' + s.version === target)) continue;
            if (attempts >= 3) return {failures};
            try {
                const prefix = '/repos/' + OWNER + '/' + repo;
                const baseSha = (await request(prefix + '/branches/master')).commit.sha;
                assert.match(baseSha, SHA);
                const read = async (file) => JSON.parse(await fileAt(repo, baseSha, file, request));
                const before = await read('package.json'),
                    lock = await read('package-lock.json');
                const {manifest, targets} = migration(before, lock, sources, family);
                if (matchingHoldTargets(targets, holds)) continue;
                const branch = peerBranch(targets);
                if (
                    (
                        await pages(
                            prefix +
                                '/pulls?state=all&head=' +
                                OWNER +
                                ':' +
                                encodeURIComponent(branch),
                            request,
                        )
                    ).length
                )
                    continue;
                assertPreparedDeepCI(repo, await assertPreparedCI(repo, baseSha, request));
                attempts++;
                const updated = generate(manifest, lock, targets, sources);
                return {
                    proposal: {repo, baseSha, targets, sources, manifest, lock: updated},
                    failures,
                };
            } catch (err) {
                failures.push({
                    repo,
                    family: family[0],
                    reason: err.stderr
                        ? 'npm rejected the combined update'
                        : err.message.slice(0, 160),
                });
            }
        }
    }
    return {failures};
}

function peerBranch(targets) {
    return (
        'codex/dependency-group-' +
        createHash('sha256')
            .update('peer-review:' + JSON.stringify(targets))
            .digest('hex')
            .slice(0, 24)
    );
}

module.exports = {
    peerSeed,
    migration,
    verifyMigration,
    preparePeerGroup,
    generateMigration,
    peerBranch,
    families,
};
