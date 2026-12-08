const assert = require('node:assert/strict');
const {
    parseManualTestpackRuns,
    verifyManualTestpack,
} = require('../../scripts/candidate-train/manual-testpack');

const tests = [];
const test = (name, fn) => tests.push({name, fn});
const source = {
    repo: 'tabs-extension',
    number: 192,
    sha: 'a'.repeat(40),
    baseSha: 'b'.repeat(40),
    risk: 'high',
    profile: 'document-transform',
};
const meta = 'c'.repeat(40);
const tools = 'd'.repeat(40);
const runRef = {id: 456, attempt: 2};
const repo = 'diplodoc-platform/testpack';
const pr = {user: {login: 'maintainer'}};
const archive = `dependency-comparison-456-2-tabs-extension-${source.sha}-document-transform`;
const comparison =
    'Trusted manual comparison 456-2-4736fcb0c6d37d094b840a85fe3dc3d9fb4b39e1f3fe940969bf3740179da1c6';

function fixture() {
    const tree = {truncated: false, tree: [{path: 'devops/testpack', type: 'commit', sha: tools}]};
    const run = {
        id: 456,
        run_attempt: 2,
        head_branch: 'master',
        head_sha: tools,
        repository: {full_name: repo},
        head_repository: {full_name: repo},
        path: '.github/workflows/downstream-check.yml',
        event: 'workflow_dispatch',
        status: 'completed',
        conclusion: 'success',
    };
    const jobs = [
        'Resolve immutable inputs (no package code)',
        'Build reference on an isolated runner',
        'Build candidate on an isolated runner',
        comparison,
    ].map((name) => ({name, head_sha: tools, conclusion: 'success'}));
    const artifacts = [{name: archive, expired: false}];
    const path = `/repos/${repo}/actions/runs/456`;
    const request = async (route) => {
        if (route === path) return run;
        if (route === `/repos/diplodoc-platform/diplodoc/git/trees/${meta}?recursive=1`)
            return tree;
        if (route === `${path}/attempts/2/jobs?per_page=100&page=1`) return {jobs};
        if (route === `${path}/artifacts?name=${archive}`) return {artifacts};
        throw new Error(`Unexpected request ${route}`);
    };
    return {tree, run, jobs, artifacts, request};
}

test('an explicit cohort accepts one successful Testpack attempt with its exact inputs', async () => {
    const {request} = fixture();
    assert.deepEqual(await verifyManualTestpack(source, pr, meta, {id: 456}, request), runRef);
    assert.deepEqual(await verifyManualTestpack(source, pr, meta, runRef, request), runRef);
});

test('explicit Testpack runs are unique and limited to the requested sources', () => {
    const sources = [source, {repo: 'transform'}];
    assert.deepEqual(
        [...parseManualTestpackRuns('tabs-extension#456,transform#457', sources)],
        [
            ['tabs-extension', 456],
            ['transform', 457],
        ],
    );
    for (const value of [
        'malformed',
        'openapi-extension#456',
        'tabs-extension#0',
        'tabs-extension#456,tabs-extension#457',
        'tabs-extension#456,transform#456',
    ]) {
        assert.throws(() => parseManualTestpackRuns(value, sources));
    }
});

test('a different PR number, base or author cannot reuse existing Testpack evidence', async () => {
    const {request} = fixture();
    for (const changed of [{number: 193}, {baseSha: 'e'.repeat(40)}]) {
        await assert.rejects(
            verifyManualTestpack({...source, ...changed}, pr, meta, runRef, request),
            /does not prove this exact deep comparison/,
        );
    }
    await assert.rejects(
        verifyManualTestpack(source, {user: {login: 'dependabot[bot]'}}, meta, runRef, request),
        /does not prove this exact deep comparison/,
    );
});

test('a source cannot use evidence from other workflows, tool snapshots or incomplete runs', async () => {
    const changes = [
        ({run}) => {
            run.path = '.github/workflows/unrelated.yml';
        },
        ({run}) => {
            run.event = 'pull_request';
        },
        ({run}) => {
            run.head_repository.full_name = 'another/testpack';
        },
        ({run}) => {
            run.head_branch = 'candidate';
        },
        ({run}) => {
            run.head_sha = 'e'.repeat(40);
        },
        ({run}) => {
            run.run_attempt++;
        },
        ({run}) => {
            run.conclusion = 'failure';
        },
        ({tree}) => {
            tree.truncated = true;
        },
        ({jobs}) => {
            jobs.pop();
        },
        ({jobs}) => {
            jobs[2].conclusion = 'skipped';
        },
        ({artifacts}) => {
            artifacts[0].expired = true;
        },
    ];
    for (const change of changes) {
        const evidence = fixture();
        change(evidence);
        await assert.rejects(
            verifyManualTestpack(source, pr, meta, runRef, evidence.request),
            /does not prove this exact deep comparison/,
        );
    }
});

module.exports = {tests};
