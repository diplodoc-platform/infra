'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const {join} = require('node:path');
const yaml = require('js-yaml');
const report = require('../../scripts/workflows/distribution-report');

const tests = [];
const test = (name, fn) => tests.push({name, fn});
const url = 'https://github.com/diplodoc-platform/infra/issues/42';

function fixture() {
    const context = {
        repo: {owner: 'diplodoc-platform', repo: 'infra'},
        runId: 55,
        runNumber: 8,
        runAttempt: 1,
    };
    const issue = {number: 42, user: {login: 'github-actions[bot]'}, state: 'open', html_url: url};
    const output = {created: 0, updates: 0, links: [], artifacts: []};
    const issues = {
        create: async ({title, body}) => {
            output.created++;
            Object.assign(issue, {title, body});
            return {data: issue};
        },
        get: async ({issue_number}) => {
            assert.equal(issue_number, 42);
            return {data: issue};
        },
        update: async ({issue_number, body}) => {
            assert.equal(issue_number, 42);
            output.updates++;
            issue.body = body;
        },
        listForRepo: 'issues',
    };
    const github = {
        rest: {issues, actions: {listWorkflowRunArtifacts: 'artifacts'}},
        paginate: async (api, args) => {
            if (api === 'issues') return [issue];
            assert.equal(api, 'artifacts');
            assert.equal(args.run_id, context.runId);
            return output.artifacts.map((name) => ({name}));
        },
    };
    const core = {
        notice: (text) => output.links.push(text),
        setOutput: (name, value) => {
            output[name] = value;
        },
        summary: {
            addRaw: (text) => {
                output.links.push(text);
                return {write: async () => {}};
            },
        },
        warning: () => {},
        error: () => {},
        setFailed: (reason) => {
            output.failure = reason;
        },
    };
    const env = {
        VERSION: 'v2.6.0',
        REPOS_JSON: '["client","transform","cli"]',
        TRACKING_ISSUE: '42',
    };
    const clients = {core, context, github};
    const track = (phase, files) => report.track(clients, phase, env, files);
    return {issue, context, env, output, track, clients};
}

test('distribution tracker links the issue before fan-out and reuses it on rerun', async () => {
    const {issue, context, output, track} = fixture();
    await track('start');
    assert.equal(output.number, 42);
    assert.ok(output.links.every((line) => line.includes(url)));
    assert.match(issue.body, /0\/3 repositories processed/);
    assert.match(issue.body, /Waiting.*cli, client, transform/);
    context.runAttempt++;
    await track('start');
    assert.equal(output.created, 1);
});

test('matrix snapshots keep native PR references and ignore late partial results', async () => {
    const {issue, output, track} = fixture();
    await track('start');
    issue.body += '\nNotes from the operator';
    output.artifacts = [
        'status-2-updated-532-client',
        'status-1-failed-0-client',
        'status-1-skipped-0-cli',
        'status-1-updated-12-foreign',
    ];
    await track('progress');
    assert.match(issue.body, /2\/3 repositories processed/);
    assert.ok(issue.body.includes('- [ ] https://github.com/diplodoc-platform/client/pull/532\n'));
    assert.match(issue.body, /Waiting.*transform/);
    assert.match(issue.body, /No changes.*cli/);
    assert.doesNotMatch(issue.body, /foreign|Failed/);
    assert.ok(issue.body.endsWith('Notes from the operator'));
    output.artifacts = ['status-1-skipped-0-cli'];
    await track('progress');
    assert.equal(output.updates, 1);
    output.artifacts.push('status-2-updated-532-client', 'status-1-failed-123-transform');
    await track('progress');
    assert.match(issue.body, /Failed.*transform/);
    assert.ok(issue.body.includes('/transform/pull/123'));
    await track('progress');
    assert.equal(output.updates, 2);
});

test('final reconciliation uses latest JSON per repo, reports missing status and keeps summary gates', async () => {
    const {issue, track, clients, env, output} = fixture();
    await track('start');
    const data = {
        'status-2-client.json': {
            repo: 'client',
            attempt: 2,
            status: 'updated',
            pr_number: '532',
            pr_url: 'https://github.com/diplodoc-platform/client/pull/532',
        },
        'status-1-client.json': {repo: 'client', attempt: 1, status: 'failed', pr_number: '531'},
        'status-1-cli.json': {repo: 'cli', attempt: 1, status: 'skipped'},
    };
    const files = {
        existsSync: () => true,
        readdirSync: () => Object.keys(data),
        readFileSync: (path) => JSON.stringify(data[path.split(/[\\/]/).at(-1)]),
    };
    await track('final', files);
    assert.ok(issue.body.includes('/client/pull/532'));
    assert.match(issue.body, /Failed.*transform/);
    assert.doesNotMatch(issue.body, /Waiting|531/);
    await report(clients, env, files);
    assert.match(output.failure, /1 repo/);
    assert.ok(output.links.at(-1).includes(url));
});

test('distribution never edits a foreign issue or accepts unchecked input as a link', async () => {
    const {env, issue, output, track} = fixture();
    await track('start');
    const original = {...issue};
    for (const change of [
        {pull_request: {}},
        {user: {login: 'other'}},
        {body: '<!-- infra-distribution:56 -->\n<!-- /infra-distribution -->'},
    ]) {
        Object.assign(issue, change);
        await assert.rejects(track('progress'), /Unexpected distribution issue/);
        delete issue.pull_request;
        Object.assign(issue, original);
    }
    env.REPOS_JSON = '["bad/../path"]';
    await assert.rejects(track('start'));
    assert.equal(output.updates, 0);
});

test('distribution reporting is optional and completes before merge polling', () => {
    const workflow = yaml.load(
        fs.readFileSync(join(__dirname, '../../.github/workflows/distribute-infra.yml'), 'utf8'),
    );
    const {prepare, distribute, report} = workflow.jobs;
    assert.equal(prepare.outputs.issue, '${{ steps.tracker.outputs.number }}');
    for (const job of [prepare, distribute, report]) {
        assert.equal(job.permissions.issues, 'write');
        assert.equal(job.permissions.contents, 'read');
        assert.equal(
            job.steps.find((step) => step.uses?.startsWith('actions/checkout')).with[
                'persist-credentials'
            ],
            false,
        );
        const tracker = job.steps.find((step) => step.with?.script?.includes('run.track('));
        assert.equal(tracker['continue-on-error'], true);
    }
    const index = report.steps.findIndex((step) => step.with?.script?.includes('run.track('));
    assert.ok(index < report.steps.findIndex((step) => step.name.startsWith('Poll merge state')));
    assert.equal(distribute.permissions.actions, 'read');
    assert.match(
        distribute.steps.find((step) => step.id === 'upload').with.name,
        /github.run_attempt.*outputs.outcome.*pr_number.*matrix.repo/,
    );
});
module.exports = {tests};
