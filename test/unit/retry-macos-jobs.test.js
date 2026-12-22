'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const {join} = require('node:path');
const {runInNewContext} = require('node:vm');
const yaml = require('js-yaml');
const {scan} = require('../../scripts/workflows/retry-macos-jobs');

const tests = [];
const test = (name, fn) => tests.push({name, fn});
const sha = 'a'.repeat(40);
const repo = {name: 'client', owner: {login: 'diplodoc-platform'}, private: false};
const run = {
    id: 12,
    status: 'completed',
    conclusion: 'failure',
    run_attempt: 1,
    head_sha: sha,
    head_branch: 'infra/update-v2.6.0',
    event: 'pull_request',
    pull_requests: [{number: 532}],
};
const job = {
    id: 42,
    run_id: 12,
    run_attempt: 1,
    head_sha: sha,
    status: 'completed',
    conclusion: 'cancelled',
    runner_id: 0,
    runner_name: '',
    steps: [],
    labels: ['macos-latest'],
};
const note = {
    annotation_level: 'failure',
    message: 'The job was not acquired by Runner of type hosted even after multiple attempts',
};
const pr = {
    state: 'open',
    title: 'Update infrastructure to v2.6.0',
    head: {sha, ref: run.head_branch},
};
const prefix = '/repos/diplodoc-platform/client';

function fixture(overrides = {}) {
    const reads = [];
    const writes = [];
    async function get(url) {
        reads.push(url);
        const [path] = url.split('?');
        if (path === '/installation/repositories') return {repositories: overrides.repos || [repo]};
        if (path === prefix + '/actions/runs') return {workflow_runs: overrides.runs || [run]};
        if (path === prefix + '/actions/runs/12/jobs') return {jobs: overrides.jobs || [job]};
        if (path === prefix + '/check-runs/42/annotations') return overrides.notes || [note];
        if (path === prefix + '/actions/runs/12') return overrides.latest || run;
        if (path === prefix + '/pulls/532') return overrides.pr || pr;
        if (path === prefix + '/commits/master') return {sha: overrides.branchSha || sha};
        throw new Error('Unexpected request ' + url);
    }
    const retry = async (url) => writes.push(url);
    return {get, retry, reads, writes};
}

test('capacity retry: dry-run selects an exact macOS job without sending writes', async () => {
    const f = fixture();
    const result = await scan({get: f.get, now: Date.parse('2026-12-22T13:00:00Z')});
    assert.equal(result.errors, 0);
    assert.equal(result.lines.length, 1);
    assert.match(
        result.lines[0],
        /client#532.*Update infrastructure.*aaaaaaaa.*Would request attempt 2\/4.*runs\/12\/job\/42/,
    );
    assert.doesNotMatch(result.lines[0], /attempts\/2/);
    assert.match(decodeURIComponent(f.reads[1]), /status=failure&created=>=2026-12-21T13:00:00/);
    assert.match(f.reads[2], /filter=latest/);
    assert.deepEqual(f.writes, []);
});

test('capacity retry: stream plain PR details before scanning the next run and link the requested attempt', async () => {
    const f = fixture({runs: [run, {...run, id: 13}]});
    const messages = [];
    const result = await scan({
        ...f,
        log: (text) => messages.push(text),
        get: async (route) => {
            if (route.includes('/runs/13/')) {
                assert.equal(messages.length, 1);
                assert.equal(f.writes.length, 1);
                return {jobs: []};
            }
            return f.get(route);
        },
    });
    assert.equal(result.errors, 0);
    assert.match(
        messages[0],
        /client#532 Update infrastructure.*Requested attempt 2\/4 .*runs\/12\/attempts\/2$/,
    );
    assert.doesNotMatch(messages[0], /\]\(|macos-latest|job\/42/);
    assert.match(
        result.lines[0],
        /\[client#532\]\(.*pull\/532\).*\[Requested attempt 2\/4\]\(.*attempts\/2\)/,
    );
});

test('capacity retry: log titles cannot inject commands or Markdown', async () => {
    const messages = [];
    const result = await scan({
        ...fixture({
            pr: {...pr, title: 'unsafe\n::error:: ##[warning] [spoof](https://bad) <img>'},
        }),
        log: (line) => messages.push(line),
    });
    assert.doesNotMatch(messages[0], /[\r\n]|##\[/);
    assert.doesNotMatch(result.lines[0], /\[spoof\]|<img>|[\r\n]/);
});

test('capacity retry: a future workflow with two matching jobs gets one job-specific POST per run', async () => {
    const f = fixture({
        jobs: [
            {...job, labels: ['macos-26-intel'], name: 'custom build'},
            {...job, id: 43},
        ],
    });
    assert.equal((await scan(f)).errors, 0);
    assert.deepEqual(f.writes, [prefix + '/actions/jobs/42/rerun']);
});

test('capacity retry: manual cancellations, other runners, missing evidence and real failures stay untouched', async () => {
    for (const change of [
        {runner_id: 33},
        {runner_name: 'assigned'},
        {steps: [{name: 'checkout'}]},
        {steps: undefined},
        {labels: ['ubuntu-latest']},
        {labels: ['self-hosted', 'macos-latest']},
        {conclusion: 'failure'},
        {status: 'queued'},
        {head_sha: 'b'.repeat(40)},
        {run_attempt: 2},
        {run_id: 99},
    ]) {
        const f = fixture({jobs: [{...job, ...change}]});
        assert.deepEqual(await scan(f), {lines: [], errors: 0});
        assert.deepEqual(f.writes, []);
    }
    for (const notes of [
        [],
        [{...note, message: 'Cancelled by user'}],
        [{...note, annotation_level: 'notice'}],
    ]) {
        const f = fixture({notes});
        assert.deepEqual(await scan(f), {lines: [], errors: 0});
        assert.deepEqual(f.writes, []);
    }
});

test('capacity retry: recheck the run attempt and current open PR head before POST', async () => {
    for (const overrides of [
        {latest: {...run, run_attempt: 2}},
        {latest: {...run, head_sha: 'b'.repeat(40)}},
        {latest: {...run, status: 'in_progress'}},
        {latest: {...run, conclusion: 'success'}},
        {latest: {...run, pull_requests: []}},
        {pr: {...pr, state: 'closed'}},
        {pr: {...pr, head: {...pr.head, sha: 'b'.repeat(40)}}},
    ]) {
        const f = fixture(overrides);
        assert.deepEqual(await scan(f), {lines: [], errors: 0});
        assert.deepEqual(f.writes, []);
    }
});

test('capacity retry: push builds require a current ref, and the fourth attempt is final', async () => {
    for (const [attempt, branchSha, expected] of [
        [3, sha, 1],
        [4, sha, 0],
        [1, 'b'.repeat(40), 0],
    ]) {
        const push = {
            ...run,
            run_attempt: attempt,
            event: 'push',
            head_branch: 'master',
            pull_requests: [],
        };
        const f = fixture({
            runs: [push],
            latest: push,
            jobs: [{...job, run_attempt: attempt}],
            branchSha,
        });
        assert.equal((await scan(f)).errors, 0);
        assert.equal(f.writes.length, expected);
        if (expected)
            assert.match(
                (await scan({...f, retry: async () => {}})).lines[0],
                /client master.*attempts\/4/,
            );
    }
});

test('capacity retry: paginate installation repositories, ignore archived and external repos, hide private metadata', async () => {
    const f = fixture({
        repos: [
            {...repo, owner: {login: 'elsewhere'}},
            {...repo, disabled: true},
            {...repo, private: true},
        ],
    });
    const result = await scan({
        ...f,
        log: (line) => assert.doesNotMatch(line, /client|532|aaaaaaaa|infrastructure|github\.com/),
        get: async (url) => {
            if (url.startsWith('/installation/') && url.endsWith('&page=1'))
                return {repositories: Array(100).fill({...repo, archived: true})};
            return f.get(url);
        },
    });
    assert.equal(result.errors, 0);
    assert.equal(f.writes.length, 1);
    assert.doesNotMatch(result.lines.join(''), /client|aaaaaaaa/);
});

test('capacity retry: report write failure without repeating the request', async () => {
    const f = fixture();
    const result = await scan({
        ...f,
        retry: async (url) => {
            await f.retry(url);
            throw new Error('timeout');
        },
    });
    assert.equal(result.errors, 1);
    assert.equal(f.writes.length, 1);
    assert.doesNotMatch(result.lines.join(''), /attempt 2/);
});

test('capacity retry: only infra master may run and writes require explicit opt-in', () => {
    const workflow = yaml.load(
        fs.readFileSync(join(__dirname, '../../.github/workflows/retry-macos-jobs.yml'), 'utf8'),
    );
    const {retry} = workflow.jobs;
    assert.equal(workflow.on.workflow_dispatch.inputs.dry_run.default, true);
    assert.equal(workflow.concurrency['cancel-in-progress'], false);
    const github = {
        repository: 'diplodoc-platform/infra',
        ref: 'refs/heads/master',
        event_name: 'schedule',
    };
    const vars = {};
    const inputs = {};
    const enabled = () => runInNewContext(retry.if, {github, vars, inputs});
    assert.equal(enabled(), false);
    vars.MACOS_RUNNER_RETRY_ENABLED = 'true';
    assert.equal(enabled(), true);
    github.ref = 'refs/heads/untrusted';
    assert.equal(enabled(), false);
    github.ref = 'refs/heads/master';
    github.event_name = 'workflow_dispatch';
    vars.MACOS_RUNNER_RETRY_ENABLED = 'false';
    inputs.dry_run = true;
    assert.equal(enabled(), true);
    inputs.dry_run = false;
    assert.equal(enabled(), false);
    const token = retry.steps.find((s) => s.id === 'app');
    assert.match(token.with['permission-actions'], /inputs.dry_run == true && 'read' \|\| 'write'/);
    assert.equal(token.with.owner, 'diplodoc-platform');
    assert.equal(token.with.repositories, undefined);
});

module.exports = {tests};
