'use strict';

const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {setTimeout: delay} = require('node:timers/promises');
const {OWNER, REPO, SHA, github, read, write} = require('./common');
const {planTrain} = require('./plan');
const {BOT, isPreparedSource, assertPreparedCommit} = require('./prepare-policy');
const {assertPreparedCI, assertPreparedDeepCI, assertAppPreparationCI} = require('./prepare-ci');
const {needsDeepProfile} = require('./deep-profile');
const {writeRefreshReceipt} = require('./refresh-receipt');
const {preparationStatus, renderPreparationStatus} = require('./open-candidate');
const {assertSourcesNotHeld} = require('./holds');

// GitHub can take over a minute to expose a successful rebase through the PR API.
const REBASE_HEAD_POLL_DELAYS_MS = [0, 1000, 2000, 4000, 8000, ...Array(11).fill(15000)];

const REBASE = `
mutation Rebase($id: ID!, $head: GitObjectID!) {
  updatePullRequestBranch(input: {
    pullRequestId: $id, expectedHeadOid: $head, updateMethod: REBASE
  }) {
    pullRequest { number headRefOid baseRefOid }
  }
}`;

function git(directory, args) {
    return execFileSync('git', ['-C', directory, ...args], {
        encoding: 'utf8',
        env: {
            PATH: process.env.PATH,
            GIT_CONFIG_GLOBAL: '/dev/null',
            GIT_CONFIG_NOSYSTEM: '1',
            GIT_TERMINAL_PROMPT: '0',
        },
        timeout: 60_000,
    }).trim();
}

function readTree(directory, sha) {
    return git(directory, ['rev-parse', `${sha}^{tree}`]);
}

function assertOnlyDependencyFiles(directory, base, tree) {
    const files = git(directory, ['diff-tree', '--no-commit-id', '--name-only', '-r', base, tree])
        .split('\n')
        .filter(Boolean);
    assert.ok(
        files.length && files.every((name) => ['package.json', 'package-lock.json'].includes(name)),
        'Expected a nonempty dependency-only patch',
    );
}

function prepareTree(directory, source) {
    assert.match(source.repo, REPO);
    for (const sha of [source.sha, source.baseSha, source.refreshTo]) assert.match(sha, SHA);
    const remote = `https://github.com/${OWNER}/${source.repo}.git`;
    git(directory, ['init', '--quiet', '--bare']);
    git(directory, ['fetch', '--quiet', '--no-tags', '--depth=2', remote, source.sha]);
    git(directory, ['fetch', '--quiet', '--no-tags', '--depth=1', remote, source.refreshTo]);
    const patchBase = source.patchBase || source.baseSha;
    assert.match(patchBase, SHA);
    assert.equal(git(directory, ['rev-parse', `${source.sha}^`]), patchBase);
    assertOnlyDependencyFiles(directory, patchBase, source.sha);
    const author = git(directory, ['show', '-s', '--format=%an%n%ae', source.sha]);

    const tree = git(directory, [
        'merge-tree',
        '--write-tree',
        `--merge-base=${patchBase}`,
        source.refreshTo,
        source.sha,
    ]);
    assert.match(tree, SHA);
    if (tree === readTree(directory, source.refreshTo)) return null;

    assertOnlyDependencyFiles(directory, source.refreshTo, tree);
    return async (sha) => {
        for (let attempt = 1; ; attempt++) {
            try {
                git(directory, ['fetch', '--quiet', '--no-tags', '--depth=2', remote, sha]);
                break;
            } catch (error) {
                if (attempt === 3) throw error;
                await delay(2_000 * attempt);
            }
        }
        assert.equal(git(directory, ['rev-parse', `${sha}^`]), source.refreshTo);
        assert.equal(readTree(directory, sha), tree, 'Rebase changed the expected tree');
        assert.equal(
            git(directory, ['show', '-s', '--format=%an%n%ae', sha]),
            author,
            'Rebase changed the commit author',
        );
    };
}

async function readSource(request, source, directCli = false) {
    assert.match(source.repo, REPO);
    if (directCli) assert.ok(source.repo === 'cli' && !source.prepared && source.refreshTo);
    else assert.ok(!['cli', 'vsc'].includes(source.repo));
    assert.ok(Number.isSafeInteger(source.number) && source.number > 0);
    assert.match(source.sha, SHA);
    assert.match(source.baseSha, SHA);
    const prefix = `/repos/${OWNER}/${source.repo}`;
    const pr = await request(`${prefix}/pulls/${source.number}`);
    const name = `${source.repo}#${source.number}`;

    assert.equal(pr.number, source.number);
    assert.equal(pr.state, 'open');
    assert.equal(pr.draft, false);
    if (source.prepared) assert.ok(isPreparedSource(pr));
    else assert.equal(pr.user.login, 'dependabot[bot]');
    assert.equal(pr.head.repo.full_name, `${OWNER}/${source.repo}`);
    assert.equal(pr.base.repo.full_name, `${OWNER}/${source.repo}`);
    assert.equal(pr.base.ref, 'master');
    assert.equal(pr.head.sha, source.sha, `${name}: head advanced`);
    assert.equal(pr.base.sha, source.baseSha, `${name}: base advanced`);
    const current = await request(`${prefix}/branches/master`);
    assert.equal(
        current.commit.sha,
        source.refreshTo || source.baseSha,
        `${name}: master advanced`,
    );

    if (source.refreshTo) {
        assert.match(source.refreshTo, SHA);
        if (source.prepared) {
            const workflows = await assertPreparedCI(source.repo, source.refreshTo, request);
            if (pr.user.login !== BOT) assertAppPreparationCI(source.repo, workflows, source);
            else if (needsDeepProfile(source)) assertPreparedDeepCI(source.repo, workflows);
        }
        assert.notEqual(source.refreshTo, source.baseSha);
        assert.ok(source.prepared || pr.head.ref.startsWith('dependabot/'));
        assert.equal(pr.commits, 1);
        assert.equal(pr.rebaseable, true);
        assert.match(pr.node_id, /^PR_[A-Za-z0-9_-]+$/);
        const commit = await request(`${prefix}/commits/${source.sha}`);
        assert.equal(commit.sha, source.sha);
        if (source.patchBase)
            assert.deepEqual(
                commit.parents.map((item) => item.sha),
                [source.patchBase],
            );
        if (source.prepared) assertPreparedCommit(pr, commit);
        else
            assert.equal(
                commit.author?.login,
                'dependabot[bot]',
                'Stale head was edited by another author',
            );
        // GitHub's server-side rebase creates an unsigned commit.
        for (const [repo, branch] of [
            [pr.base.repo.full_name, pr.base.ref],
            [pr.head.repo.full_name, pr.head.ref],
        ]) {
            const rules = await request(
                `/repos/${repo}/rules/branches/${encodeURIComponent(branch)}`,
            );
            assert.ok(
                !rules.some((rule) => rule.type === 'required_signatures'),
                `${name}: ${branch} requires signed commits`,
            );
        }
    }
    return pr.node_id;
}

async function readRebasedHead(source, id, request, sleep) {
    const name = `${source.repo}#${source.number}`;
    const route = `/repos/${OWNER}/${source.repo}/pulls/${source.number}`;

    // The mutation can succeed before GitHub returns the updated PR head.
    for (const wait of REBASE_HEAD_POLL_DELAYS_MS) {
        if (wait) await sleep(wait);
        const pr = await request(route);
        assert.equal(pr.node_id, id, `${name}: PR identity changed after rebase`);
        assert.equal(pr.state, 'open', `${name}: PR closed after rebase`);
        assert.equal(pr.draft, false, `${name}: PR became a draft after rebase`);
        assert.equal(pr.base.ref, 'master', `${name}: target branch changed after rebase`);
        assert.match(pr.head.sha, SHA);

        if (pr.head.sha === source.sha) continue;
        return {headRefOid: pr.head.sha, baseRefOid: pr.base.sha};
    }

    throw new Error(
        `${name}: GitHub did not expose a new head after rebase within the polling window. Previous SHA: ${source.sha}. Check the PR before running a fresh Refresh.`,
    );
}

async function checkBaseline(plan, request, directCli = false) {
    if (!directCli) {
        const metapackage = await request(`/repos/${OWNER}/diplodoc/branches/master`);
        assert.equal(metapackage.commit.sha, plan.metapackageSha, 'Metapackage advanced');
    }
    if (plan.cliSha) {
        const cli = await request(`/repos/${OWNER}/cli/branches/master`);
        assert.equal(cli.commit.sha, plan.cliSha, 'CLI advanced');
    }
    for (const item of plan.group ? plan.group.baseline : []) {
        assert.match(item.repo, REPO);
        assert.match(item.sha, SHA);
        const head = await request(`/repos/${OWNER}/${item.repo}/branches/master`);
        assert.equal(head.commit.sha, item.sha, `${item.repo}: baseline consumer advanced`);
    }
}

async function inTemporaryDirectory(run) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dependency-refresh-'));
    try {
        return await run(directory);
    } finally {
        try {
            fs.rmSync(directory, {recursive: true, force: true, maxRetries: 3});
        } catch (error) {
            if (error.code !== 'ENOTEMPTY') throw error;
            console.warn(`Refresh could not remove its temporary directory: ${error.message}`);
        }
    }
}

async function closeObsoleteSources(plan, request, prepare = prepareTree, report = () => {}) {
    assert.equal((await request('/user')).login, BOT);
    assert.ok(Array.isArray(plan.obsolete) && plan.obsolete.length);
    await checkBaseline(plan, request);

    const proved = [];
    for (const source of plan.obsolete) {
        assert.match(source.refreshTo, SHA);
        const id = await readSource(request, source);
        const verification = await inTemporaryDirectory((directory) => prepare(directory, source));
        assert.equal(verification, null, `${source.repo}#${source.number}: rebase is not empty`);
        proved.push({source, id});
    }
    assert.equal(new Set(proved.map(({id}) => id)).size, proved.length);

    for (const {source, id} of proved) {
        const route = `/repos/${OWNER}/${source.repo}/pulls/${source.number}`;
        await checkBaseline(plan, request);
        assert.equal(await readSource(request, source), id);
        // GitHub has no expected-head input when closing a pull request.
        const closed = await request(route, {method: 'PATCH', body: {state: 'closed'}});
        assert.equal(closed.node_id, id);
        assert.equal(closed.number, source.number);
        assert.equal(closed.state, 'closed');
        assert.equal(closed.merged, false);
        assert.equal(
            closed.head.sha,
            source.sha,
            `${source.repo}#${source.number}: head changed during close`,
        );
        report(
            source,
            source.sha,
            `Closed without merging: rebasing onto \`${source.refreshTo}\` is empty`,
        );
    }
}

async function applyRefresh(
    plan,
    request,
    prepare = prepareTree,
    report = () => {},
    sleep = delay,
    directCli = false,
) {
    if (!plan.group) return [];
    assert.equal((await request('/user')).login, BOT);
    const {sources} = plan.group;
    assert.ok(sources.length && sources.length <= 40);
    assert.equal(new Set(sources.map((item) => item.repo)).size, sources.length);

    return inTemporaryDirectory(async (directory) => {
        const refreshed = new Map(sources.map((source) => [source.repo, source]));
        const pending = [];
        await checkBaseline(plan, request, directCli);
        for (const [index, source] of sources.entries()) {
            const id = await readSource(request, source, directCli);
            if (!source.refreshTo) continue;

            const repoDirectory = fs.mkdtempSync(path.join(directory, `${index}-`));
            const verify = prepare(repoDirectory, source);
            assert.ok(verify, `${source.repo}#${source.number}: rebase is empty; rerun Refresh`);
            pending.push({source, id, verify});
        }
        for (const {source, id, verify} of pending) {
            await checkBaseline(plan, request, directCli);
            assert.equal(await readSource(request, source, directCli), id);
            const result = await request('/graphql', {
                method: 'POST',
                body: {query: REBASE, variables: {id, head: source.sha}},
            });
            assert.ok(
                !result.errors?.length,
                `${source.repo}#${source.number}: ${result.errors?.[0]?.message || 'Rebase failed'}`,
            );
            const pr = result.data?.updatePullRequestBranch?.pullRequest;
            assert.equal(pr?.number, source.number);
            assert.match(pr.headRefOid, SHA);
            const {headRefOid: head, baseRefOid: base} =
                pr.headRefOid === source.sha
                    ? await readRebasedHead(source, id, request, sleep)
                    : pr;
            assert.equal(
                base,
                source.refreshTo,
                `${source.repo}#${source.number}: GitHub rebased onto an unexpected master`,
            );

            report(source, head, 'Updated by GitHub');
            await verify(head);
            refreshed.set(source.repo, {...source, sha: head, baseSha: source.refreshTo});
            report(source, head, 'Verified identical update; CI pending');
        }
        return [...refreshed.values()];
    });
}

async function applyDirectCliRefresh(source, request, report, {prepare, sleep} = {}) {
    const plan = {cliSha: source.refreshTo, group: {sources: [source], baseline: []}};
    const [updated] = await applyRefresh(plan, request, prepare, report, sleep, true);
    return updated;
}

async function run(env) {
    const file = 'dependency-refresh-plan.json';
    const summary = (line) => fs.appendFileSync(env.GITHUB_STEP_SUMMARY, line + '\n');
    const command = process.argv[2];
    if (command === 'apply' || command === 'close') {
        assert.equal(env.GITHUB_REPOSITORY, `${OWNER}/infra`);
        assert.equal(env.GITHUB_REF, 'refs/heads/master');
        const plan = read(file);
        assert.equal(plan.toolSha, env.GITHUB_SHA);

        const request = (route, options) =>
            github(route, {...options, token: env.TRAIN_REFRESH_TOKEN});
        const report = (item, sha, result) =>
            summary(
                `- [${item.repo}#${item.number}](https://github.com/${OWNER}/${item.repo}/pull/${item.number}) @ \`${sha}\`: ${result}`,
            );
        if (command === 'close') {
            await closeObsoleteSources(plan, request, prepareTree, report);
            return;
        }

        if (plan.group)
            await assertSourcesNotHeld({cohort: plan.group}, plan.group.sources, request);
        const sources = await applyRefresh(plan, request, prepareTree, report);
        writeRefreshReceipt(plan, sources, env);
        return;
    }
    const collectPeers = env.DEPENDENCY_TRAIN_PEER_REVIEW_ENABLED === 'true';
    const plan = await planTrain(env, undefined, undefined, {
        collectPeers,
        ...refreshOptions(env),
        isEmptyRebase: (source) =>
            inTemporaryDirectory((directory) => prepareTree(directory, source) === null),
    });
    let blocked = false;
    if (plan.cliSha && plan.group) {
        const status = await preparationStatus({
            schema: 2,
            cli: {sha: plan.cliSha},
            cohort: {dependency: plan.group.dependency},
            selected: plan.group.sources,
        });
        if (!status.available) {
            summary(renderPreparationStatus(status));
            blocked = true;
            plan.group = null;
        }
    }
    if (plan.peerSeeds?.length && !blocked && !plan.group) {
        const {preparePeerGroup} = require('./peer-proposal');
        const {proposal, failures} = await preparePeerGroup(
            plan.peerSeeds,
            plan.holds,
            github,
            env.DEPENDENCY_TRAIN_REFRESH_TARGET,
        );
        plan.peerFailures = failures;
        for (const failure of failures)
            summary(
                '- Peer review: ' + failure.repo + ' / ' + failure.family + ' — ' + failure.reason,
            );
        if (proposal) {
            const {repo, baseSha, sources, targets} = proposal;
            plan.peerReview = {repo, baseSha, sources, targets};
            write('dependency-peer-review.json', proposal);
            summary(
                '### Manual peer migration: ' +
                    repo +
                    ' — ' +
                    targets.map((t) => t.name + '@' + t.version).join(', '),
            );
            summary(
                'Lock generation and npm ci dry-run passed. Separate review only; never a train receipt.',
            );
            fs.appendFileSync(env.GITHUB_OUTPUT, 'peer_repo=' + repo + '\n');
        }
    }
    write(file, plan);
    const missing = plan.group?.missing || [];
    fs.appendFileSync(
        env.GITHUB_OUTPUT,
        `found=${Boolean(plan.group)}\nmissing=${missing.map(({repo}) => repo).join(',')}\nblocked=${blocked}\n` +
            `obsolete=${!blocked && Boolean(plan.obsolete?.length)}\n`,
    );
    for (const source of plan.obsolete || []) {
        summary(
            `- ${source.repo}#${source.number}: empty rebase onto \`${source.refreshTo}\`, eligible for closure`,
        );
    }
    for (const {hold, reason} of plan.blockedGroups || []) {
        if (hold) summary(`- ${reason}`);
    }
    for (const item of plan.excluded || []) {
        if (item.project)
            summary(
                '- [' +
                    item.repo +
                    '#' +
                    item.number +
                    '](https://github.com/' +
                    OWNER +
                    '/' +
                    item.repo +
                    '/pull/' +
                    item.number +
                    ') — ' +
                    item.reason,
            );
    }
    if (!plan.group) {
        if (!plan.peerReview)
            summary('No eligible group selected. See the plan artifact for exclusions.');
        const pilots = new Map();
        for (const {reason} of plan.excluded) {
            const kind =
                /^Individual pilot required: (direct major|transitive major|added|removed|ignored|unknown) /.exec(
                    reason,
                )?.[1];
            if (kind) pilots.set(kind, (pilots.get(kind) || 0) + 1);
        }
        for (const [kind, count] of pilots) summary(`- Individual pilot: ${kind} — ${count}`);
        for (const {dependency, reason} of plan.preparationBlocked || [])
            summary(`- ${dependency.name}@${dependency.version}: ${reason}`);
        return;
    }
    const {dependency, risk, sources} = plan.group;
    summary(`### Refresh ${dependency.name}@${dependency.version} (${risk})\n`);
    for (const {repo, number} of plan.group.replacements || [])
        summary(
            `- Replace ${repo}#${number} with a fresh lockfile PR. Only the replacement enters the candidate.`,
        );
    if (plan.group.pinSeed) {
        const {repo, number} = plan.group.pinSeed;
        summary(
            `- Version source: ${repo}#${number}. The pin will be replaced by a separately verified bot PR.`,
        );
    }
    for (const item of missing) summary(`- ${item.repo}: prepare missing dependency update`);
    for (const item of sources) {
        summary(
            `- ${item.repo}#${item.number} @ \`${item.sha}\`: ${item.refreshTo ? 'needs rebase' : 'already current'}`,
        );
    }
}

function refreshOptions(env) {
    return {
        refresh: true,
        includeCurrent: env.DEPENDENCY_TRAIN_INLINE_REFRESH === 'true',
        prepareMissing: env.DEPENDENCY_TRAIN_PREPARE_MISSING === 'true',
        target: env.DEPENDENCY_TRAIN_REFRESH_TARGET || '',
    };
}

if (require.main === module) {
    run(process.env).catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
    });
}

module.exports = {
    applyDirectCliRefresh,
    applyRefresh,
    closeObsoleteSources,
    inTemporaryDirectory,
    refreshOptions,
};
