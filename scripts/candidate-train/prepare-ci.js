'use strict';

const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {OWNER, SHA} = require('./common');

const WORKFLOW_TREES = require('../reviewed-workflow-trees.json');

const lockWorkflowPath = '.github/workflows/package-lock.yml';

async function hasAppReconciliationCI(repo, sha, request) {
    const tree = await assertPreparedCI(repo, sha, request);
    const workflow = tree.find(({path}) => path === lockWorkflowPath);
    const template = readFileSync(join(__dirname, '../../scaffolding', lockWorkflowPath));
    const blob = createHash('sha1')
        .update(`blob ${template.length}\0`)
        .update(template)
        .digest('hex');
    return workflow?.mode === '100644' && workflow.type === 'blob' && workflow.sha === blob;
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

module.exports = {assertPreparedCI, hasAppReconciliationCI};
