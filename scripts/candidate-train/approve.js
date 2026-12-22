'use strict';

const assert = require('node:assert/strict');
const {appendFileSync} = require('node:fs');
const {OWNER, SHA, github, pages, fileAt} = require('./common');
const {reviewRows, updateStatus} = require('./source-status');
const {
    BOT,
    isPreparedSource,
    assertTransitiveSource,
    alignmentBranch,
} = require('./prepare-policy');
const {
    automaticMergeAllowed,
    assertApprovalScope,
    reviewerFor,
    isReviewer,
    hasExactApproval,
} = require('./verified-automation');
const {assertSourcesNotHeld} = require('./holds');
const {baselineUnchanged, readVerifiedCandidate, verifyOpenSource} = require('./merge');
const {APP_RECONCILE_AUTHOR, reconciliationSeed} = require('./reconcile-lock');
const {readReconciledInput} = require('./reconcile-source');
const {fetchCheckRuns, fetchRequiredChecks} = require('../auto-merge');
const {groupRisk, riskWeight} = require('./risk');
const {transitiveGroup} = require('./transitive');

const CLI = `/repos/${OWNER}/cli`;

async function verifiedApproval(env, request, evidence) {
    const number = Number(env.CANDIDATE_PR);
    const checkId = Number(env.VERIFIER_CHECK_ID);
    assert.ok(Number.isSafeInteger(number) && number > 0);
    assert.ok(Number.isSafeInteger(checkId) && checkId > 0);
    assert.match(env.CANDIDATE_SHA, SHA);

    const pr = await request(`${CLI}/pulls/${number}`);
    assert.equal(pr.state, 'open', 'The CLI candidate is closed');
    assert.equal(pr.head.sha, env.CANDIDATE_SHA);
    const verified = await readVerifiedCandidate(
        number,
        request,
        env.GH_TOKEN,
        evidence.fetchCheckRuns,
    );
    assert.equal(verified.candidate.sha, env.CANDIDATE_SHA);
    assert.equal(verified.checkId, checkId, 'Internal Check was superseded');

    assert.ok(!verified.plan.cohort?.integration, 'Manual integration requires human reviews');
    assertApprovalScope(env, verified.plan);
    assert.ok(
        riskWeight(groupRisk(verified.plan.selected)) <=
            riskWeight(env.DEPENDENCY_TRAIN_MAX_RISK || 'low'),
        'The verified group exceeds the current risk ceiling',
    );

    return verified.plan;
}

async function verifyReconciliation(pr, item, plan, request) {
    const readSource = (repo, sha, file) => fileAt(repo, sha, file, request);
    const [before, after, oldLock, revisedLock, cliLock] = await Promise.all([
        readSource(item.repo, item.baseSha, 'package.json').then(JSON.parse),
        readSource(item.repo, item.sha, 'package.json').then(JSON.parse),
        readSource(item.repo, item.baseSha, 'package-lock.json').then(JSON.parse),
        readSource(item.repo, item.sha, 'package-lock.json').then(JSON.parse),
        readSource('cli', plan.cli.sha, 'package-lock.json').then(JSON.parse),
    ]);
    const {input} = await readReconciledInput(
        pr,
        before,
        after,
        oldLock,
        revisedLock,
        plan.cli,
        cliLock,
        readSource,
        request,
    );
    assert.deepEqual(input, plan.cohort.dependency, 'Reconciliation target changed');
}

async function reviewTarget(item, plan, request, token, evidence, automatic = false) {
    const route = `/repos/${OWNER}/${item.repo}/pulls/${item.number}`;
    const pr = await request(route);
    const reconcile = pr.user?.login === APP_RECONCILE_AUTHOR && reconciliationSeed(pr);
    const alignment = plan.cohort?.companions?.includes(item.repo);
    const prepared = isPreparedSource(pr);
    if (transitiveGroup(plan) && !item.alignmentInputs) {
        await assertTransitiveSource(pr, plan.cohort.dependency, request);
    } else if (alignment) {
        assert.ok(prepared, 'Unexpected alignment PR author');
        if (item.alignmentInputs) {
            const lock = JSON.parse(
                await fileAt(item.repo, item.sha, 'package-lock.json', request),
            );
            assert.equal(pr.head.ref, alignmentBranch({...item, lock}), 'Alignment branch changed');
        }
    }
    const reviewer = reviewerFor(pr);
    assert.equal(pr.head.repo?.full_name, `${OWNER}/${item.repo}`);
    assert.equal(pr.base.repo?.full_name, `${OWNER}/${item.repo}`);
    assert.equal(pr.base.ref, 'master');
    assert.equal(pr.head.sha, item.sha);
    await verifyOpenSource(item, pr, request, token, evidence);

    const files = await pages(`${route}/files`, request);
    assert.ok(
        files.length > 0 &&
            files.every(
                ({filename, status}) =>
                    ['package.json', 'package-lock.json'].includes(filename) &&
                    status === 'modified',
            ),
        'Only dependency manifests and lockfiles may be approved',
    );

    if (alignment)
        assert.deepEqual(
            files.map(({filename}) => filename),
            ['package-lock.json'],
        );
    if (reconcile) await verifyReconciliation(pr, item, plan, request);

    const result = await request('/graphql', {
        method: 'POST',
        body: {
            query: 'query($owner:String!,$repo:String!,$number:Int!){repository(owner:$owner,name:$repo){pullRequest(number:$number){headRefOid baseRefOid reviewDecision}}}',
            variables: {owner: OWNER, repo: item.repo, number: item.number},
        },
    });
    assert.ok(!result.errors?.length, 'Review state is unavailable');
    const state = result.data?.repository?.pullRequest;
    assert.equal(state?.headRefOid, item.sha);
    assert.equal(state.baseRefOid, item.baseSha);
    assert.ok(
        ['REVIEW_REQUIRED', 'APPROVED', null].includes(state.reviewDecision),
        'A reviewer requested changes or review state is unavailable',
    );

    if (prepared && reviewer !== BOT && !automatic) return {route, skippedSelfReview: true};
    return {
        route,
        reviewer,
        alreadyApproved: await hasExactApproval(route, request, reviewer, item.sha),
    };
}

async function approveVerified(
    env,
    request,
    botRequest,
    evidence = {fetchCheckRuns, fetchRequiredChecks},
    appRequest,
) {
    assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch');
    assert.equal(env.GITHUB_REPOSITORY, `${OWNER}/infra`);
    assert.equal(env.GITHUB_REF, 'refs/heads/master');
    assert.equal(env.GITHUB_ACTOR, 'diplodoc-app[bot]');
    const plan = await verifiedApproval(env, request, evidence);

    const automatic = automaticMergeAllowed(env, plan);
    if (!botRequest) {
        const sources = plan.selected.map(({repo}) => repo);
        return {
            repositories: [...new Set(['cli', 'diplodoc', ...sources])],
            sources,
            automatic,
            risk: groupRisk(plan.selected),
            trainId: plan.id,
        };
    }
    if (automatic) {
        assert.ok(appRequest, 'Missing independent App reviewer');
        await assertSourcesNotHeld(plan, plan.selected, request);
    }

    assert.equal((await botRequest('/user')).login, BOT);
    await baselineUnchanged(plan, request);
    // Check every source before writing the first review.
    for (const item of plan.selected)
        await reviewTarget(item, plan, request, env.GH_TOKEN, evidence, automatic);
    const results = [];
    for (const item of plan.selected) {
        await verifiedApproval(env, request, evidence);
        await baselineUnchanged(plan, request);
        const {route, reviewer, alreadyApproved, skippedSelfReview} = await reviewTarget(
            item,
            plan,
            request,
            env.GH_TOKEN,
            evidence,
            automatic,
        );
        if (skippedSelfReview) {
            results.push({repo: item.repo, number: item.number, sha: item.sha, skippedSelfReview});
            continue;
        }
        if (!alreadyApproved) {
            const submit = reviewer === BOT ? botRequest : appRequest;
            const review = await submit(`${route}/reviews`, {
                method: 'POST',
                body: {
                    event: 'APPROVE',
                    commit_id: item.sha,
                    body: `Automated dependency review for verified CLI #${env.CANDIDATE_PR}, Internal Check #${env.VERIFIER_CHECK_ID}.`,
                },
            });
            assert.equal(review.commit_id, item.sha);
            assert.equal(review.state, 'APPROVED');
            assert.ok(isReviewer(review.user, reviewer), 'Unexpected reviewer identity');
        }
        results.push({repo: item.repo, number: item.number, sha: item.sha, alreadyApproved});
    }
    return results;
}

// Read-only evidence for the notification consumer. The merge gate uses job outputs.
function approvalNotice({trainId, risk, automatic}, env) {
    const data = {
        schema: 1,
        candidateNumber: Number(env.CANDIDATE_PR),
        candidateSha: env.CANDIDATE_SHA,
        checkId: Number(env.VERIFIER_CHECK_ID),
        trainId,
        risk,
        automatic,
    };
    return `::notice file=scripts/candidate-train/approve.js,title=Dependency train approval::${JSON.stringify(data)}`;
}

async function main(mode, env) {
    assert.ok(['inventory', 'apply'].includes(mode));
    if (mode === 'apply') assert.ok(env.TRAIN_APPROVER_TOKEN, 'Approver credential is required');
    const request = (route, options) => github(route, {token: env.GH_TOKEN, ...options});
    const botRequest =
        mode === 'apply'
            ? (route, options) => github(route, {token: env.TRAIN_APPROVER_TOKEN, ...options})
            : undefined;
    if (env.TRAIN_APP_REVIEW_TOKEN) {
        assert.equal(
            `${env.TRAIN_APP_REVIEW_SLUG}[bot]`,
            APP_RECONCILE_AUTHOR,
            'Unexpected App reviewer',
        );
    }
    const appRequest = env.TRAIN_APP_REVIEW_TOKEN
        ? (route, options) => github(route, {token: env.TRAIN_APP_REVIEW_TOKEN, ...options})
        : undefined;
    const result = await approveVerified(env, request, botRequest, undefined, appRequest);
    if (botRequest) {
        try {
            const plan = await verifiedApproval(env, request, {
                fetchCheckRuns,
                fetchRequiredChecks,
            });
            await updateStatus(
                {
                    phase: 'Approval',
                    number: Number(env.CANDIDATE_PR),
                    sha: env.CANDIDATE_SHA,
                    trainId: plan.id,
                    rows: await reviewRows(plan.selected, request),
                },
                botRequest,
                env,
            );
        } catch {
            console.warn(
                '::warning::Could not refresh the CLI candidate description after approval',
            );
        }
        appendFileSync(
            env.GITHUB_STEP_SUMMARY,
            result
                .map(
                    ({repo, number, sha, alreadyApproved, skippedSelfReview}) =>
                        `- ${repo}#${number} @ \`${sha}\`: ${skippedSelfReview ? 'self-review skipped' : alreadyApproved ? 'already approved' : 'approved'}\n`,
                )
                .join(''),
        );
    } else {
        console.log(approvalNotice(result, env));
        appendFileSync(
            env.GITHUB_OUTPUT,
            [
                `repositories=${result.repositories.join(',')}`,
                `sources=${result.sources.join(',')}`,
                `automatic=${result.automatic}`,
                `train-id=${result.trainId}`,
            ].join('\n') + '\n',
        );
    }
}

if (require.main === module) {
    main(process.argv[2], process.env).catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
    });
}

module.exports = {approvalNotice, approveVerified, reviewTarget};
