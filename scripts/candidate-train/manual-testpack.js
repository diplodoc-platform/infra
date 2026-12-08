'use strict';

const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {OWNER, SHA, pages} = require('./common');
const {needsDeepProfile} = require('./deep-profile');

const REPOSITORY = `${OWNER}/testpack`;
const RUNS = `/repos/${REPOSITORY}/actions/runs`;
const WORKFLOW = '.github/workflows/downstream-check.yml';

function parseManualTestpackRuns(value, sources) {
    const runs = new Map();
    if (!value?.trim()) return runs;

    for (const entry of value.split(',')) {
        const match = /^([a-z0-9][a-z0-9-]*)#([1-9][0-9]*)$/.exec(entry.trim());
        assert.ok(match, 'Use comma-separated repo#TestpackRun identities');
        const [, repo, rawId] = match;
        const id = Number(rawId);
        assert.ok(Number.isSafeInteger(id), 'Invalid Testpack run ID');
        assert.ok(
            sources.some((source) => source.repo === repo),
            `${repo}: not in this cohort`,
        );
        assert.ok(!runs.has(repo), `${repo}: repeated Testpack run`);
        runs.set(repo, id);
    }

    assert.equal(new Set(runs.values()).size, runs.size, 'Testpack runs may not be shared');
    return runs;
}

async function verifyManualTestpack(item, pr, metapackageSha, runRef, request) {
    const failure = `${item.repo}#${item.number}: manual Testpack run ${runRef.id} does not prove this exact deep comparison`;
    assert.ok(
        needsDeepProfile(item) && pr.user?.login && pr.user.login !== 'dependabot[bot]',
        failure,
    );
    const route = `${RUNS}/${runRef.id}`;
    const [run, tree] = await Promise.all([
        request(route),
        request(`/repos/${OWNER}/diplodoc/git/trees/${metapackageSha}?recursive=1`),
    ]);
    const tool = tree.tree?.find(({path, type}) => path === 'devops/testpack' && type === 'commit');
    const attempt = run.run_attempt;
    assert.ok(
        tree.truncated === false &&
            SHA.test(tool?.sha || '') &&
            run.id === runRef.id &&
            run.repository?.full_name === REPOSITORY &&
            run.head_repository?.full_name === REPOSITORY &&
            run.head_branch === 'master' &&
            run.head_sha === tool.sha &&
            run.path === WORKFLOW &&
            run.event === 'workflow_dispatch' &&
            run.status === 'completed' &&
            run.conclusion === 'success' &&
            Number.isSafeInteger(attempt) &&
            attempt > 0 &&
            (runRef.attempt === undefined || runRef.attempt === attempt),
        failure,
    );

    const identity = [item.repo, item.number, item.profile, item.sha, item.baseSha, metapackageSha];
    const digest = createHash('sha256').update(JSON.stringify(identity)).digest('hex');
    const comparison = `Trusted manual comparison ${runRef.id}-${attempt}-${digest}`;
    const archive = `dependency-comparison-${runRef.id}-${attempt}-${item.repo}-${item.sha}-${item.profile}`;
    const [jobs, artifacts] = await Promise.all([
        pages(`${route}/attempts/${attempt}/jobs`, async (url) => (await request(url)).jobs),
        request(`${route}/artifacts?name=${encodeURIComponent(archive)}`),
    ]);
    const expectedJobs = [
        'Resolve immutable inputs (no package code)',
        'Build reference on an isolated runner',
        'Build candidate on an isolated runner',
        comparison,
    ];
    assert.ok(
        expectedJobs.every((name) => {
            const matching = jobs.filter((job) => job.name === name);
            return (
                matching.length === 1 &&
                matching[0].head_sha === tool.sha &&
                matching[0].conclusion === 'success'
            );
        }) &&
            artifacts.artifacts?.length === 1 &&
            artifacts.artifacts[0].name === archive &&
            artifacts.artifacts[0].expired === false,
        failure,
    );
    return {id: run.id, attempt};
}

module.exports = {parseManualTestpackRuns, verifyManualTestpack};
