'use strict';

const assert = require('node:assert/strict');
const {isDeepStrictEqual} = require('node:util');
const {lookup} = require('./peer-policy');
const {parentEdges} = require('./transitive');
const {OWNER, SHA, pages, fileAt, SECTIONS} = require('./common');
const {
    BOT,
    preparedBranch,
    preparation,
    assertUnregisteredPin,
    lockedVersion,
    touchesInput,
} = require('./prepare-policy');
const {declares} = require('./cohort');
const {HOLD_LABEL, matchingHold, readSourceHold, assertNotHeld} = require('./holds');
const {satisfiesStable} = require('./peer-range');

// A stale lock-only PR can suggest the dependency, never the contents of its replacement.
function retargetGroup(group, {graph, baselines, sources, inputs, holds, target, cliVersion}) {
    const {name, version} = group.dependency;
    const consumers = graph.filter(
        (node) => !['cli', 'vsc'].includes(node.repo) && declares(node.manifest, name),
    );
    let floor = version;
    for (const {repo} of consumers) {
        const current = baselines.get(`${repo}:${name}`)?.version;
        if (!satisfiesStable(current, '*') || current.split('.')[0] !== version.split('.')[0])
            return;
        if (satisfiesStable(current, `>${floor}`)) floor = current;
    }
    if (floor === version) return;
    // Explicit targets stay exact. Only a pin observed in the CLI can raise the floor further.
    if (target && target !== `${name}@${floor}`) {
        if (
            target !== `${name}@${cliVersion}` ||
            !satisfiesStable(cliVersion, `>${floor}`) ||
            cliVersion.split('.')[0] !== version.split('.')[0]
        )
            return;
        floor = cliVersion;
    }
    const dependency = {name, version: floor};
    if (matchingHold(dependency, holds)) return;

    const baseline = [];
    const missing = [];
    const requests = [];
    for (const {repo, sha} of consumers) {
        if (baselines.get(`${repo}:${name}`).version === floor) {
            baseline.push({repo, sha});
            continue;
        }
        const matches = [...sources.values()].filter(
            (item) =>
                item.repo === repo &&
                isDeepStrictEqual(inputs.get(`${repo}#${item.number}`), dependency),
        );
        if (matches.length > 1) return;
        if (matches.length) requests.push({repo, number: matches[0].number});
        else missing.push(repo);
    }
    if (!missing.length) return;
    const replacements = group.requests
        .filter(({repo}) => missing.includes(repo))
        .map(({repo, number}) => {
            const {sha} = sources.get(`${repo}#${number}`);
            return {repo, number, sha};
        });
    if (
        !replacements.length ||
        replacements.some(({repo, number}) => {
            const source = sources.get(`${repo}#${number}`);
            return source.prepared || source.reconciles;
        })
    )
        return;
    return {
        dependency,
        risk: group.risk,
        requests,
        replacements,
        missing: missing.sort(),
        baseline: baseline.sort((a, b) => a.repo.localeCompare(b.repo)),
    };
}

// Rank with the old PRs to require a complete group, then remove all of
// their heads from the sources that Refresh can rebase or send to Morning.
function recoverConflicts(group, conflicts) {
    const requests = [];
    const replacements = [];
    for (const request of group.requests) {
        const {repo, number} = request;
        const seed = conflicts.find((item) => item.repo === repo && item.number === number);
        if (!seed) requests.push(request);
        else {
            const {sha, baseSha, integrity} = seed;
            replacements.push({
                repo,
                number,
                sha,
                baseSha,
                integrity,
                ...(seed.originalRange ? {originalRange: seed.originalRange} : {}),
                ...(seed.patchBase ? {patchBase: seed.patchBase} : {}),
            });
        }
    }
    if (!replacements.length) return;
    const missing = [...(group.missing || []), ...replacements.map(({repo}) => repo)].sort();
    return {...group, requests, replacements, missing};
}

async function readInputs(readSource, repo, base, head) {
    return Promise.all([
        readSource(repo, base, 'package.json'),
        readSource(repo, head, 'package.json'),
        readSource(repo, base, 'package-lock.json'),
        readSource(repo, head, 'package-lock.json'),
    ]).then((files) => files.map(JSON.parse));
}

function supersededLockUpdate(
    [before, after, oldLock, newLock],
    currentLock,
    {name, version},
    includeEqual = false,
) {
    const previous = lockedVersion(oldLock, name);
    const offered = lockedVersion(newLock, name);
    if (
        !previous ||
        !offered ||
        offered.split('.')[0] !== version.split('.')[0] ||
        !satisfiesStable(previous, `<${offered}`) ||
        !(
            satisfiesStable(offered, `<${version}`) ||
            (includeEqual &&
                offered === version &&
                newLock.packages[`node_modules/${name}`].integrity &&
                newLock.packages[`node_modules/${name}`].integrity ===
                    currentLock.packages[`node_modules/${name}`]?.integrity)
        ) ||
        !isDeepStrictEqual(before, after)
    )
        return false;

    const {packages: previousEntries, ...previousLock} = oldLock;
    const {packages: offeredEntries, ...offeredLock} = newLock;
    if (!isDeepStrictEqual(previousLock, offeredLock)) return false;

    const entries = new Set([...Object.keys(previousEntries), ...Object.keys(offeredEntries)]);
    return [...entries].every(
        (key) =>
            key === `node_modules/${name}` ||
            isDeepStrictEqual(previousEntries[key], offeredEntries[key]) ||
            isDeepStrictEqual(currentLock.packages[key], offeredEntries[key]),
    );
}

// A separate tooling upgrade may have to raise this dev dependency further.
// Do not consume or close that PR. It will need fresh evidence on its own base.
function requiredByOtherTool([before, after, oldLock, newLock], {name, version}, leaf = false) {
    const offered = lockedVersion(newLock, name);
    if (
        (leaf
            ? declares(before, name) ||
              declares(after, name) ||
              !oldLock.packages['node_modules/' + name]?.dev ||
              !newLock.packages['node_modules/' + name]?.dev ||
              !isDeepStrictEqual({...before, devDependencies: after.devDependencies}, after)
            : !before.devDependencies?.[name]) ||
        !SECTIONS.every((section) => before[section]?.[name] === after[section]?.[name]) ||
        !satisfiesStable(offered, `>${version}`) ||
        offered.split('.')[0] !== version.split('.')[0]
    )
        return false;
    return Object.keys(before.devDependencies || {}).some((tool) => {
        if (tool === name || !after.devDependencies?.[tool]) return false;
        const key = `node_modules/${tool}`;
        const old = oldLock.packages[key];
        const next = newLock.packages[key];
        const range = next?.dependencies?.[name];
        if (
            leaf &&
            (before.devDependencies[tool] === after.devDependencies[tool] ||
                lookup(oldLock, key, name) !== 'node_modules/' + name)
        )
            return false;
        return (
            old &&
            next &&
            satisfiesStable(next.version, `>${old.version}`) &&
            lookup(newLock, key, name) === `node_modules/${name}` &&
            satisfiesStable(version, old.dependencies?.[name]) &&
            satisfiesStable(offered, range) &&
            !satisfiesStable(version, range)
        );
    });
}

// An older parent update may also move the leaf. It remains a separate PR:
// no code, approvals or closure are inherited from it.
function compatibleParentUpdate([before, after, oldLock, newLock], {name, version}) {
    if (declares(before, name) || !isDeepStrictEqual(before, after)) return false;
    const offered = lockedVersion(newLock, name);
    if (!satisfiesStable(offered, `<${version}`) || offered.split('.')[0] !== version.split('.')[0])
        return false;
    if (!satisfiesStable(offered, `>${lockedVersion(oldLock, name)}`)) return false;
    const edges = parentEdges(newLock).get(`node_modules/${name}`);
    if (
        !edges?.every(
            ({range}) => satisfiesStable(version, range) && satisfiesStable(offered, range),
        )
    )
        return false;
    return edges.some(({parent: key}) => {
        const old = oldLock.packages[key];
        const entry = newLock.packages[key];
        const range = entry.dependencies?.[name];
        return (
            old &&
            range &&
            old.dependencies?.[name] &&
            satisfiesStable(entry.version, `>${old.version}`) &&
            !satisfiesStable(lockedVersion(oldLock, name), range)
        );
    });
}

function permitsDirectVersion(manifest, {name, version}) {
    return (
        declares(manifest, name) &&
        SECTIONS.every(
            (section) =>
                !Object.hasOwn(manifest[section] || {}, name) ||
                satisfiesStable(version, manifest[section][name]),
        )
    );
}

// A feature may already use the same direct version. Only allow a separate
// lock-only update from master. Never read the feature as a candidate source.
async function parallelFeature(repo, pr, files, values, proposed, readSource) {
    if (
        proposed.recovery ||
        proposed.retarget ||
        pr.user?.type !== 'User' ||
        !pr.user.login ||
        pr.user.login === BOT ||
        pr.base.ref !== 'master' ||
        pr.base.sha !== proposed.baseSha ||
        pr.head.repo?.full_name !== OWNER + '/' + repo ||
        !pr.head.ref ||
        /^(dependabot\/|codex\/dependency-)/.test(pr.head.ref) ||
        !Array.isArray(pr.labels) ||
        pr.labels.some(({name}) => name === HOLD_LABEL)
    )
        return false;

    const {name, version} = proposed.dependency;
    const [, manifest, , lock] = values;
    if (
        lockedVersion(lock, name) !== version ||
        !permitsDirectVersion(manifest, proposed.dependency)
    )
        return false;
    if (
        !files.some(
            ({filename, status}) => filename === 'package-lock.json' && status === 'modified',
        ) ||
        !files.some(
            ({filename, status}) =>
                ['added', 'modified', 'renamed'].includes(status) &&
                /^(src|lib|plugins|packages|extensions)\/.+\.[cm]?[jt]sx?$/.test(filename) &&
                !/(^|\/)(__tests__|tests?|fixtures|__fixtures__|dist|build)\/|\.(test|spec|d)\.[cm]?[jt]sx?$/.test(
                    filename,
                ),
        )
    )
        return false;

    const base = JSON.parse(await readSource(repo, proposed.baseSha, 'package.json'));
    return permitsDirectVersion(base, proposed.dependency);
}

async function assertNoCompetingPull(repo, name, pulls, readSource, request, pinSeed, proposed) {
    for (const pr of pulls) {
        if (
            pinSeed?.repo === repo &&
            pinSeed.number === pr.number &&
            pinSeed.sha === pr.head.sha &&
            pinSeed.baseSha === pr.base.sha &&
            pr.user?.login === 'dependabot[bot]'
        )
            continue;
        const files = await pages(`/repos/${OWNER}/${repo}/pulls/${pr.number}/files`, request);
        if (!files.some(({filename}) => ['package.json', 'package-lock.json'].includes(filename)))
            continue;
        assert.match(pr.base.sha, SHA);
        assert.match(pr.head.sha, SHA);
        const comparison = await request(
            `/repos/${OWNER}/${repo}/compare/${pr.base.sha}...${pr.head.sha}?per_page=1`,
        );
        const mergeBase = comparison.merge_base_commit?.sha;
        assert.match(mergeBase, SHA);
        const values = await readInputs(readSource, repo, mergeBase, pr.head.sha);
        if (!touchesInput(...values, name)) continue;
        if (
            proposed?.dependency?.name === name &&
            (await parallelFeature(repo, pr, files, values, proposed, readSource))
        )
            continue;

        if (
            proposed &&
            pr.user?.login === 'dependabot[bot]' &&
            pr.head.repo?.full_name === `${OWNER}/${repo}` &&
            pr.head.ref?.startsWith('dependabot/') &&
            files.every(
                ({filename, status}) =>
                    status === 'modified' &&
                    ['package.json', 'package-lock.json'].includes(filename),
            )
        ) {
            const recovery = proposed.recovery;
            // A separate tooling migration can require a newer dev-only leaf.
            // Neither consume its version nor close it as a replacement.
            if (
                recovery &&
                pr.number !== recovery.number &&
                pr.base.sha === proposed.baseSha &&
                mergeBase === proposed.baseSha &&
                pr.head.ref.startsWith('dependabot/npm_and_yarn/') &&
                files.length === 2 &&
                files.some((f) => f.filename === 'package.json') &&
                files.some((f) => f.filename === 'package-lock.json') &&
                requiredByOtherTool(values, proposed.dependency, true)
            )
                continue;
            if (recovery && files.some((file) => file.filename === 'package-lock.json')) {
                if (pr.number === recovery.number) {
                    assert.deepEqual(files.map((file) => file.filename).sort(), [
                        'package-lock.json',
                        ...(recovery.originalRange ? ['package.json'] : []),
                    ]);
                    assert.equal(pr.base.sha, recovery.baseSha, 'Conflict base advanced');
                    assert.ok(pr.head.ref.startsWith('dependabot/npm_and_yarn/'));
                    assert.equal(pr.head.sha, recovery.sha, 'Conflict source advanced');
                    assert.equal(
                        mergeBase,
                        recovery.patchBase || recovery.baseSha,
                        'Conflict base changed',
                    );
                    assert.equal(pr.draft, false);
                    const hold = await readSourceHold(repo, pr, request);
                    if (hold) assertNotHeld(proposed.dependency, [hold]);
                    assert.equal(lockedVersion(values[3], name), proposed.dependency.version);
                    continue;
                }
                if (
                    pr.head.ref.startsWith('dependabot/npm_and_yarn/') &&
                    files.length === 1 &&
                    compatibleParentUpdate(values, proposed.dependency)
                )
                    continue;
            }
            if (
                proposed.retarget &&
                pr.head.ref.startsWith('dependabot/npm_and_yarn/') &&
                requiredByOtherTool(values, proposed.dependency)
            )
                continue;
            const currentLock = JSON.parse(
                await readSource(repo, proposed.baseSha, 'package-lock.json'),
            );
            if (
                files.length === 1 &&
                files[0].filename === 'package-lock.json' &&
                supersededLockUpdate(values, currentLock, proposed.dependency)
            )
                continue;
        }

        assert.fail(`${repo}#${pr.number} already changes ${name}`);
    }
}

/** Select at most one group before npm runs, leaving ordinary candidate admission unchanged. */
async function findPreparation(groups, graph, masters, pulls, readSource, request, registry) {
    const blocked = [];
    for (const group of groups) {
        try {
            const missing = [];
            for (const repo of group.missing) {
                assert.ok(masters.has(repo), `${repo}: outside the requested repository scope`);
                const node = graph.find((item) => item.repo === repo);
                assert.equal(
                    masters.get(repo),
                    node.sha,
                    `${repo}: update metapackage submodule first`,
                );
                const lock = JSON.parse(await readSource(repo, node.sha, 'package-lock.json'));
                const recovered = group.replacements?.find(
                    (item) => item.repo === repo && item.baseSha,
                );
                assert.ok(
                    declares(node.manifest, group.dependency.name) ||
                        (Boolean(recovered) && group.transitive),
                    'Transitive recovery requires a proven conflict',
                );
                const {manifest} = preparation(
                    node.manifest,
                    lock,
                    group.dependency,
                    Boolean(group.pinSeed),
                    recovered?.originalRange,
                );
                if (manifest !== node.manifest)
                    assertUnregisteredPin(repo, group.dependency.name, registry);
                missing.push({repo, baseSha: node.sha});
            }
            const branch = preparedBranch(group.dependency);
            for (const {repo, baseSha} of missing) {
                const previous = await pages(
                    `/repos/${OWNER}/${repo}/pulls?state=all&head=${OWNER}:${encodeURIComponent(branch)}`,
                    request,
                );
                assert.equal(
                    previous.length,
                    0,
                    `${repo}: a prepared PR already exists for this target`,
                );
                await assertNoCompetingPull(
                    repo,
                    group.dependency.name,
                    pulls.get(repo),
                    readSource,
                    request,
                    group.pinSeed,
                    {
                        baseSha,
                        dependency: group.dependency,
                        retarget: group.replacements?.some((item) => !item.baseSha),
                        recovery: group.replacements?.find(
                            (item) => item.repo === repo && item.baseSha,
                        ),
                    },
                );
            }
            return {group: {...group, missing}, blocked};
        } catch (error) {
            blocked.push({dependency: group.dependency, reason: error.message});
        }
    }
    return {group: null, blocked};
}

// The trailer is bound to the verified bot commit. Never take a PR number from an editable body.
async function closeReplacedPull(item, dependency, request) {
    const prefix = `/repos/${OWNER}/${item.repo}`;
    const commit = await request(`${prefix}/git/commits/${item.sha}`);
    const match = /\n\nReplaces-Dependabot: #([1-9]\d*) ([a-f0-9]{40})$/.exec(commit.message);
    if (!match) return;
    const number = Number(match[1]);
    assert.ok(Number.isSafeInteger(number) && number !== item.number);
    const route = `${prefix}/pulls/${number}`;
    const unchanged = (pr) =>
        pr.state === 'open' &&
        !pr.draft &&
        pr.user.login === 'dependabot[bot]' &&
        pr.base.ref === 'master' &&
        pr.head.repo?.full_name === `${OWNER}/${item.repo}` &&
        pr.head.ref.startsWith('dependabot/') &&
        pr.head.sha === match[2] &&
        pr.commits === 1 &&
        !pr.labels.some(({name}) => name === 'dependency-train:hold');
    const original = await request(route);
    if (!unchanged(original)) return;
    const files = await pages(`${route}/files`, request);
    if (
        files.length !== 1 ||
        files[0].filename !== 'package-lock.json' ||
        files[0].status !== 'modified'
    )
        return;
    const read = (repo, sha, path) => fileAt(repo, sha, path, request);
    const base = (await request(`${prefix}/git/commits/${match[2]}`)).parents;
    assert.equal(base.length, 1);
    const values = await readInputs(read, item.repo, base[0].sha, match[2]);
    const merged = JSON.parse(await read(item.repo, item.commit, 'package-lock.json'));
    if (
        lockedVersion(merged, dependency.name) !== dependency.version ||
        !supersededLockUpdate(values, merged, dependency, true) ||
        !unchanged(await request(route))
    )
        return;
    const closed = await request(route, {method: 'PATCH', body: {state: 'closed'}});
    assert.ok(closed.state === 'closed' && closed.merged === false && closed.head.sha === match[2]);
    await request(`${prefix}/issues/${number}/comments`, {
        method: 'POST',
        body: {
            body: `Superseded by #${item.number} in the verified ${dependency.name}@${dependency.version} group.`,
        },
    });
}

module.exports = {
    findPreparation,
    assertNoCompetingPull,
    retargetGroup,
    recoverConflicts,
    closeReplacedPull,
};
