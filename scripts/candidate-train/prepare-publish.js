'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const {OWNER, REPO, SHA, github, pages, fileAt, read} = require('./common');
const {assertSamePackageInputs} = require('./metapackage');
const {planTrain} = require('./plan');
const {applyRefresh, refreshOptions} = require('./refresh');
const {BOT, preparedBranch, isPreparedSource, verifyRegistryChanges} = require('./prepare-policy');
const {assertPreparedCI, assertAppPreparationCI} = require('./prepare-ci');
const {
    MAX_EXTRA_DEPENDENCIES,
    isAppPull,
    APP_RECONCILE_AUTHOR,
    APP_RECONCILE_AUTHOR_ID,
} = require('./reconcile-lock');
const {assertNoCompetingPull} = require('./prepare-plan');
const {readPolicy, canonicalInputs, validateProposal} = require('./prepare-lock');
const {writeRefreshReceipt} = require('./refresh-receipt');

async function currentMaster(request, {repo, baseSha}) {
    const current = await request(`/repos/${OWNER}/${repo}/branches/master`);
    assert.equal(current.commit.sha, baseSha, `${repo}: master advanced; rerun Refresh`);
}

async function publishLock(item, {dependency, pinSeed, replacements}, request, appRequest) {
    const prefix = `/repos/${OWNER}/${item.repo}`;
    const branch = preparedBranch(dependency);
    const previous = replacements?.find(({repo}) => repo === item.repo);
    await currentMaster(request, item);
    const competing = await pages(`${prefix}/pulls?state=open&base=master`, request);
    const readSource = (repo, sha, file) => fileAt(repo, sha, file, request);
    await assertNoCompetingPull(
        item.repo,
        dependency.name,
        competing,
        readSource,
        request,
        pinSeed,
        {
            baseSha: item.baseSha,
            dependency,
            retarget: replacements?.some((item) => !item.baseSha),
            recovery: previous?.baseSha ? previous : undefined,
        },
    );
    if (previous) {
        const original = competing.find(({number}) => number === previous.number);
        assert.equal(original?.head.sha, previous.sha, 'Dependabot source advanced');
        assert.equal(original.user.login, 'dependabot[bot]');
    }
    return writePreparedPull(
        item,
        {
            branch,
            title: `chore(deps): align ${dependency.name} at ${dependency.version}`,
            previous,
            body:
                'This change completes a coordinated dependency group. Morning checks this exact head and the other group members before any candidate build.' +
                (pinSeed
                    ? `\n\nDependabot source: ${OWNER}/${pinSeed.repo}#${pinSeed.number}.`
                    : '') +
                (previous
                    ? `\n\nReplaces #${previous.number} after the verified group merges.`
                    : ''),
        },
        request,
        appRequest,
    );
}

async function writePreparedPull(
    item,
    {branch, title, body, previous, draft = false},
    request,
    appRequest,
) {
    const prefix = `/repos/${OWNER}/${item.repo}`;
    // Never recreate deliberately closed PRs for this target.
    const existingPulls = await pages(
        `${prefix}/pulls?state=all&head=${OWNER}:${encodeURIComponent(branch)}`,
        request,
    );
    assert.equal(existingPulls.length, 0, `${item.repo}: a PR already exists for this branch`);
    const base = await request(`${prefix}/git/commits/${item.baseSha}`);
    const tree = await appRequest(`${prefix}/git/trees`, {
        method: 'POST',
        body: {
            base_tree: base.tree.sha,
            tree: [
                {
                    path: 'package-lock.json',
                    mode: '100644',
                    type: 'blob',
                    content: JSON.stringify(item.lock, null, 2) + '\n',
                },
                ...(item.manifest
                    ? [
                          {
                              path: 'package.json',
                              mode: '100644',
                              type: 'blob',
                              content: JSON.stringify(item.manifest, null, 2) + '\n',
                          },
                      ]
                    : []),
            ],
        },
    });
    assert.match(tree.sha, SHA);
    const commit = await appRequest(`${prefix}/git/commits`, {
        method: 'POST',
        body: {
            message: previous
                ? `${title}\n\nReplaces-Dependabot: #${previous.number} ${previous.sha}`
                : title,
            tree: tree.sha,
            parents: [item.baseSha],
        },
    });
    let head = commit.sha;
    assert.match(head, SHA);
    try {
        await currentMaster(request, item);
        await appRequest(`${prefix}/git/refs`, {
            method: 'POST',
            body: {ref: `refs/heads/${branch}`, sha: head},
        });
    } catch (error) {
        if (error.status !== 422) throw error;
        const ref = await request(`${prefix}/git/ref/heads/${branch}`);
        head = ref.object.sha;
        assert.match(head, SHA);
        const existing = await request(`${prefix}/git/commits/${head}`);
        assert.deepEqual(
            existing.parents.map(({sha}) => sha),
            [item.baseSha],
        );
        assert.equal(existing.tree.sha, tree.sha, 'Existing branch has a different lockfile');
        const prior = await request(`${prefix}/commits/${head}`);
        assert.equal(prior.sha, head);
        assert.equal(prior.author?.login, APP_RECONCILE_AUTHOR);
        assert.equal(prior.author?.id, APP_RECONCILE_AUTHOR_ID);
    }
    await currentMaster(request, item);
    const pr = await appRequest(`${prefix}/pulls`, {
        method: 'POST',
        body: {
            head: branch,
            base: 'master',
            draft,
            title,
            body,
        },
    });
    assert.ok(isAppPull(pr) && isPreparedSource(pr), 'Unexpected prepared App PR');
    assert.equal(pr.state, 'open');
    assert.equal(pr.draft, draft);
    assert.equal(pr.head.ref, branch);
    assert.equal(pr.head.sha, head);
    assert.equal(pr.head.repo?.full_name, `${OWNER}/${item.repo}`);
    assert.equal(pr.base.sha, item.baseSha);
    return {repo: item.repo, number: pr.number, sha: head, baseSha: item.baseSha};
}

function preparedAppRequest(env, request) {
    assert.equal(`${env.TRAIN_GROUP_APP_SLUG}[bot]`, APP_RECONCILE_AUTHOR);
    assert.ok(env.TRAIN_GROUP_APP_TOKEN, 'Missing prepared PR App token');
    return (route, options) => request(route, {...options, token: env.TRAIN_GROUP_APP_TOKEN});
}

async function publishPreparation(plan, locks, env, request = github, hooks = {}) {
    assert.equal(env.GITHUB_REPOSITORY, `${OWNER}/infra`);
    assert.equal(env.GITHUB_REF, 'refs/heads/master');
    assert.equal(plan.toolSha, env.GITHUB_SHA);
    const options = refreshOptions(env);
    assert.ok(options.prepareMissing);
    const {canonicalPlan = planTrain, refresh = applyRefresh, checkCI = assertPreparedCI} = hooks;
    const reader = (route, options) => request(route, {...options, token: env.GH_TOKEN});
    const botRequest = (route, options) =>
        request(route, {...options, token: env.TRAIN_REFRESH_TOKEN});
    const appRequest = preparedAppRequest(env, request);
    const canonical = await canonicalPlan(env, reader, undefined, options);
    await assertSamePackageInputs(plan.metapackageSha, canonical.metapackageSha, reader);
    assert.deepEqual(canonical.group, plan.group, 'Selection changed; rerun Refresh');

    const {group} = canonical;
    assert.ok(group?.missing?.length && group.missing.length === locks.length);
    assert.equal(env.DEPENDENCY_TRAIN_MISSING_REPOS, group.missing.map(({repo}) => repo).join(','));
    const registry = readPolicy();
    const assessments = [];
    const additional = new Set();
    for (const [i, item] of locks.entries()) {
        assert.match(item.repo, REPO);
        assert.match(item.baseSha, SHA);
        assert.deepEqual({repo: item.repo, baseSha: item.baseSha}, group.missing[i]);
        await currentMaster(reader, item);
        const workflowTree = await checkCI(item.repo, item.baseSha, reader);
        const [manifest, lock] = await canonicalInputs(item, reader);
        const original = JSON.parse(lock);
        const assessment = validateProposal(
            item,
            group,
            JSON.parse(manifest),
            original,
            item.lock,
            registry,
            env.DEPENDENCY_TRAIN_MAX_RISK || 'low',
            item.manifest,
        );
        assertAppPreparationCI(item.repo, workflowTree, {
            risk: assessment.maxRisk,
            profile: assessment.verificationProfile,
        });
        const recovery = group.replacements?.some((r) => r.repo === item.repo && r.baseSha);
        const children = await verifyRegistryChanges(
            original,
            item.lock,
            group.dependency,
            fetch,
            recovery,
        );
        for (const name of children) additional.add(name);
        assert.ok(
            additional.size <= MAX_EXTRA_DEPENDENCIES,
            'Too many extra dependencies in the group',
        );
        assessments.push(assessment);
    }

    const bot = await botRequest('/user');
    assert.equal(bot.login, BOT);
    assert.ok(Number.isSafeInteger(bot.id) && bot.id > 0);
    const report = hooks.report || (() => {});
    const sources = group.sources.length
        ? await refresh(canonical, botRequest, undefined, (item, sha, result) =>
              report(`${item.repo}#${item.number} @ ${sha}: ${result}`),
          )
        : [];
    for (const [index, item] of locks.entries()) {
        const source = await publishLock(item, group, reader, appRequest);
        const {maxRisk: risk, verificationProfile: profile} = assessments[index];
        sources.push({...source, risk, profile});
        report(`Opened https://github.com/${OWNER}/${item.repo}/pull/${source.number}`);
    }
    return sources;
}

if (require.main === module) {
    const plan = read('dependency-refresh-plan.json');
    publishPreparation(plan, read('dependency-refresh-locks.json'), process.env, github, {
        report: (message) => fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- ${message}\n`),
    })
        .then((sources) => writeRefreshReceipt(plan, sources, process.env))
        .catch((error) => {
            console.error(error.message);
            process.exitCode = 1;
        });
}

module.exports = {publishPreparation, writePreparedPull, preparedAppRequest};
