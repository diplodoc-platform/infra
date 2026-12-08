const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');
const {apiFixture} = require('../helpers/candidate-api');
const {
    proposalFor,
    proposeGroup,
    renderProposal,
    targetInput,
} = require('../../scripts/candidate-train/group-proposal');

const tests = [];
const test = (name, fn) => tests.push({name, fn});
const sha = (letter) => letter.repeat(40);
const env = {
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    DEPENDENCY_TRAIN_REPOSITORIES: 'all',
    DEPENDENCY_TRAIN_MAX_RISK: 'high',
};
const dependency = {name: 'slugify', version: '1.1.0'};

function member(repo, currentVersion, range, options = {}) {
    return {
        repo,
        gitlink: sha('a'),
        baseSha: sha('a'),
        currentVersion,
        ranges: [{section: 'dependencies', range}],
        inScope: true,
        ...options,
    };
}

test('proposes only the necessary lockfile, pin review and exact baseline', () => {
    const source = {repo: 'tabs', number: 168, version: dependency.version};
    const result = proposeGroup(
        dependency,
        [
            member('tabs', '1.0.0', '1.0.0'),
            member('transform', '1.0.0', '1.0.0'),
            member('openapi', '1.0.0', '^1.0.0'),
            member('already', '1.1.0', '^1.0.0', {inScope: false}),
            member('cli', '1.2.0', '1.2.0', {separate: true}),
        ],
        [source],
    );

    assert.equal(result.version, '1.1.0');
    assert.equal(result.blocked, false);
    assert.deepEqual(
        result.members.map(({action}) => action),
        ['review-manifest', 'review-manifest', 'update-lockfile', 'baseline', 'separate-path'],
    );
    assert.deepEqual(result.members[0].seed, source);
    assert.deepEqual(result.members[1].manifestChange, {
        file: 'package.json',
        section: 'dependencies',
        name: 'slugify',
        from: '1.0.0',
        to: '^1.1.0',
    });
    assert.deepEqual(result.members[2].lockfileChange, {
        file: 'package-lock.json',
        from: '1.0.0',
        to: '1.1.0',
    });
    assert.equal(result.members[3].lockfileChange, undefined);
});

test('picks the nearest known compatible version without downgrading an existing consumer', () => {
    const result = proposeGroup(
        dependency,
        [
            member('behind', '1.0.0', '^1.0.0'),
            member('ahead', '1.1.2', '^1.0.0'),
            member('restricted', '1.0.0', '1.0.0 || ^1.2.0'),
        ],
        [
            {repo: 'ahead', number: 9, version: '1.3.0'},
            {repo: 'behind', number: 8, version: '1.2.0'},
            {repo: 'behind', number: 7, version: '1.1.0'},
        ],
    );

    assert.equal(result.version, '1.2.0');
    assert.deepEqual(
        result.members.map(({action}) => action),
        ['use-existing-pr', 'update-lockfile', 'update-lockfile'],
    );
    assert.equal(result.members[0].seed.number, 8);
});

test('reports incompatible majors, peer ranges and out-of-scope work without suggesting edits', () => {
    const result = proposeGroup(
        dependency,
        [
            member('major', '2.0.0', '^2.0.0'),
            member('peer', '1.0.0', '^1.0.0', {
                ranges: [
                    {section: 'dependencies', range: '^1.0.0'},
                    {section: 'peerDependencies', range: '1.0.0'},
                ],
            }),
            member('excluded', '1.0.0', '^1.0.0', {inScope: false}),
            member('ambiguous', '1.0.0', '^1.0.0'),
            member('unsynced', '1.1.0', '^1.0.0', {gitlink: sha('b')}),
        ],
        [
            {repo: 'ambiguous', number: 1, version: '1.1.0'},
            {repo: 'ambiguous', number: 2, version: '1.1.0'},
        ],
    );

    assert.equal(result.blocked, true);
    assert.deepEqual(
        result.members.map(({action}) => action),
        ['blocked', 'blocked', 'blocked', 'blocked', 'sync-baseline'],
    );
    assert.deepEqual(result.members[3].competingPrs, [1, 2]);
    assert.ok(result.members.every(({manifestChange}) => !manifestChange));
    assert.equal(result.members[4].needsSubmoduleUpdate, true);
});

test('dry-run proposal recognizes an exact Dependabot diff before its CI passes', async () => {
    const api = apiFixture();
    const pr = api.addPull('alpha', 7, {stale: true, dependency: 'slugify'});
    pr.base.repo.full_name = 'diplodoc-platform/alpha';
    const installAtMaster = (repo, range) => {
        const node = api.graph.find((item) => item.repo === repo);
        const manifest = {...node.manifest, devDependencies: {slugify: range}};
        api.addFiles(repo, node.sha, {
            'package.json': manifest,
            'package-lock.json': {
                lockfileVersion: 3,
                packages: {'': manifest, 'node_modules/slugify': {version: '1.0.0'}},
            },
        });
    };
    installAtMaster('alpha', '1.0.0');
    installAtMaster('beta', '^1.0.0');
    const plan = {
        metapackageSha: sha('a'),
        excluded: [{repo: 'alpha', number: 7, reason: 'Required comparison failed'}],
    };
    const inspect = (variables = env) =>
        proposalFor(plan, targetInput('slugify@1.1.0'), variables, api.request);
    const report = await inspect();
    assert.deepEqual(
        report.proposal.members.map(({action}) => action),
        ['review-manifest', 'update-lockfile'],
    );
    assert.equal(report.proposal.members[0].seed.sha, pr.head.sha);
    assert.equal(report.proposal.members[0].seed.needsRefresh, true);
    assert.equal(report.proposal.members[0].seed.selectionBlocker, 'Required comparison failed');
    assert.match(renderProposal(report), /Read-only plan.*exact-head CI/);
    assert.match(renderProposal(report), /Rebase · Required comparison failed/);
    assert.equal(
        (await inspect({...env, DEPENDENCY_TRAIN_MAX_RISK: 'medium'})).proposal,
        undefined,
    );
    pr.user.login = 'diplodoc-bot';
    assert.equal((await inspect()).proposal, undefined);
    assert.deepEqual(targetInput('@types/foo@1.2.3'), {name: '@types/foo', version: '1.2.3'});
    assert.throws(() => targetInput('slugify@latest'), /exact-version/);
});

test('Morning publishes proposals only as a separate automatic-cohort dry-run artifact', () => {
    const workflow = yaml.load(
        fs.readFileSync(
            path.join(__dirname, '../../.github/workflows/dependency-candidate-train.yml'),
            'utf8',
        ),
    );
    const steps = workflow.jobs.discover.steps;
    const guard = steps.find(
        ({name}) => name === 'Require proposal targets to use automatic cohort dry-run',
    );
    const report = steps.find(({name}) => name === 'Propose the minimum complete dependency group');
    const upload = steps.find((step) => step.with?.name === 'dependency-group-proposal');
    assert.match(guard.if, /inputs\.proposal_target != ''/);
    assert.match(guard.if, /inputs\.dry_run != true/);
    assert.match(report.if, /inputs\.dry_run == true/);
    assert.match(report.if, /inputs\.selection_mode == 'cohort'/);
    assert.equal(upload.if, report.if);
    assert.equal(upload.with.path, 'dependency-group-proposal.json');
    assert.ok(
        Object.values(workflow.jobs)
            .filter((job) => job.steps !== steps)
            .every((job) => !JSON.stringify(job).includes('dependency-group-proposal')),
    );
});

module.exports = {tests};
