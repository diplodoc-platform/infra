const assert = require('node:assert/strict');
const {fixture} = require('./candidate-merge.test');
const {
    reviewRows,
    statusBlock,
    updateStatus,
    mergeSnapshot,
} = require('../../scripts/candidate-train/source-status');
const tests = [];
const test = (name, fn) => tests.push({name, fn});

test('GitHub review requirements remain visible even after an App approval', async () => {
    const {plan} = fixture();
    const [alpha, beta] = plan.selected;
    const review = (item, decision) => ({
        pullRequest: {
            headRefOid: item.sha,
            baseRefOid: item.baseSha,
            reviewDecision: decision,
            mergeStateStatus: 'BLOCKED',
        },
    });
    const rows = await reviewRows(plan.selected, async (route, {body}) => {
        assert.equal(route, '/graphql');
        assert.match(body.query, /^query .*reviewDecision/);
        return {data: {r0: review(alpha, 'REVIEW_REQUIRED'), r1: review(beta, 'APPROVED')}};
    });
    assert.deepEqual(
        rows.map((row) => row.status),
        ['review', 'gate'],
    );
    assert.match(statusBlock(rows), /alpha#1.*Required approval missing/);
    const approved = review(beta, 'APPROVED');
    approved.pullRequest.mergeStateStatus = 'CLEAN';
    const current = await reviewRows(plan.selected, async () => ({
        data: {r0: approved, r1: approved},
    }));
    assert.deepEqual(
        current.map((row) => row.status),
        ['stale', 'pending'],
    );
    assert.doesNotMatch(statusBlock(current), /✅/);
    const unknown = await reviewRows(plan.selected, async () => ({errors: [{message: 'hidden'}]}));
    assert.ok(unknown.every((row) => row.status === 'unknown'));
});

test('a failed preview updates the marked section only and preserves every source', async () => {
    const f = fixture();
    const request = f.request;
    f.request = async (route, options) => {
        const response = await request(route, options);
        if (route === '/graphql' && options.body.variables.repo === 'beta')
            response.data.repository.pullRequest.reviewDecision = 'REVIEW_REQUIRED';
        return response;
    };
    await assert.rejects(f.run(), /beta: required review is missing/);
    assert.deepEqual(f.writes, []);
    const snapshot = mergeSnapshot(f.reports.at(-1));
    assert.deepEqual(
        snapshot.rows.map((row) => row.status),
        ['ready', 'review'],
    );
    const pr = f.pulls.get('cli');
    const original =
        'Note\n<!-- dependency-train:source-status:start -->\n✅ CI at preparation\n<!-- dependency-train:source-status:end -->\nKeep this.';
    pr.body = original;
    const patches = [];
    const api = async (route, options) => {
        assert.equal(route, '/repos/diplodoc-platform/cli/pulls/42');
        if (!options) return pr;
        assert.equal(options.method, 'PATCH');
        assert.deepEqual(Object.keys(options.body), ['body']);
        patches.push(options.body.body);
        pr.body = options.body.body;
    };
    const env = {
        GITHUB_REPOSITORY: 'diplodoc-platform/infra',
        GITHUB_REF: 'refs/heads/master',
        GITHUB_RUN_ID: '123',
        CANDIDATE_PR: '42',
    };
    await updateStatus(snapshot, api, env);
    await updateStatus(snapshot, api, env);
    assert.equal(patches.length, 1);
    assert.match(pr.body, /^Note\n/);
    assert.match(pr.body, /Keep this\.$/);
    assert.match(pr.body, /actions\/runs\/123.*Operation blocked/);
    assert.match(pr.body, /alpha#1.*✅ Source checks passed/);
    assert.match(pr.body, /beta#2.*🚫 Required approval missing/);
    assert.doesNotMatch(pr.body, /✅ CI at preparation/);

    for (const override of [
        {user: {login: 'other'}},
        {head: {...pr.head, sha: 'a'.repeat(40)}},
        {state: 'closed'},
        {body: original + original},
        {body: 'unmanaged'},
    ]) {
        await assert.rejects(
            updateStatus(
                snapshot,
                async (route, opts) => {
                    assert.equal(opts, undefined);
                    return {...pr, ...override};
                },
                env,
            ),
        );
    }
    await assert.rejects(updateStatus({...snapshot, trainId: 'f'.repeat(16)}, api, env));
    assert.equal(patches.length, 1);
});

test('failed merges show partial progress and never copy error text into the PR', async () => {
    const f = fixture();
    f.failRepo = 'beta';
    await assert.rejects(f.run(true), /Simulated/);
    const report = f.reports.at(-1);
    const snapshot = mergeSnapshot(report);
    assert.deepEqual(
        snapshot.rows.map((row) => row.status),
        ['merged', 'write'],
    );
    report.readiness[1].reason = '@team | [link](https://example.invalid)';
    const wire = mergeSnapshot(report);
    assert.equal(wire.rows[1].status, 'blocked');
    assert.doesNotMatch(JSON.stringify(wire), /team|example|Simulated/);
});

module.exports = {tests};
