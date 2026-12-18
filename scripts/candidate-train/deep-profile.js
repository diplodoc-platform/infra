'use strict';

const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {pages, SHA} = require('./common');
const {DEEP_PROFILES} = require('../dependency-verification-profiles');

const COMPARISON = 'Run Selected Deep Profile / Trusted comparison (never executes package code)';
const ACTIONS_APP = 15368;
const PREPARE = 'Run Selected Deep Profile / Resolve immutable inputs (no package code)';
const REFERENCE = 'Run Selected Deep Profile / Build reference on an isolated runner';
const CANDIDATE = 'Run Selected Deep Profile / Build candidate on an isolated runner';
const PRODUCERS = [REFERENCE, CANDIDATE];
const WORKFLOWS = [
    '.github/workflows/dependency-deep-verification.yml',
    '.github/workflows/dependency-risk-assessment.yml',
];
const TESTPACK = 'diplodoc-platform/testpack/.github/workflows/downstream-check.yml@master';

function needsDeepProfile(item) {
    return item.risk !== 'low' && DEEP_PROFILES.includes(item.profile);
}

function deepProfileRun(item, checks) {
    return checks.check_runs
        .filter(
            (run) =>
                run.name === COMPARISON && run.app?.id === ACTIONS_APP && run.head_sha === item.sha,
        )
        .sort((a, b) => b.id - a.id)[0];
}

function requiredComparison(item) {
    return `${item.repo}#${item.number}: required ${item.profile} comparison is not green on the exact head`;
}

async function verifiedRun(item, check, request) {
    const prefix = `/repos/diplodoc-platform/${item.repo}/actions/runs/`;
    const failure = requiredComparison(item);
    const detailsPrefix = `https://github.com/diplodoc-platform/${item.repo}/actions/runs/`;
    assert.ok(check.details_url?.startsWith(detailsPrefix), failure);
    const match = /^(\d+)\/job\/\d+$/.exec(check.details_url.slice(detailsPrefix.length));
    assert.ok(match, failure);

    const [, id] = match;
    const run = await request(prefix + id);
    assert.ok(
        String(run.id) === id &&
            run.event === 'pull_request' &&
            run.head_sha === item.sha &&
            run.check_suite_id === check.check_suite?.id &&
            WORKFLOWS.includes(run.path) &&
            Number.isSafeInteger(run.run_attempt) &&
            run.run_attempt > 0 &&
            run.referenced_workflows?.some(
                (workflow) => workflow.path === TESTPACK && /^[a-f0-9]{40}$/.test(workflow.sha),
            ),
        failure,
    );

    return {prefix, id, run};
}

async function requireDeepProfile(item, checks, request) {
    if (!needsDeepProfile(item)) return;

    const check = deepProfileRun(item, checks);
    const failure = requiredComparison(item);
    assert.ok(check?.status === 'completed' && check.conclusion === 'success', failure);
    const {prefix, id, run} = await verifiedRun(item, check, request);
    const name = `dependency-comparison-${id}-${run.run_attempt}-${item.repo}-${item.sha}-${item.profile}`;
    const result = await request(`${prefix}${id}/artifacts?name=${encodeURIComponent(name)}`);
    assert.ok(
        result.artifacts?.some((artifact) => artifact.name === name && artifact.expired === false),
        failure,
    );
}

function baselineMismatchName(item, run, metapackageSha) {
    const identity = [
        item.repo,
        item.number,
        item.profile,
        item.sha,
        item.baseSha,
        item.refreshTo,
        metapackageSha,
    ];
    const digest = createHash('sha256').update(JSON.stringify(identity)).digest('hex');
    return `dependency-baseline-mismatch-${run.id}-${run.run_attempt}-${digest}`;
}

const exactStep = (job, name, conclusion) =>
    job.steps.filter((step) => step.name === name).length === 1 &&
    job.steps.some(
        (step) =>
            step.name === name && step.status === 'completed' && step.conclusion === conclusion,
    );

function failedOnlyAt(job, name) {
    return (
        job.conclusion === 'failure' &&
        Array.isArray(job.steps) &&
        job.steps.every(
            (step) => step.name === name || ['success', 'skipped'].includes(step.conclusion),
        ) &&
        exactStep(job, name, 'failure')
    );
}

// A newer master may fix tests shipped by the changed package. Neither build
// infrastructure errors nor unrelated test failures qualify for this retry.
function matchesWorkspaceFailure(job, run) {
    if (job.run_id !== run.id || job.run_attempt !== run.run_attempt) return false;
    if (job.name === CANDIDATE)
        return (
            failedOnlyAt(job, 'Run changed package tests in metapackage context') &&
            exactStep(job, 'Run standalone candidate checks', 'success') &&
            exactStep(job, 'Build candidate testpack dependency graph', 'success')
        );
    if (job.name === COMPARISON) return failedOnlyAt(job, 'Require complete builds');
    return job.conclusion === 'success';
}

// A failed comparison may authorize one rebase, never a build or merge.
async function canRefreshFailedProfile(item, metapackageSha, checks, request) {
    if (
        !needsDeepProfile(item) ||
        !SHA.test(item.refreshTo || '') ||
        item.baseSha === item.refreshTo
    )
        return false;

    const check = deepProfileRun(item, checks);
    if (check?.status !== 'completed' || check.conclusion !== 'failure') return false;
    const {prefix, id, run} = await verifiedRun(item, check, request);
    if (run.status !== 'completed' || run.conclusion !== 'failure') return false;

    const stages = await pages(`${prefix}${id}/attempts/${run.run_attempt}/jobs`, async (route) => {
        const response = await request(route);
        return response.jobs;
    });
    const prepare = stages.filter((job) => job.name === PREPARE);
    if (prepare.length === 1 && prepare[0].conclusion === 'success') {
        return [PREPARE, ...PRODUCERS, COMPARISON].every((name) => {
            const jobs = stages.filter((job) => job.name === name);
            const [job] = jobs;
            if (jobs.length !== 1 || job.head_sha !== item.sha || job.status !== 'completed')
                return false;
            if (name === COMPARISON && !check.details_url.endsWith(`/job/${job.id}`)) return false;
            if (item.prepared) return matchesWorkspaceFailure(job, run);
            return job.conclusion === (name === COMPARISON ? 'failure' : 'success');
        });
    }
    if (item.prepared) return false;

    const artifactName = baselineMismatchName(item, run, metapackageSha);
    const result = await request(
        `${prefix}${id}/artifacts?name=${encodeURIComponent(artifactName)}`,
    );
    if (result.artifacts?.length !== 1) return false;
    const [artifact] = result.artifacts;
    if (artifact.name !== artifactName || artifact.expired !== false) return false;
    return (
        prepare.length === 1 &&
        prepare[0].head_sha === item.sha &&
        prepare[0].conclusion === 'failure' &&
        Array.isArray(prepare[0].steps) &&
        exactStep(prepare[0], 'Resolve package metadata and verify candidate SHA', 'success') &&
        exactStep(prepare[0], 'Upload verified baseline mismatch', 'success') &&
        exactStep(prepare[0], 'Stop for verified baseline mismatch', 'failure') &&
        PRODUCERS.every((name) =>
            stages.some(
                (job) =>
                    job.name === name && job.head_sha === item.sha && job.conclusion === 'skipped',
            ),
        )
    );
}

module.exports = {requireDeepProfile, needsDeepProfile, deepProfileRun, canRefreshFailedProfile};
