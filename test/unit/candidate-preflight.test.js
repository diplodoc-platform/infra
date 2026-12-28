const assert = require('node:assert/strict');
const {planId} = require('../../scripts/candidate-train/common');
const {
    preparationStatus,
    renderPreparationStatus,
} = require('../../scripts/candidate-train/open-candidate');

const tests = [];
const test = (name, fn) => tests.push({name, fn});

test('open candidates block preparation without writing, merging or claiming success', async () => {
    const status = await preparationStatus({}, async (route) => {
        assert.equal(
            route,
            '/repos/diplodoc-platform/cli/pulls?state=open&base=master&per_page=100&page=1',
        );

        return [
            {number: 2360, head: {ref: 'codex/dependency-candidate-old'}},
            {number: 2400, head: {ref: 'ordinary-feature'}},
        ];
    });

    assert.equal(status.available, false);
    assert.deepEqual(status.candidates, [
        {number: 2360, url: 'https://github.com/diplodoc-platform/cli/pull/2360'},
    ]);
    assert.match(renderPreparationStatus(status), /blocked before build/);
    assert.match(renderPreparationStatus(status), /not successful verification/);
});

test('no open candidate permits preparation and malformed API data fails closed', async () => {
    const status = await preparationStatus({}, async () => []);

    assert.equal(status.available, true);
    await assert.rejects(() => preparationStatus({}, async () => null), /complete API array/);
    await assert.rejects(
        () => preparationStatus({}, async () => [{head: {ref: 'codex/dependency-candidate-bad'}}]),
        /Invalid open candidate/,
    );
});

function openPlans(entries) {
    const repo = {full_name: 'diplodoc-platform/cli'};
    const cli = {repo: 'cli', sha: 'a'.repeat(40), manifest: {name: '@diplodoc/cli'}};
    const pulls = [];
    const objects = new Map();
    for (const [index, {source, integration = true}] of entries.entries()) {
        const sha = String(index + 1).repeat(40);
        const plan = {
            schema: 2,
            toolSha: cli.sha,
            metapackageSha: cli.sha,
            cli,
            graph: [cli, source],
            readyBy: '2026-12-28T05:00:00Z',
            selected: [{...source, number: 3, baseSha: cli.sha, risk: 'low', profile: 'standard'}],
            cohort: {
                requests: [{repo: source.repo, number: 3}],
                ...(integration ? {integration} : {}),
            },
        };
        plan.id = planId(plan);
        const bytes = Buffer.from(JSON.stringify(plan));
        pulls.push({
            number: 2560 + index,
            state: 'open',
            user: {login: 'diplodoc-bot'},
            head: {repo, sha, ref: 'codex/dependency-candidate-' + plan.id},
            base: {repo, ref: 'master'},
        });
        objects.set('trees/' + sha, {
            truncated: false,
            tree: [{path: 'dependency-train', mode: '040000', type: 'tree', sha: sha + '-tree'}],
        });
        objects.set('trees/' + sha + '-tree', {
            truncated: false,
            tree: [{path: 'plan.json', mode: '100644', type: 'blob', sha}],
        });
        objects.set('blobs/' + sha, {
            size: bytes.length,
            encoding: 'base64',
            content: bytes.toString('base64'),
        });
        objects.set('commits/' + sha, {sha, parents: [{sha: cli.sha}]});
    }
    const request = async (route) =>
        route.includes('/pulls?') ? pulls : objects.get(route.split('/git/')[1]);
    return {request, pulls, objects};
}

const source = (repo) => ({repo, sha: 'b'.repeat(40), manifest: {name: '@diplodoc/' + repo}});
const morning = {cli: {sha: 'a'.repeat(40)}, selected: [{repo: 'components', number: 866}]};

test('Morning and independent manual checks coexist with multiple integration PRs', async () => {
    const {request} = openPlans([
        {source: source('openapi-extension')},
        {source: source('client')},
    ]);
    for (const plan of [morning, {...morning, cohort: {integration: true}}]) {
        const status = await preparationStatus(plan, request);
        assert.equal(status.available, true);
        assert.equal(status.replacement, null);
        assert.deepEqual(status.candidates, []);
        assert.match(renderPreparationStatus(status), /CLI #2560.*CLI #2561/);
    }
    const overlap = {
        ...morning,
        selected: [...morning.selected, {repo: 'client', number: 3, sha: 'c'.repeat(40)}],
    };
    const blocked = await preparationStatus(overlap, request);
    assert.equal(blocked.available, false);
    assert.deepEqual(
        blocked.candidates.map((p) => p.number),
        [2561],
    );
});

test('a normal train still blocks Morning even alongside an independent integration', async () => {
    const {request} = openPlans([
        {source: source('utils'), integration: false},
        {source: source('client')},
    ]);
    const status = await preparationStatus(morning, request);
    assert.equal(status.available, false);
    assert.deepEqual(
        status.candidates.map((p) => p.number),
        [2560],
    );
    assert.ok(
        (await preparationStatus({...morning, cohort: {integration: true}}, request)).available,
    );
});

test('an untrusted author or changed parent cannot bypass candidate isolation', async () => {
    const {request, pulls, objects} = openPlans([{source: source('client')}]);
    pulls[0].user.login = 'unknown';
    assert.equal((await preparationStatus(morning, request)).available, false);
    pulls[0].user.login = 'diplodoc-bot';
    objects.get('commits/' + pulls[0].head.sha).parents = [];
    await assert.rejects(() => preparationStatus(morning, request), assert.AssertionError);
});

module.exports = {tests};
