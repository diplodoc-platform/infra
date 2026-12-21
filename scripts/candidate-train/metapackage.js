'use strict';

const assert = require('node:assert/strict');
const {isDeepStrictEqual} = require('node:util');
const {OWNER, SHA, fileAt, github} = require('./common');

/** The planner reads these immutable package registrations, not the root workspace. */
async function packageRegistrationsAt(sha, request = github) {
    assert.match(sha, SHA);
    const tree = await request(`/repos/${OWNER}/diplodoc/git/trees/${sha}?recursive=1`);
    assert.equal(tree.truncated, false, 'Incomplete metapackage tree');
    const modules = await fileAt('diplodoc', sha, '.gitmodules', request);
    const registrations = new Map();
    const repos = new Set();

    for (const block of modules.split(/(?=\[submodule )/)) {
        const directory = /^\s*path\s*=\s*((?:packages|extensions)\/[a-z0-9-]+)\s*$/m.exec(
            block,
        )?.[1];
        const repo = /github\.com[:/]diplodoc-platform\/([a-z0-9-]+?)(?:\.git)?\s*$/m.exec(
            block,
        )?.[1];
        if (!directory || !repo) continue;

        const commit = tree.tree.find((item) => item.path === directory && item.type === 'commit');
        assert.ok(commit && SHA.test(commit.sha), `Missing registered submodule ${directory}`);
        assert.ok(
            !registrations.has(directory) && !repos.has(repo),
            `Duplicate package registration ${directory}`,
        );
        registrations.set(directory, {repo, sha: commit.sha});
        repos.add(repo);
    }

    assert.ok(registrations.size > 0, 'Missing metapackage package registrations');
    return registrations;
}

// The registration map covers every package input, including unchanged consumers.
// Cache immutable snapshots only. Always read master again at the next gate.
async function assertSamePackageInputs(frozenSha, currentSha, request, cache = new Map()) {
    assert.match(frozenSha, SHA);
    assert.match(currentSha, SHA);
    if (frozenSha === currentSha) return;

    function registrationsAt(sha) {
        if (!cache.has(sha)) cache.set(sha, packageRegistrationsAt(sha, request));
        return cache.get(sha);
    }
    const [frozen, current] = await Promise.all([
        registrationsAt(frozenSha),
        registrationsAt(currentSha),
    ]);
    const changedPath = [...new Set([...frozen.keys(), ...current.keys()])].find(
        (directory) => !isDeepStrictEqual(frozen.get(directory), current.get(directory)),
    );
    assert.ok(!changedPath, `diplodoc package input changed (${changedPath}); rebuild the train`);
}

// Keep the original SHA in the plan ID, receipts and evidence even after metadata-only commits.
async function metapackageBaseline(request, frozenSha, cache) {
    const current = (await request(`/repos/${OWNER}/diplodoc/branches/master`)).commit.sha;
    await assertSamePackageInputs(frozenSha, current, request, cache);
    return frozenSha;
}

module.exports = {packageRegistrationsAt, assertSamePackageInputs, metapackageBaseline};
