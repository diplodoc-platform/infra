'use strict';

const assert = require('node:assert/strict');
const {appendFileSync} = require('node:fs');
const {setTimeout: delay} = require('node:timers/promises');
const {OWNER, SHA, github} = require('./common');
const {validateDependencyTargets, parseCohort} = require('./cohort');
const {assertRiskProfile} = require('./risk');
const {needsDeepProfile, deepProfileRun, requireDeepProfile} = require('./deep-profile');
const {fetchCheckRuns, fetchRequiredChecks, latestRequiredRun} = require('../auto-merge');

const {retrySourceJob} = require('../workflows/retry-macos-jobs');
const {githubRequest} = require('../github-request');

// Only the trusted Morning wait steps receive this repository-scoped Actions token.
// Keep it out of child processes (including npm invoked by reconciliation).
const retryToken =
    process.env.GITHUB_WORKFLOW_REF ===
        'diplodoc-platform/infra/.github/workflows/dependency-candidate-train.yml@refs/heads/master' &&
    process.env.GITHUB_REPOSITORY === OWNER + '/infra' &&
    process.env.GITHUB_REF === 'refs/heads/master' &&
    process.env.TRAIN_MACOS_RETRY_TOKEN;
delete process.env.TRAIN_MACOS_RETRY_TOKEN;

async function requestRetry(path) {
    const response = await githubRequest(retryToken, 'POST', path);
    if (!response.ok) throw new Error('macOS retry rejected: HTTP ' + response.status);
}

const WAIT_MS = 40 * 60_000;
const POLL_MS = 60_000;

function sourceReferences(sources) {
    return sources
        .map(({repo, number, sha, baseSha}) => ({repo, number, sha, baseSha}))
        .sort((a, b) => a.repo.localeCompare(b.repo));
}

function writeRefreshReceipt(plan, sources, env) {
    if (!sources?.length || env.DEPENDENCY_TRAIN_INLINE_REFRESH !== 'true') return;
    const previous = sourceReferences(plan.previousSources || plan.group.sources || []);
    const receipt = {
        toolSha: plan.toolSha,
        dependency: plan.group.dependency,
        baseline: plan.group.baseline || [],
        ...(plan.cliSha
            ? {
                  cliSha: plan.cliSha,
                  metapackageSha: plan.metapackageSha,
                  ...(sources.length === previous.length ? {previousSources: previous} : {}),
              }
            : {}),
        sources: sources
            .map(({repo, number, sha, baseSha, risk, profile}) => ({
                repo,
                number,
                sha,
                baseSha,
                risk,
                profile,
            }))
            .sort((a, b) => a.repo.localeCompare(b.repo)),
    };
    appendFileSync(env.GITHUB_OUTPUT, `receipt=${JSON.stringify(receipt)}\n`);
}

function readRefreshReceipt(env) {
    if (!env.DEPENDENCY_TRAIN_REFRESH_RECEIPT) return null;
    assert.equal(env.GITHUB_REPOSITORY, `${OWNER}/infra`);
    assert.equal(env.GITHUB_REF, 'refs/heads/master');
    assert.equal(env.DEPENDENCY_TRAIN_SELECTION_MODE, 'cohort');
    assert.ok(!env.DEPENDENCY_TRAIN_COHORT_PRS?.trim());
    assert.ok(!env.DEPENDENCY_TRAIN_COHORT_DEPENDENCY?.trim());
    assert.equal(Number(env.DEPENDENCY_TRAIN_PR_NUMBER || 0), 0);
    assert.equal(Number(env.DEPENDENCY_TRAIN_WAVE || 1), 1);
    const receipt = JSON.parse(env.DEPENDENCY_TRAIN_REFRESH_RECEIPT);
    assert.match(receipt.toolSha, SHA);
    assert.equal(receipt.toolSha, env.GITHUB_SHA);
    validateDependencyTargets(receipt.dependency);
    const requests = receipt.sources.map(({repo, number}) => ({repo, number}));
    assert.deepEqual(
        requests,
        parseCohort(requests.map(({repo, number}) => `${repo}#${number}`).join(',')),
    );
    for (const item of receipt.sources) {
        assert.match(item.sha, SHA);
        assert.match(item.baseSha, SHA);
        assertRiskProfile(item.risk, item.profile);
    }
    assert.ok(Array.isArray(receipt.baseline));
    if (receipt.cliSha) {
        assert.match(receipt.cliSha, SHA);
        assert.match(receipt.metapackageSha, SHA);
    }
    if (receipt.previousSources) {
        assert.ok(receipt.cliSha);
        assert.deepEqual(receipt.previousSources, sourceReferences(receipt.previousSources));
        assert.deepEqual(
            receipt.previousSources.map(({repo}) => repo),
            requests.map(({repo}) => repo),
        );
        for (const {number, sha, baseSha} of receipt.previousSources) {
            assert.ok(Number.isSafeInteger(number) && number > 0);
            assert.match(sha, SHA);
            assert.match(baseSha, SHA);
        }
    }
    return {...receipt, requests};
}

function pendingCheck(run, name, source) {
    if (run?.status !== 'completed') return `${source}: ${name} (${run?.status || 'waiting'})`;
    assert.equal(run.conclusion, 'success', `${source}: ${name} ended with ${run.conclusion}`);
    return null;
}

async function sourceChecks(item, request, token, evidence) {
    const {repo, number, sha, baseSha} = item;
    const source = `${repo}#${number} @ ${sha}`;
    const prefix = `/repos/${OWNER}/${repo}`;
    const [pr, master, required] = await Promise.all([
        request(`${prefix}/pulls/${number}`),
        request(`${prefix}/branches/master`),
        evidence.fetchRequiredChecks(token, OWNER, repo, 'master'),
    ]);
    assert.ok(
        pr.number === number && pr.state === 'open' && pr.draft === false,
        `${source}: PR is no longer open for CI`,
    );
    assert.equal(pr.head.repo?.full_name, `${OWNER}/${repo}`);
    assert.equal(pr.base.repo?.full_name, `${OWNER}/${repo}`);
    assert.equal(pr.base.ref, 'master');
    assert.equal(pr.head.sha, sha, `${source}: source head changed while waiting for CI`);
    assert.equal(pr.base.sha, baseSha, `${source}: source base changed while waiting for CI`);
    assert.equal(master.commit.sha, baseSha, `${source}: master changed while waiting for CI`);
    assert.ok(required.length, `${source}: required checks are unavailable`);
    return {item, source, required};
}

async function pendingSourceChecks({item, source, required}, request, token, evidence, recover) {
    const {repo, sha} = item;
    const checks = await evidence.fetchCheckRuns(token, OWNER, repo, sha);
    const pending = [];
    for (const check of required) {
        const run = latestRequiredRun(checks.check_runs, check, sha, {allowUnboundPublisher: true});
        if (run?.conclusion === 'cancelled' && (await recover(item, run))) {
            pending.push(`${source}: ${check.context} (waiting for macOS retry)`);
            continue;
        }
        const status = pendingCheck(run, check.context, source);
        if (status) pending.push(status);
    }
    if (needsDeepProfile(item)) {
        const deep = pendingCheck(deepProfileRun(item, checks), item.profile, source);
        if (deep) pending.push(deep);
        else await requireDeepProfile(item, checks, request);
    }
    return pending;
}

async function waitForRefreshedGroup(
    receipt,
    request,
    token,
    {
        evidence = {fetchCheckRuns, fetchRequiredChecks},
        sleep = delay,
        now = Date.now,
        report = console.log,
        timeout = WAIT_MS,
        retry = retryToken ? requestRetry : undefined,
    } = {},
) {
    const deadline = now() + timeout;
    let sources = await Promise.all(
        receipt.sources.map((item) => sourceChecks(item, request, token, evidence)),
    );
    const retried = new Set();
    async function recover(item, run) {
        if (retried.has(run.id)) return true;
        if (!retry || now() >= deadline) return false;
        const result = await retrySourceJob(item, run, request, retry);
        if (!result) return false;
        if (!result.waiting) {
            retried.add(run.id);
            report(
                `${item.repo}#${item.number}: ${result.requested ? 'requested' : 'observed'} macOS retry for job ${run.id}, attempt ${result.attempt}`,
            );
        }
        return true;
    }
    let previous = '';
    while (sources.length) {
        const statuses = await Promise.all(
            sources.map((source) => pendingSourceChecks(source, request, token, evidence, recover)),
        );
        sources = sources.filter((_, index) => statuses[index].length);
        if (!sources.length) {
            if (retried.size)
                await Promise.all(
                    receipt.sources.map((item) => sourceChecks(item, request, token, evidence)),
                );
            return;
        }

        const message = statuses.flat().join('\n');
        const remaining = deadline - now();
        assert.ok(remaining > 0, `Timed out waiting for refreshed source CI:\n${message}`);
        if (message !== previous) report(message);
        previous = message;
        await sleep(Math.min(POLL_MS, remaining));
    }
}

if (require.main === module) {
    const receipt = readRefreshReceipt(process.env);
    assert.ok(receipt?.sources.length, 'Missing Morning source receipt');
    waitForRefreshedGroup(receipt, github, process.env.GH_TOKEN).catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
    });
}

module.exports = {sourceReferences, writeRefreshReceipt, readRefreshReceipt, waitForRefreshedGroup};
