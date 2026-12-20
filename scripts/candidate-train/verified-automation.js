'use strict';

const assert = require('node:assert/strict');
const {OWNER, pages} = require('./common');
const {approvalRepositories} = require('./approval-scope');
const {groupRisk, riskWeight} = require('./risk');
const {BOT, isPreparedSource} = require('./prepare-policy');
const {
    APP_RECONCILE_AUTHOR,
    APP_RECONCILE_AUTHOR_ID,
    reconciliationSeed,
} = require('./reconcile-lock');

function automaticMergeAllowed(env, plan) {
    if (plan.cohort?.integration) return false;
    if (env.DEPENDENCY_TRAIN_AUTOMERGE_ENABLED !== 'true') return false;
    const risk = riskWeight(groupRisk(plan.selected));
    return (
        risk <= riskWeight(env.DEPENDENCY_TRAIN_AUTOMERGE_MAX_RISK || 'low') &&
        risk <= riskWeight(env.DEPENDENCY_TRAIN_MAX_RISK || 'low')
    );
}

function assertApprovalScope(env, plan) {
    const scope = env.DEPENDENCY_TRAIN_BOT_APPROVAL_REPOSITORIES;
    assert.ok(scope?.trim(), 'Configure a pilot repository list or all');
    const allowed = approvalRepositories(scope, plan.graph);
    assert.ok(
        plan.selected.every(({repo}) => allowed.has(repo)),
        'The verified group is outside the bot approval pilot',
    );
}

function authorizeAutomaticMerge(env, {plan, candidate, checkId, verdict}) {
    assert.equal(env.GITHUB_REPOSITORY, `${OWNER}/infra`);
    assert.equal(env.GITHUB_REF, 'refs/heads/master');
    assert.equal(env.GITHUB_ACTOR, APP_RECONCILE_AUTHOR);
    assert.equal(
        env.GITHUB_WORKFLOW_REF,
        `${OWNER}/infra/.github/workflows/approve-verified-dependabot.yml@refs/heads/master`,
    );
    assert.equal(env.REQUEST_ACTION, 'merge');
    assert.ok(!env.REQUEST_CHECK_ID, 'Automatic merges cannot use operator receipts');
    assert.equal(verdict.evidence.documents, true);
    assert.equal(env.AUTOMATIC_CANDIDATE_SHA, candidate.sha, 'Approved candidate changed');
    assert.equal(env.AUTOMATIC_CHECK_ID, String(checkId), 'Approved Internal Check was superseded');
    assert.equal(env.CONFIRM_TRAIN_ID, plan.id, 'Approved train changed');
    assertApprovalScope(env, plan);
    assert.ok(automaticMergeAllowed(env, plan), 'Automatic merge disabled or above risk ceiling');
    return {automatic: true, login: env.GITHUB_ACTOR};
}

function reviewerFor(pr) {
    // Existing bot-authored groups still require the independent App review.
    if (isPreparedSource(pr)) return pr.user.login === BOT ? APP_RECONCILE_AUTHOR : BOT;
    assert.ok(
        (pr.user?.login === APP_RECONCILE_AUTHOR && reconciliationSeed(pr)) ||
            (pr.user?.login === 'dependabot[bot]' && pr.head.ref.startsWith('dependabot/')),
        'Expected a verified prepared PR, native Dependabot PR or trusted App reconciliation PR',
    );
    return BOT;
}

function isReviewer(user, reviewer) {
    return (
        user?.login === reviewer &&
        (reviewer !== APP_RECONCILE_AUTHOR || user.id === APP_RECONCILE_AUTHOR_ID)
    );
}

async function hasExactApproval(route, request, reviewer, sha) {
    const reviews = await pages(`${route}/reviews`, request);
    const previous = reviews
        .filter(
            ({user, state}) =>
                isReviewer(user, reviewer) &&
                ['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(state),
        )
        .at(-1);
    return previous?.state === 'APPROVED' && previous.commit_id === sha;
}

module.exports = {
    automaticMergeAllowed,
    assertApprovalScope,
    authorizeAutomaticMerge,
    reviewerFor,
    isReviewer,
    hasExactApproval,
};
