const assert = require('node:assert/strict');
const {approvalNotice, approveVerified} = require('../../scripts/candidate-train/approve');
const {approvalRepositories} = require('../../scripts/candidate-train/approval-scope');
const {automaticMergeAllowed} = require('../../scripts/candidate-train/verified-automation');
const {mergeTrain, readinessNotice} = require('../../scripts/candidate-train/merge');
const {fixture} = require('./candidate-merge.test');

const tests = [];
const test = (name, fn) => tests.push({name, fn});

function approvalFixture(repositories = 'alpha,beta') {
    const f = fixture();
    const reviews = new Map();
    const writes = [];
    for (const {repo} of f.plan.selected) {
        const pr = f.pulls.get(repo);
        pr.user = {login: 'dependabot[bot]'};
        pr.head.ref = 'dependabot/npm_and_yarn/shared-1.1.0';
        reviews.set(repo, []);
    }
    const env = {
        ...f.environment,
        GITHUB_REPOSITORY: 'diplodoc-platform/infra',
        GITHUB_REF: 'refs/heads/master',
        GITHUB_ACTOR: 'diplodoc-app[bot]',
        CANDIDATE_SHA: f.candidate.sha,
        VERIFIER_CHECK_ID: '10',
        DEPENDENCY_TRAIN_BOT_APPROVAL_REPOSITORIES: repositories,
    };
    const request = (route, options) => {
        const repo = route.split('/')[3];
        if (route.includes('/files?')) {
            return [{filename: 'package-lock.json', status: 'modified'}];
        }
        if (route.includes('/reviews?')) return reviews.get(repo);
        return f.request(route, options);
    };
    const writer = (user) => async (route, options) => {
        if (route === '/user') return {login: 'diplodoc-bot'};

        const repo = route.split('/')[3];
        const {method, body} = options;
        assert.equal(method, 'POST');
        assert.equal(body.event, 'APPROVE');
        assert.equal(body.commit_id, f.pulls.get(repo).head.sha);
        const review = {
            user,
            state: 'APPROVED',
            commit_id: body.commit_id,
        };
        reviews.get(repo).push(review);
        writes.push(route);
        return review;
    };

    const bot = writer({login: 'diplodoc-bot'});
    const app = writer({login: 'diplodoc-app[bot]', id: 238451397});
    return {
        f,
        env,
        writes,
        reviews,
        scope: () => approveVerified(env, request, undefined, f.evidence),
        run: () => approveVerified(env, request, bot, f.evidence, app),
        merge: (live = true) =>
            mergeTrain(
                {...env, DEPENDENCY_TRAIN_MERGE_APPROVED: String(live)},
                request,
                f.evidence,
            ),
    };
}

test('approved train reviews exact Dependabot heads only once', async () => {
    const {run, writes} = approvalFixture();
    const initial = await run();
    assert.equal(initial.length, 2);
    assert.ok(initial.every(({alreadyApproved}) => !alreadyApproved));
    assert.ok((await run()).every(({alreadyApproved}) => alreadyApproved));
    assert.equal(writes.length, 2);
    assert.ok(writes.every((route) => route.endsWith('/reviews')));
});

test('prepared bot PRs keep their separate review while native Dependabot PRs are approved', async () => {
    const {f, run, writes} = approvalFixture();
    const pr = f.pulls.get('beta');
    pr.user.login = 'diplodoc-bot';
    pr.base.repo.name = 'beta';
    pr.head.ref = `codex/dependency-group-${'a'.repeat(24)}`;
    const results = await run();

    assert.equal(results[1].repo, 'beta');
    assert.equal(results[1].skippedSelfReview, true);
    assert.equal(writes.length, 1);
    assert.match(writes[0], /\/alpha\/pulls\/\d+\/reviews$/);
});

test('all approves a verified group of supported repositories', async () => {
    const {run, writes} = approvalFixture('all');

    assert.deepEqual(
        (await run()).map(({repo}) => repo),
        ['alpha', 'beta'],
    );
    assert.equal(writes.length, 2);
});

test('all uses the build graph and preserves approval exclusions', () => {
    const {plan} = fixture();
    for (const repo of ['algolia-extension', 'vsc', 'infra', 'unrelated']) {
        const name = `@diplodoc/${repo}`;
        plan.graph.push({repo, manifest: {name, version: '1.0.0'}});
        if (repo !== 'unrelated') plan.cli.manifest.dependencies[name] = '*';
    }

    assert.deepEqual(
        [...approvalRepositories(' all ', plan.graph)],
        ['algolia-extension', 'alpha', 'beta'],
    );
    assert.deepEqual([...approvalRepositories('cli,vsc,infra,alpha', plan.graph)], ['alpha']);
    assert.equal(approvalRepositories('', plan.graph).size, 0);
    assert.throws(() => approvalRepositories('alpha,all', plan.graph), /cannot be combined/);
});

for (const [name, mutate, error, repositories] of [
    [
        'new head',
        ({f}) => {
            f.pulls.get('beta').head.sha = '9'.repeat(40);
        },
        /Expected values/,
    ],
    [
        'new CLI baseline',
        ({f}) => {
            f.cliBase = '9'.repeat(40);
        },
        /cli baseline changed/,
    ],
    [
        'red CI',
        ({f}) => {
            f.badCi = 'beta';
        },
        /exact-head CI/,
        'all',
    ],
    [
        'new Internal Check',
        ({f}) => {
            f.checks.push({...f.checks[0], id: 11});
        },
        /superseded/,
    ],
    [
        'closed candidate',
        ({f}) => {
            f.pulls.get('cli').state = 'closed';
        },
        /candidate is closed/,
    ],
    [
        'bot-owned PR',
        ({f}) => {
            f.pulls.get('beta').user.login = 'diplodoc-bot';
        },
        /native Dependabot/,
    ],
    [
        'review requested changes',
        ({f}) => {
            f.review = 'CHANGES_REQUESTED';
        },
        /requested changes/,
    ],
    [
        'pilot disabled',
        ({env}) => {
            env.DEPENDENCY_TRAIN_BOT_APPROVAL_REPOSITORIES = '';
        },
        /pilot repository list/,
    ],
    [
        'outside pilot scope',
        ({env}) => {
            env.DEPENDENCY_TRAIN_BOT_APPROVAL_REPOSITORIES = 'alpha';
        },
        /outside/,
    ],
    [
        'wrong actor',
        ({env}) => {
            env.GITHUB_ACTOR = 'someone';
        },
        /diplodoc-app/,
    ],
]) {
    test(`approval writes nothing after ${name}`, async () => {
        const context = approvalFixture(repositories);
        mutate(context);
        await assert.rejects(context.run(), error);
        assert.deepEqual(context.writes, []);
    });
}

function automaticFixture() {
    const context = approvalFixture('all');
    const {env, f} = context;
    Object.assign(env, {
        GITHUB_WORKFLOW_REF:
            'diplodoc-platform/infra/.github/workflows/approve-verified-dependabot.yml@refs/heads/master',
        REQUEST_ACTION: 'merge',
        AUTOMATIC_CANDIDATE_SHA: env.CANDIDATE_SHA,
        AUTOMATIC_CHECK_ID: env.VERIFIER_CHECK_ID,
        DEPENDENCY_TRAIN_AUTOMERGE_ENABLED: 'true',
    });
    for (const name of ['Quality', 'Dependency Review']) {
        f.checks.push({...f.checks[0], name, app: {id: 15368}});
    }
    const prepared = f.pulls.get('beta');
    prepared.user.login = 'diplodoc-bot';
    prepared.base.repo.name = 'beta';
    prepared.head.ref = `codex/dependency-group-${'a'.repeat(24)}`;
    return context;
}

test('automatic Preview reports exact failing CLI checks before a snapshot exists', async () => {
    const {env, f, merge, run} = automaticFixture();
    await run();
    const names = ['test (macos-latest, 24)', 'integration test (macos-latest, 24)'];
    f.evidence.fetchRequiredChecks = async () => names.map((context) => ({context, appId: 15368}));
    for (const name of names) {
        const check = {
            ...f.checks.find((c) => c.name === 'Quality'),
            name,
            id: 20,
            conclusion: 'cancelled',
        };
        f.checks.push(check, {...check, id: 21, head_sha: '0'.repeat(40), conclusion: 'success'});
    }
    await assert.rejects(merge(false), (error) => {
        const notice = readinessNotice(undefined, error, env);
        assert.equal(notice.candidateNumber, f.candidate.number);
        assert.equal(notice.candidateSha, f.candidate.sha);
        assert.equal(notice.trainId, f.plan.id);
        assert.equal(notice.requestCheckId, 0);
        assert.equal(
            notice.reason,
            'CLI checks: test macos-latest 24 - cancelled / integration test macos-latest 24 - cancelled',
        );
        for (const key of [
            'AUTOMATIC_CANDIDATE_SHA',
            'CONFIRM_TRAIN_ID',
            'AUTOMATIC_CHECK_ID',
            'CANDIDATE_PR',
        ]) {
            const stale = readinessNotice(undefined, error, {...env, [key]: '99'});
            assert.equal(stale.candidateSha, undefined);
            assert.equal(stale.trainId, undefined);
        }
        return true;
    });
    assert.deepEqual(f.writes, []);
});

test('missing Dependency Review cannot be replaced by another publisher or an older passing run', async () => {
    const {env, f, merge, run} = automaticFixture();
    await run();
    const check = f.checks.find((c) => c.name === 'Dependency Review');
    check.app = {id: 123};
    await assert.rejects(merge(false), /Dependency Review - missing/);
    check.app = {id: 15368};
    f.checks.push({...check, id: 30, conclusion: 'failure'});
    await assert.rejects(merge(false), /Dependency Review - failure/);
    assert.equal(readinessNotice(undefined, new Error('unverified'), env).candidateSha, undefined);
    assert.deepEqual(f.writes, []);
});

test('verified opt-in approves mixed sources independently and merges only their exact heads', async () => {
    const {scope, run, merge, f, reviews, writes} = automaticFixture();
    assert.deepEqual(await scope(), {
        repositories: ['cli', 'diplodoc', 'alpha', 'beta'],
        sources: ['alpha', 'beta'],
        trainId: f.plan.id,
        risk: f.plan.selected[0].risk,
        automatic: true,
    });
    await run();
    await run();
    assert.equal(writes.length, 2);
    assert.equal(reviews.get('alpha')[0].user.login, 'diplodoc-bot');
    assert.equal(reviews.get('beta')[0].user.login, 'diplodoc-app[bot]');
    assert.equal((await merge(false)).operator.automatic, true);
    assert.deepEqual(f.writes, []);
    assert.equal((await merge()).complete, true);
    assert.deepEqual(
        f.writes.map(({repo, body}) => [repo, body.sha]),
        f.plan.selected.map(({repo, sha}) => [repo, sha]),
    );
    assert.equal(f.pulls.get('cli').state, 'open');
});

function preparedAppFixture() {
    const ctx = automaticFixture();
    ctx.f.pulls.get('beta').user = {login: 'diplodoc-app[bot]', id: 238451397};
    return ctx;
}

test('the CODEOWNER bot approves exact App and Dependabot heads once, including companion PRs', async () => {
    const {f, run, merge, reviews, writes} = preparedAppFixture();
    f.plan.cohort.companions = ['beta'];
    await run();
    await run();
    assert.equal(writes.length, 2);
    for (const {repo, sha} of f.plan.selected) {
        assert.equal(reviews.get(repo)[0].user.login, 'diplodoc-bot');
        assert.equal(reviews.get(repo)[0].commit_id, sha);
    }
    assert.equal((await merge(false)).operator.automatic, true);
    assert.equal((await merge()).complete, true);
});

test('the bot reviews verified App PRs even when merge remains manual', async () => {
    const {env, run, scope, reviews} = preparedAppFixture();
    env.DEPENDENCY_TRAIN_AUTOMERGE_ENABLED = 'false';
    assert.equal((await scope()).automatic, false);
    await run();
    assert.equal(reviews.get('beta')[0].user.login, 'diplodoc-bot');
});

test('App groups cannot bypass source identity, exact reviews or required CODEOWNER approval', async () => {
    for (const change of [
        (pr) => {
            pr.user.id = 1;
        },
        (pr) => {
            pr.head.repo.full_name = 'other/beta';
        },
        (pr) => {
            pr.head.ref += 'x';
        },
        (pr) => {
            pr.base.ref = 'other';
        },
    ]) {
        const {f, run, writes} = preparedAppFixture();
        change(f.pulls.get('beta'));
        await assert.rejects(run());
        assert.deepEqual(writes, []);
    }
    for (const change of [
        (ctx) => {
            ctx.f.review = 'REVIEW_REQUIRED';
        },
        (ctx) => {
            ctx.reviews.get('beta')[0].commit_id = '0'.repeat(40);
        },
        (ctx) => {
            ctx.reviews.get('beta')[0].user = {login: 'diplodoc-app[bot]', id: 238451397};
        },
    ]) {
        const ctx = preparedAppFixture();
        await ctx.run();
        change(ctx);
        await assert.rejects(ctx.merge());
        assert.deepEqual(ctx.f.writes, []);
    }
});

test('merge remains manual by default and respects the lower of both ceilings', async () => {
    const {scope} = approvalFixture();
    assert.equal((await scope()).automatic, false);
    const {env} = automaticFixture();
    const {plan} = fixture('high');
    env.DEPENDENCY_TRAIN_MAX_RISK = 'critical';
    assert.equal(automaticMergeAllowed(env, plan), false);
    env.DEPENDENCY_TRAIN_AUTOMERGE_MAX_RISK = 'medium';
    assert.equal(automaticMergeAllowed(env, plan), false);
    env.DEPENDENCY_TRAIN_AUTOMERGE_MAX_RISK = 'high';
    assert.equal(automaticMergeAllowed(env, plan), true);
    env.DEPENDENCY_TRAIN_MAX_RISK = 'low';
    assert.equal(automaticMergeAllowed(env, plan), false);
    env.DEPENDENCY_TRAIN_AUTOMERGE_MAX_RISK = 'unknown';
    assert.throws(() => automaticMergeAllowed(env, plan), /Unknown candidate risk/);
});

for (const [name, change] of [
    [
        'disabled',
        ({env}) => {
            delete env.DEPENDENCY_TRAIN_AUTOMERGE_ENABLED;
        },
    ],
    [
        'other caller',
        ({env}) => {
            env.GITHUB_WORKFLOW_REF = 'manual';
        },
    ],
    [
        'other actor',
        ({env}) => {
            env.GITHUB_ACTOR = 'maintainer';
        },
    ],
    [
        'different candidate',
        ({env}) => {
            env.AUTOMATIC_CANDIDATE_SHA = '0'.repeat(40);
        },
    ],
    [
        'changed train',
        ({env}) => {
            env.CONFIRM_TRAIN_ID = '0'.repeat(16);
        },
    ],
    [
        'revoked scope',
        ({env}) => {
            env.DEPENDENCY_TRAIN_BOT_APPROVAL_REPOSITORIES = 'beta';
        },
    ],
    [
        'superseded Internal Check',
        ({f}) => {
            f.checks.push({...f.checks[0], id: 11});
        },
    ],
    [
        'failed Internal Check',
        ({f}) => {
            f.checks[0].conclusion = 'failure';
        },
    ],
    [
        'operator receipt',
        ({env}) => {
            env.REQUEST_CHECK_ID = '9';
        },
    ],
    [
        'closed CLI PR',
        ({f}) => {
            f.pulls.get('cli').state = 'closed';
        },
    ],
    [
        'red CI',
        ({f}) => {
            f.badCi = 'beta';
        },
    ],
    [
        'failed CLI Dependency Review',
        ({f}) => {
            f.checks.find(({name}) => name === 'Dependency Review').conclusion = 'failure';
        },
    ],
    [
        'missing CLI required checks',
        ({f}) => {
            f.checks.find(({name}) => name === 'Quality').head_sha = '0'.repeat(40);
        },
    ],
    [
        'stale review',
        ({reviews}) => {
            reviews.get('alpha')[0].commit_id = '0'.repeat(40);
        },
    ],
    [
        'dismissed review',
        ({reviews}) => {
            reviews.get('beta')[0].state = 'DISMISSED';
        },
    ],
    [
        'wrong App identity',
        ({reviews}) => {
            reviews.get('beta')[0].user.id = 1;
        },
    ],
    [
        'missing required review',
        ({f}) => {
            f.review = 'REVIEW_REQUIRED';
        },
    ],
    [
        'hold',
        ({f}) => {
            f.pulls.get('beta').labels = [{name: 'dependency-train:hold'}];
            f.sourceHolds.set('beta', f.plan.cohort.dependency);
        },
    ],
]) {
    test(`automatic merge fails before any write after ${name}`, async () => {
        const context = automaticFixture();
        await context.run();
        change(context);
        await assert.rejects(context.merge());
        assert.deepEqual(context.f.writes, []);
    });
}

test('a hold before automatic approval prevents any review', async () => {
    const {f, run, writes} = automaticFixture();
    f.pulls.get('beta').labels = [{name: 'dependency-train:hold'}];
    f.sourceHolds.set('beta', f.plan.cohort.dependency);
    await assert.rejects(run(), /paused/);
    assert.deepEqual(writes, []);
});

test('a replaced verdict after the first write stops the remaining automatic merges', async () => {
    const {run, merge, f} = automaticFixture();
    await run();
    const request = f.request;
    f.request = async (route, options) => {
        const response = await request(route, options);
        if (options?.method === 'PUT') f.checks.push({...f.checks[0], id: 11});
        return response;
    };
    await assert.rejects(merge(), /superseded/);
    assert.deepEqual(
        f.writes.map(({repo}) => repo),
        ['alpha'],
    );
});

test('approval notice binds the actual decision to the exact candidate without credentials', async () => {
    const {scope, f, env} = automaticFixture();
    for (const automatic of [true, false]) {
        env.DEPENDENCY_TRAIN_AUTOMERGE_ENABLED = String(automatic);
        const wire = approvalNotice(await scope(), {...env, GH_TOKEN: 'not-for-publication'});
        const prefix =
            '::notice file=scripts/candidate-train/approve.js,title=Dependency train approval::';
        assert.ok(wire.startsWith(prefix));
        assert.deepEqual(JSON.parse(wire.slice(prefix.length)), {
            schema: 1,
            candidateNumber: f.candidate.number,
            candidateSha: f.candidate.sha,
            checkId: 10,
            trainId: f.plan.id,
            risk: f.plan.selected[0].risk,
            automatic,
        });
    }
});

module.exports = {tests};
