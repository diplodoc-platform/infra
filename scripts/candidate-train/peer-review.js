'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const {github, OWNER, read, REPO, SHA, pages} = require('./common');
const {readSourceHold, matchingHoldTargets, HOLD_LABEL} = require('./holds');
const {canonicalInputs} = require('./prepare-lock');
const {assertPreparedCI, assertPreparedDeepCI} = require('./prepare-ci');
const {BOT, verifyRegistryChanges} = require('./prepare-policy');
const {writePreparedPull} = require('./prepare-publish');
const {families, peerBranch, migration, verifyMigration} = require('./peer-proposal');

// This job only reads data from the earlier credential-free step in this run.
// Never issue a refresh receipt or authorize a major upgrade for automatic merge.
async function publishReview(item, env, request = github, registry = fetch) {
    const {repo, baseSha, sources, targets, manifest, lock} = item;
    assert.equal(env.GITHUB_REF, 'refs/heads/master');
    assert.equal(env.GITHUB_REPOSITORY, OWNER + '/infra');
    assert.match(repo, REPO);
    assert.equal(repo, env.PEER_REPO);
    assert.match(baseSha, SHA);
    const get = (route) => request(route, {token: env.GH_TOKEN});
    const prefix = '/repos/' + OWNER + '/' + repo;
    assert.equal((await get(prefix + '/branches/master')).commit.sha, baseSha);
    const [before, original] = (await canonicalInputs(item, get)).map(JSON.parse);
    assert.ok(sources.length && sources.length <= 3);
    const family = families.find((set) => set.includes(targets[0].name));
    assert.deepEqual(migration(before, original, sources, family), {manifest, targets});
    verifyMigration(original, lock, manifest, targets, sources);
    assertPreparedDeepCI(repo, await assertPreparedCI(repo, baseSha, get));
    const pulls = await pages(prefix + '/pulls?state=open&base=master', get);
    for (const source of sources) {
        const pr = pulls.find((p) => p.number === source.number);
        assert.equal(source.repo, repo);
        assert.equal(pr?.user.login, 'dependabot[bot]');
        assert.equal(pr.draft, false);
        assert.equal(pr.head.repo.full_name, OWNER + '/' + repo);
        assert.match(source.sha, SHA);
        assert.equal(pr.head.sha, source.sha);
        assert.equal(pr.base.ref, 'master');
        assert.equal(pr.state, 'open');
        assert.ok(pr.head.ref.startsWith('dependabot/npm_and_yarn/'));
        assert.ok(!pr.labels.some((l) => l.name === HOLD_LABEL));
    }
    for (const pr of pulls) {
        const hold = await readSourceHold(repo, pr, get);
        if (hold) assert.ok(!matchingHoldTargets(targets, [hold]), 'Migration paused');
    }
    // Recheck target archives and peer ranges against the registry before any write.
    const packages = Object.fromEntries(
        targets.map(({name}) => {
            const key = 'node_modules/' + name;
            return [key, lock.packages[key]];
        }),
    );
    await verifyRegistryChanges(original, {packages}, targets[0], registry);
    const botRequest = (route, options) =>
        request(route, {...options, token: env.TRAIN_REFRESH_TOKEN});
    const appRequest = (route, options) =>
        request(route, {...options, token: env.TRAIN_GROUP_APP_TOKEN});
    const bot = await botRequest('/user');
    assert.equal(bot.login, BOT);
    assert.ok(Number.isSafeInteger(bot.id) && bot.id > 0);
    return writePreparedPull(
        item,
        {
            draft: true,
            branch: peerBranch(targets),
            title: 'chore(deps): review ' + targets.map((t) => t.name + '@' + t.version).join(', '),
            body:
                'Linked migration for manual review. Check CI and downstream compatibility before merging. Original updates stay open.\n\n' +
                sources.map((s) => '- #' + s.number + ' at `' + s.sha + '`').join('\n'),
        },
        bot,
        get,
        appRequest,
        botRequest,
    );
}

if (require.main === module)
    publishReview(read('dependency-peer-review.json'), process.env)
        .then(({repo, number}) => {
            fs.appendFileSync(
                process.env.GITHUB_STEP_SUMMARY,
                'Draft: https://github.com/' + OWNER + '/' + repo + '/pull/' + number + '\n',
            );
        })
        .catch((error) => {
            console.error(error.message);
            process.exitCode = 1;
        });
module.exports = {publishReview};
