'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {setTimeout: sleep} = require('node:timers/promises');
const {github, OWNER} = require('./common');
const {planTrain} = require('./plan');

async function ensureComparisons(env, request, inspect = planTrain, delay = sleep) {
    assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch');
    assert.equal(env.GITHUB_REPOSITORY, OWNER + '/infra');
    assert.equal(env.GITHUB_REF, 'refs/heads/master');
    assert.equal(env.DEPENDENCY_TRAIN_SELECTION_MODE, 'integration');
    assert.equal(env.DEPENDENCY_TRAIN_INTEGRATION_DRY_RUN, 'false');
    const report = await inspect({...env, DEPENDENCY_TRAIN_INTEGRATION_DRY_RUN: 'true'});
    const refs = [env.DEPENDENCY_TRAIN_TESTPACK_RUNS].filter(Boolean);
    if (!report.inspected) return refs.join(',');
    assert.equal(report.blockers.length, report.missing.length, report.blockers.join(', '));
    const actions = '/repos/' + OWNER + '/testpack/actions';
    const pending = new Set();
    for (const {repo, number, sha, profile} of report.missing) {
        const result = await request(actions + '/workflows/downstream-check.yml/dispatches', {
            method: 'POST',
            apiVersion: '2026-03-10',
            body: {
                ref: 'master',
                inputs: {package: repo, 'pr-number': String(number), 'pr-sha': sha, profile},
            },
        });
        const id = result?.workflow_run_id;
        assert.ok(
            Number.isSafeInteger(id) && id > 0 && !pending.has(id),
            'Missing unique Testpack run ID',
        );
        console.log(
            repo + '#' + number + ' https://github.com/' + OWNER + '/testpack/actions/runs/' + id,
        );
        pending.add(id);
        refs.push(repo + '#' + id);
    }
    for (let i = 0; i < 120 && pending.size; i++) {
        await delay(30000);
        for (const id of pending) {
            const run = await request(actions + '/runs/' + id);
            assert.equal(run.id, id);
            if (run.status === 'completed') {
                assert.equal(run.conclusion, 'success', 'Testpack run ' + id + ' failed');
                pending.delete(id);
            }
        }
    }
    assert.equal(pending.size, 0, 'Timeout waiting for Testpack');
    return refs.join(',');
}

if (require.main === module)
    ensureComparisons(process.env, (route, options) =>
        github(route, {...options, token: process.env.TESTPACK_TOKEN}),
    )
        .then((value) => {
            assert.match(value, /^[a-z0-9,# -]*$/);
            fs.appendFileSync(process.env.GITHUB_OUTPUT, 'runs=' + value + '\n');
        })
        .catch((error) => {
            console.error(error.message);
            process.exitCode = 1;
        });
module.exports = {ensureComparisons};
