'use strict';

const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {OWNER, SHA} = require('./common');

const WORKFLOW_TREES = require('../reviewed-workflow-trees.json');

const lockWorkflowPath = '.github/workflows/package-lock.yml';
const deepWorkflowPath = '.github/workflows/dependency-risk-assessment.yml';
const PREVIOUS_DEEP = 'ddc062c56f89604f5f9bd12853f8d110cfaa0523';
const PREVIOUS_LOCK = '55d2eed9b37f3da06e8ab795d648de4869e2d026';

function hasWorkflow(tree, file, previous) {
    const workflow = Array.isArray(tree) && tree.find(({path}) => path === file);
    const template = readFileSync(join(__dirname, '../../scaffolding', file));
    const blob = createHash('sha1')
        .update(`blob ${template.length}\0`)
        .update(template)
        .digest('hex');
    return (
        workflow?.mode === '100644' &&
        workflow.type === 'blob' &&
        (workflow.sha === blob || workflow.sha === previous)
    );
}

async function hasAppReconciliationCI(repo, sha, request) {
    return hasWorkflow(await assertPreparedCI(repo, sha, request), lockWorkflowPath, PREVIOUS_LOCK);
}

function assertPreparedDeepCI(repo, tree) {
    assert.ok(
        hasWorkflow(tree, deepWorkflowPath, PREVIOUS_DEEP),
        `${repo}: distribute the reviewed deep verification caller first`,
    );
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

function hasAppGroupCI(tree) {
    return hasWorkflow(tree, lockWorkflowPath) && hasWorkflow(tree, deepWorkflowPath);
}

module.exports = {assertPreparedCI, assertPreparedDeepCI, hasAppReconciliationCI, hasAppGroupCI};
