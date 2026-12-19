'use strict';

const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {OWNER, SHA} = require('./common');
const {needsDeepProfile} = require('./deep-profile');

const WORKFLOW_TREES = require('../reviewed-workflow-trees.json');

const lockWorkflowPath = '.github/workflows/package-lock.yml';
const deepWorkflowPath = '.github/workflows/dependency-risk-assessment.yml';

// The previous lock caller accepts only reconciliation branches from the App.
const reconciliationOnly = '55d2eed9b37f3da06e8ab795d648de4869e2d026';

function hasWorkflow(tree, file, previous) {
    const workflow = tree?.find(({path}) => path === file);
    const template = readFileSync(join(__dirname, '../../scaffolding', file));
    const blob = createHash('sha1')
        .update(`blob ${template.length}\0`)
        .update(template)
        .digest('hex');
    return (
        workflow?.mode === '100644' &&
        workflow.type === 'blob' &&
        (workflow.sha === blob || (previous !== undefined && workflow.sha === previous))
    );
}

async function hasAppReconciliationCI(repo, sha, request) {
    return hasWorkflow(
        await assertPreparedCI(repo, sha, request),
        lockWorkflowPath,
        reconciliationOnly,
    );
}

function assertPreparedDeepCI(repo, tree) {
    assert.ok(
        hasWorkflow(tree, deepWorkflowPath),
        `${repo}: distribute the reviewed deep verification caller first`,
    );
}

function assertAppLockCI(repo, tree) {
    assert.ok(
        hasWorkflow(tree, lockWorkflowPath),
        `${repo}: distribute the reviewed App lockfile workflow first`,
    );
}

function assertAppPreparationCI(repo, tree, item) {
    assertAppLockCI(repo, tree);
    if (needsDeepProfile(item)) assertPreparedDeepCI(repo, tree);
}

// Manual migrations always need the reviewed deep caller, even in a draft.
function assertPeerReviewCI(repo, tree) {
    assertAppLockCI(repo, tree);
    assertPreparedDeepCI(repo, tree);
}

async function assertPreparedCI(repo, sha, request) {
    assert.ok(
        Object.hasOwn(WORKFLOW_TREES, repo),
        `${repo}: CI has not been reviewed for prepared PRs`,
    );
    assert.match(sha, SHA);

    const tree = await request(`/repos/${OWNER}/${repo}/git/trees/${sha}?recursive=1`);
    assert.equal(tree.truncated, false, `${repo}: cannot verify the full workflow tree`);
    const workflows = tree.tree.find(
        ({path, type}) => path === '.github/workflows' && type === 'tree',
    );
    assert.ok(
        WORKFLOW_TREES[repo].includes(workflows?.sha),
        `${repo}: workflow tree differs from the reviewed candidate CI`,
    );
    return tree.tree;
}

module.exports = {
    assertPreparedCI,
    assertAppPreparationCI,
    assertPeerReviewCI,
    assertPreparedDeepCI,
    hasAppReconciliationCI,
};
