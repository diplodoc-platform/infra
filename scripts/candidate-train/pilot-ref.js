'use strict';

const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');

// This temporary capability exists only on the unmerged, one-group pilot branch.
function requireTrainRef(env) {
    if (env.GITHUB_REF === 'refs/heads/master') return;

    assert.equal(env.GITHUB_REPOSITORY, 'diplodoc-platform/infra');
    assert.equal(env.GITHUB_REF, 'refs/heads/codex/pilot-slugify-companions');
    assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch');
    assert.equal(env.GITHUB_ACTOR_ID, '3272624');
    const {inputs} = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
    assert.equal(inputs.target, 'slugify@1.6.9');
    assert.equal(inputs.repositories, 'tabs-extension,transform,openapi-extension');
    assert.equal(inputs.risk_level, 'high');
    assert.equal(inputs.dry_run, 'false');
    assert.equal(inputs.selection_mode, 'cohort');
    assert.equal(inputs.wave, '1');
    assert.equal(inputs.pr_number, '0');
    assert.ok(!inputs.cohort_prs && !inputs.cohort_dependency && !inputs.testpack_runs);
}

module.exports = {requireTrainRef};
