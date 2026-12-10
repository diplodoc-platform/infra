'use strict';

const assert = require('node:assert/strict');
const {isDeepStrictEqual} = require('node:util');
const {OWNER, SHA, pages} = require('./common');
const {
    preparedBranch,
    preparation,
    assertUnregisteredPin,
    lockedVersion,
    touchesInput,
} = require('./prepare-policy');
const {satisfiesStable} = require('./peer-range');

async function readInputs(readSource, repo, base, head) {
    return Promise.all([
        readSource(repo, base, 'package.json'),
        readSource(repo, head, 'package.json'),
        readSource(repo, base, 'package-lock.json'),
        readSource(repo, head, 'package-lock.json'),
    ]).then((files) => files.map(JSON.parse));
}

function supersededLockUpdate([before, after, oldLock, newLock], currentLock, {name, version}) {
    const previous = lockedVersion(oldLock, name);
    const offered = lockedVersion(newLock, name);
    if (
        !previous ||
        !offered ||
        offered.split('.')[0] !== version.split('.')[0] ||
        !satisfiesStable(previous, `<${offered}`) ||
        !satisfiesStable(offered, `<${version}`) ||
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
            proposed &&
            pr.user?.login === 'dependabot[bot]' &&
            pr.head.repo?.full_name === `${OWNER}/${repo}` &&
            pr.head.ref?.startsWith('dependabot/') &&
            files.length === 1 &&
            files[0].filename === 'package-lock.json' &&
            files[0].status === 'modified'
        ) {
            const currentLock = JSON.parse(
                await readSource(repo, proposed.baseSha, 'package-lock.json'),
            );
            if (supersededLockUpdate(values, currentLock, proposed.dependency)) continue;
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
                const node = graph.find((item) => item.repo === repo);
                assert.equal(
                    masters.get(repo),
                    node.sha,
                    `${repo}: update metapackage submodule first`,
                );
                const lock = JSON.parse(await readSource(repo, node.sha, 'package-lock.json'));
                const {manifest} = preparation(
                    node.manifest,
                    lock,
                    group.dependency,
                    Boolean(group.pinSeed),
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
                    {baseSha, dependency: group.dependency},
                );
            }
            return {group: {...group, missing}, blocked};
        } catch (error) {
            blocked.push({dependency: group.dependency, reason: error.message});
        }
    }
    return {group: null, blocked};
}

module.exports = {findPreparation, assertNoCompetingPull};
