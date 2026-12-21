'use strict';

const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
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

// Read only this public workflow's logs. Never propagate gh errors (they may
// contain signed download URLs) or pass a write credential to the subprocess.
async function readComponentLog(id) {
    const token = process.env.TRAIN_COMPONENT_LOG_TOKEN;
    if (!token || !Number.isSafeInteger(id) || id < 1) return '';
    const {stdout} = await promisify(execFile)(
        'gh',
        [
            'api',
            '--hostname',
            'github.com',
            '/repos/diplodoc-platform/components/actions/jobs/' + id + '/logs',
        ],
        {
            env: {PATH: process.env.PATH, HOME: process.env.HOME, GH_TOKEN: token},
            timeout: 30000,
            maxBuffer: 8 * 1024 * 1024,
        },
    );
    return stdout;
}

function corpusFailure(log, step) {
    const lines = log.split(/\r?\n/);
    const message =
        "TypeError: Cannot read properties of undefined (reading 'ReactCurrentBatchConfig')";
    const errors = lines.filter((line) => /^\S+ \w*Error: /.test(line));
    if (errors.length !== 1 || !errors[0].endsWith(' ' + message)) return;
    const time = Date.parse(errors[0].split(' ')[0]);
    if (
        !(
            time >= Date.parse(step.started_at) - 1000 &&
            time <= Date.parse(step.completed_at) + 1000
        )
    )
        return;
    const i = lines.indexOf(errors[0]);
    const frames = lines
        .slice(i + 1, i + 3)
        .map((line) => line.replace(/^\S+\s+at /, ''))
        .join('\n');
    if (
        /^\d+ \(\/home\/runner\/work\/components\/components\/metapackage\/packages\/client\/build\/server\/react\.js:\d+:\d+\)\n__webpack_require__ \(\/home\/runner\/work\/components\/components\/metapackage\/packages\/client\/build\/server\/app\.js:\d+:\d+\)$/.test(
            frames,
        )
    )
        return frames;
}

async function sameCorpusFailure(item, stages, run, readLog) {
    if (
        item.prepared ||
        item.repo !== 'components' ||
        stages.some(
            (job) =>
                job.run_id !== run.id ||
                job.run_attempt !== run.run_attempt ||
                !Number.isSafeInteger(job.id),
        ) ||
        new Set(stages.map((job) => job.id)).size !== 4
    )
        return false;
    const [prepare, reference, candidate, comparison] = stages;
    if (
        prepare.conclusion !== 'success' ||
        !failedOnlyAt(comparison, 'Require complete builds') ||
        !failedOnlyAt(reference, 'Build reference HTML and Markdown corpus') ||
        !failedOnlyAt(candidate, 'Build candidate HTML and Markdown corpus') ||
        !exactStep(reference, 'Build base testpack dependency graph', 'success') ||
        !exactStep(candidate, 'Build candidate testpack dependency graph', 'success') ||
        !exactStep(candidate, 'Run standalone candidate checks', 'success')
    )
        return false;
    try {
        const [left, right] = await Promise.all(
            [reference, candidate].map(async (job) =>
                corpusFailure(
                    await readLog(job.id),
                    job.steps.find((step) => step.conclusion === 'failure'),
                ),
            ),
        );
        return Boolean(left && left === right);
    } catch {
        return false;
    }
}

// A failed comparison may authorize one rebase, never a build or merge.
async function canRefreshFailedProfile(
    item,
    metapackageSha,
    checks,
    request,
    readLog = readComponentLog,
) {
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
        const matched = [];
        const valid = [PREPARE, ...PRODUCERS, COMPARISON].every((name) => {
            const jobs = stages.filter((job) => job.name === name);
            const [job] = jobs;
            if (jobs.length !== 1 || job.head_sha !== item.sha || job.status !== 'completed')
                return false;
            if (name === COMPARISON && !check.details_url.endsWith(`/job/${job.id}`)) return false;
            matched.push(job);
            return true;
        });
        if (!valid) return false;
        if (matched[1].conclusion === 'failure' && matched[2].conclusion === 'failure')
            return sameCorpusFailure(item, matched, run, readLog);
        return matched.every((job) => {
            const {name} = job;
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
