'use strict';

const assert = require('node:assert/strict');
const {OWNER, SHA, pages} = require('./common');
const {assertPreparedCI, hasAppGroupCI} = require('./prepare-ci');
const {
    preparedBranch,
    preparation,
    assertUnregisteredPin,
    touchesInput,
} = require('./prepare-policy');

async function readInputs(readSource, repo, base, head) {
    return Promise.all([
        readSource(repo, base, 'package.json'),
        readSource(repo, head, 'package.json'),
        readSource(repo, base, 'package-lock.json'),
        readSource(repo, head, 'package-lock.json'),
    ]).then((files) => files.map(JSON.parse));
}

async function assertNoCompetingPull(repo, name, pulls, readSource, request, pinSeed) {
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
        assert.ok(!touchesInput(...values, name), `${repo}#${pr.number} already changes ${name}`);
    }
}

/** Select at most one group before npm runs, leaving ordinary candidate admission unchanged. */
async function findPreparation(
    groups,
    graph,
    masters,
    pulls,
    readSource,
    request,
    registry,
    {allowLegacyReplacement = false} = {},
) {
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
                if (previous.length) {
                    assert.ok(
                        allowLegacyReplacement &&
                            previous.length === 1 &&
                            previous[0].state === 'closed' &&
                            !previous[0].merged_at &&
                            previous[0].user?.login === 'diplodoc-bot' &&
                            hasAppGroupCI(await assertPreparedCI(repo, baseSha, request)),
                        `${repo}: a prepared PR already exists for this target`,
                    );
                }
                const appBranch = preparedBranch(group.dependency, true);
                const appPrevious = await pages(
                    `/repos/${OWNER}/${repo}/pulls?state=all&head=${OWNER}:${encodeURIComponent(appBranch)}`,
                    request,
                );
                assert.equal(
                    appPrevious.length,
                    0,
                    `${repo}: an App PR already exists for this target`,
                );
                await assertNoCompetingPull(
                    repo,
                    group.dependency.name,
                    pulls.get(repo),
                    readSource,
                    request,
                    group.pinSeed,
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
