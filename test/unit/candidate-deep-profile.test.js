const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {
    requireDeepProfile,
    canRefreshFailedProfile,
} = require('../../scripts/candidate-train/deep-profile');
const {assertRiskProfile} = require('../../scripts/candidate-train/risk');

const tests = [];
const test = (name, fn) => tests.push({name, fn});
const sha = 'a'.repeat(40);
const item = {repo: 'tabs-extension', number: 170, sha, risk: 'critical', profile: 'ecosystem'};
const prefix = '/repos/diplodoc-platform/tabs-extension/actions/runs/42';
const artifact = `dependency-comparison-42-2-tabs-extension-${sha}-ecosystem`;

function comparisonEvidence({repo, sha, profile}) {
    return {
        check: {
            id: 18,
            name: 'Run Selected Deep Profile / Trusted comparison (never executes package code)',
            app: {id: 15368},
            head_sha: sha,
            check_suite: {id: 12},
            status: 'completed',
            conclusion: 'success',
            details_url: `https://github.com/diplodoc-platform/${repo}/actions/runs/42/job/123`,
        },
        run: {
            id: 42,
            event: 'pull_request',
            head_sha: sha,
            check_suite_id: 12,
            path: '.github/workflows/dependency-risk-assessment.yml',
            run_attempt: 2,
            referenced_workflows: [
                {
                    path: 'diplodoc-platform/testpack/.github/workflows/downstream-check.yml@master',
                    sha,
                },
            ],
        },
        artifact: {
            name: `dependency-comparison-42-2-${repo}-${sha}-${profile}`,
            expired: false,
        },
    };
}

async function verify(e) {
    return requireDeepProfile(item, {check_runs: [e.check]}, async (route) => {
        if (route === prefix) return e.run;
        assert.equal(route, `${prefix}/artifacts?name=${artifact}`);
        return {artifacts: [e.artifact]};
    });
}

test('critical requires a green comparison and artifact for the exact profile and run attempt', async () => {
    await verify(comparisonEvidence(item));
    const cases = [
        (e) => (e.check.conclusion = 'skipped'),
        (e) => (e.check.app.id = 42),
        (e) => (e.check.head_sha = 'b'.repeat(40)),
        (e) => (e.run.check_suite_id = 13),
        (e) => (e.run.path = '.github/workflows/another.yml'),
        (e) => (e.run.referenced_workflows = []),
        (e) => (e.run.run_attempt = 3),
        (e) => (e.artifact.name = artifact.replace('ecosystem', 'document-transform')),
        (e) => (e.artifact.expired = true),
    ];
    for (const change of cases) {
        const e = comparisonEvidence(item);
        change(e);
        await assert.rejects(verify(e), /required ecosystem comparison|\/artifacts\?name=/);
    }
});

function mismatchEvidence(source, metapackageSha) {
    const evidence = comparisonEvidence(source);
    evidence.check.conclusion = 'failure';
    Object.assign(evidence.run, {status: 'completed', conclusion: 'failure'});
    const identity = [
        source.repo,
        source.number,
        source.profile,
        source.sha,
        source.baseSha,
        source.refreshTo,
        metapackageSha,
    ];
    const digest = createHash('sha256').update(JSON.stringify(identity)).digest('hex');
    const artifact = {name: `dependency-baseline-mismatch-42-2-${digest}`, expired: false};
    const prepare = {
        name: 'Run Selected Deep Profile / Resolve immutable inputs (no package code)',
        head_sha: source.sha,
        conclusion: 'failure',
        steps: [
            {
                name: 'Resolve package metadata and verify candidate SHA',
                status: 'completed',
                conclusion: 'success',
            },
            {name: 'Upload verified baseline mismatch', status: 'completed', conclusion: 'success'},
            {
                name: 'Stop for verified baseline mismatch',
                status: 'completed',
                conclusion: 'failure',
            },
        ],
    };
    const producers = ['reference', 'candidate'].map((name) => ({
        name: `Run Selected Deep Profile / Build ${name} on an isolated runner`,
        head_sha: source.sha,
        conclusion: 'skipped',
    }));
    return {...evidence, artifact, prepare, producers};
}

function mismatchRequest(source, evidence, fallback) {
    const run = `/repos/diplodoc-platform/${source.repo}/actions/runs/42`;
    return async (route) => {
        if (route === run) return evidence.run;
        if (route.startsWith(run + '/artifacts?name='))
            return {artifacts: route.endsWith(evidence.artifact.name) ? [evidence.artifact] : []};
        if (route === run + '/attempts/2/jobs?per_page=100&page=1')
            return {jobs: [evidence.prepare, ...evidence.producers]};
        if (route === run + '/attempts/3/jobs?per_page=100&page=1') return {jobs: []};
        if (fallback) return fallback(route);
        throw new Error(`Unexpected evidence route: ${route}`);
    };
}

test('baseline mismatch only authorizes refresh for one source and exact failed attempt', async () => {
    const source = {...item, baseSha: 'b'.repeat(40), refreshTo: 'c'.repeat(40)};
    const meta = 'd'.repeat(40);
    const evidence = mismatchEvidence(source, meta);
    const checks = {check_runs: [evidence.check]};
    const read = mismatchRequest(source, evidence);
    const inspect = (next = source, pinnedMeta = meta) =>
        canRefreshFailedProfile(next, pinnedMeta, checks, read);

    assert.equal(await inspect(), true);
    for (const changed of [
        {...source, baseSha: 'e'.repeat(40)},
        {...source, refreshTo: 'e'.repeat(40)},
        {...source, sha: 'e'.repeat(40)},
        {...source, number: 171},
        {...source, profile: 'document-transform'},
    ]) {
        assert.equal(await inspect(changed), false);
    }
    assert.equal(await inspect(source, 'e'.repeat(40)), false);
    await assert.rejects(requireDeepProfile(source, checks, read), /comparison is not green/);

    evidence.artifact.expired = true;
    assert.equal(await inspect(), false);
    evidence.artifact.expired = false;
    evidence.producers[1].conclusion = 'success';
    assert.equal(await inspect(), false);
    evidence.producers[1].conclusion = 'skipped';
    evidence.prepare.steps[2].conclusion = 'skipped';
    assert.equal(await inspect(), false);
    evidence.prepare.steps[2].conclusion = 'failure';
    evidence.run.run_attempt = 3;
    assert.equal(await inspect(), false);
    evidence.run.run_attempt = 2;
    evidence.run.referenced_workflows = [];
    await assert.rejects(inspect(), /comparison is not green/);
});

test('profile coverage only accepts known and sufficiently strong profiles', () => {
    assertRiskProfile('medium', 'toolchain');
    assertRiskProfile('high', 'document-rendering');
    assertRiskProfile('critical', 'ecosystem');
    assert.throws(() => assertRiskProfile('critical', 'document-rendering'));
    assert.throws(() => assertRiskProfile('unknown', 'ecosystem'));
});

test('only identical timed React failures in the verified reference and candidate may trigger a rebase', async () => {
    const source = {
        ...item,
        repo: 'components',
        baseSha: 'b'.repeat(40),
        refreshTo: 'c'.repeat(40),
    };
    const meta = 'd'.repeat(40);
    const log = [
        "TypeError: Cannot read properties of undefined (reading 'ReactCurrentBatchConfig')",
        '    at 84472 (/home/runner/work/components/components/metapackage/packages/client/build/server/react.js:31435:402)',
        '    at __webpack_require__ (/home/runner/work/components/components/metapackage/packages/client/build/server/app.js:37506:31)',
    ]
        .map((line) => '2026-12-04T02:34:55.5676607Z ' + line)
        .join('\n');
    const step = (name, conclusion = 'success') => ({
        name,
        status: 'completed',
        conclusion,
        started_at: '2026-12-04T02:34:54Z',
        completed_at: '2026-12-04T02:34:55Z',
    });
    async function inspect(mutate = () => {}, read = async () => log) {
        const e = mismatchEvidence(source, meta);
        const stages = [e.prepare, ...e.producers, {name: e.check.name, head_sha: sha}];
        stages.forEach((job, i) =>
            Object.assign(job, {
                id: 120 + i,
                status: 'completed',
                run_id: 42,
                run_attempt: 2,
                conclusion: i ? 'failure' : 'success',
                steps: [],
            }),
        );
        stages[1].steps = [
            step('Build base testpack dependency graph'),
            step('Build reference HTML and Markdown corpus', 'failure'),
        ];
        stages[2].steps = [
            step('Run standalone candidate checks'),
            step('Build candidate testpack dependency graph'),
            step('Build candidate HTML and Markdown corpus', 'failure'),
        ];
        stages[3].steps = [step('Require complete builds', 'failure')];
        mutate(stages);
        const request = async (route) => (route.endsWith('/42') ? e.run : {jobs: stages});
        const checks = {check_runs: [e.check]};
        await assert.rejects(requireDeepProfile(source, checks, request));
        return canRefreshFailedProfile(source, meta, checks, request, read);
    }
    assert.equal(await inspect(), true);
    for (const mutate of [
        (jobs) => jobs[1].run_attempt++,
        (jobs) => jobs[3].id++,
        (jobs) => jobs[2].run_id++,
        (jobs) => (jobs[1].head_sha = source.baseSha),
        (jobs) => (jobs[2].steps[0].conclusion = 'skipped'),
        (jobs) => (jobs[1].steps[1].started_at = '2026-12-04T02:34:58Z'),
        (jobs) => jobs[2].steps.push(step('other', 'failure')),
        (jobs) => jobs.push(jobs[2]),
    ])
        assert.equal(await inspect(mutate), false, String(mutate));
    for (const other of [
        '',
        log.replace('ReactCurrentBatchConfig', 'Other'),
        log.replace('31435', '31436'),
        log + '\n' + log,
    ]) {
        assert.equal(await inspect(undefined, async (id) => (id === 121 ? other : log)), false);
    }
    assert.equal(
        await inspect(undefined, async () => {
            throw new Error('expired');
        }),
        false,
    );
});

module.exports = {tests, comparisonEvidence, mismatchEvidence, mismatchRequest};
