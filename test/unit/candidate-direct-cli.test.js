const assert = require('node:assert/strict');
const {
    cliRefreshAllowed,
    internalCheck,
    selectCliRefresh,
} = require('../../scripts/candidate-train/direct-cli');
const {applyDirectCliRefresh, applyRefresh} = require('../../scripts/candidate-train/refresh');
const {VERIFIER_APP_ID} = require('../../scripts/candidate-train/verdict');

const baseSha = 'a'.repeat(40);
const sha = 'b'.repeat(40);
const refreshTo = 'c'.repeat(40);
const rebased = 'd'.repeat(40);
const source = {repo: 'cli', number: 2478, sha, baseSha, refreshTo, risk: 'low'};

const tests = [
    {
        name: 'direct CLI links only the latest trusted check on the exact source SHA',
        fn() {
            const sha = 'a'.repeat(40);
            const run = {
                name: 'Internal check',
                head_sha: sha,
                app: {id: VERIFIER_APP_ID},
            };
            const expected = {...run, id: 2, conclusion: 'action_required'};
            assert.equal(
                internalCheck(
                    {
                        check_runs: [
                            {...run, id: 1, conclusion: 'success'},
                            expected,
                            {...run, id: 3, app: {id: 1}},
                            {...run, id: 4, name: 'Internal check (manual)'},
                            {...run, id: 5, head_sha: 'b'.repeat(40)},
                        ],
                    },
                    sha,
                ),
                expected,
            );
        },
    },
    {
        name: 'live CLI refresh accepts only the trusted Morning on infra/master',
        fn() {
            const env = {
                DEPENDENCY_TRAIN_DIRECT_CLI_REFRESH: 'true',
                GITHUB_REPOSITORY: 'diplodoc-platform/infra',
                GITHUB_REF: 'refs/heads/master',
                GITHUB_WORKFLOW_REF:
                    'diplodoc-platform/infra/.github/workflows/dependency-candidate-train.yml@refs/heads/master',
                GITHUB_EVENT_NAME: 'workflow_dispatch',
            };
            assert.equal(cliRefreshAllowed(env), true);
            assert.equal(
                cliRefreshAllowed({...env, DEPENDENCY_TRAIN_DIRECT_CLI_REFRESH: 'false'}),
                false,
            );
            assert.throws(() => cliRefreshAllowed({...env, GITHUB_REF: 'refs/heads/another'}));
            assert.throws(() => cliRefreshAllowed({...env, GITHUB_EVENT_NAME: 'pull_request'}));
        },
    },
    {
        name: 'CLI selects at most one low-risk stale source and skips refresh when a current check is ready',
        fn() {
            const rows = [{refresh: {...source, risk: 'medium', number: 1}}, {refresh: source}, {}];
            assert.equal(selectCliRefresh(rows), source);
            assert.equal(selectCliRefresh([...rows, {ready: true}]), undefined);
        },
    },
    {
        name: 'CLI uses the existing rebase mutation and exact tree proof outside the archive group path',
        async fn() {
            const repo = {full_name: 'diplodoc-platform/cli'};
            const prefix = `/repos/${repo.full_name}`;
            const pr = {
                number: source.number,
                node_id: 'PR_cli',
                user: {login: 'dependabot[bot]'},
                state: 'open',
                draft: false,
                rebaseable: true,
                commits: 1,
                base: {repo, ref: 'master', sha: baseSha},
                head: {repo, ref: 'dependabot/npm_and_yarn/cross-spawn', sha},
            };
            let mutationCount = 0;
            let verified;
            const request = async (route, options) => {
                if (route === '/user') return {login: 'diplodoc-bot'};
                if (route === `${prefix}/branches/master`) return {commit: {sha: refreshTo}};
                if (route === `${prefix}/pulls/${source.number}`) return pr;
                if (route === `${prefix}/commits/${sha}`) return {sha, author: pr.user};
                if (route.startsWith(`${prefix}/rules/branches/`)) return [];
                assert.equal(route, '/graphql');
                assert.deepEqual(options.body.variables, {id: pr.node_id, head: sha});
                assert.match(options.body.query, /updateMethod: REBASE/);
                mutationCount += 1;
                return {
                    data: {
                        updatePullRequestBranch: {
                            pullRequest: {
                                number: source.number,
                                headRefOid: rebased,
                                baseRefOid: refreshTo,
                            },
                        },
                    },
                };
            };
            const updated = await applyDirectCliRefresh(source, request, undefined, {
                prepare: (_directory, input) => {
                    assert.equal(input, source);
                    return async (newHead) => {
                        verified = newHead;
                    };
                },
            });
            assert.deepEqual(updated, {...source, sha: rebased, baseSha: refreshTo});
            assert.equal(verified, rebased);
            assert.equal(mutationCount, 1);

            await assert.rejects(
                applyDirectCliRefresh(source, request, undefined, {prepare: () => null}),
                /rebase is empty/,
            );
            await assert.rejects(
                applyRefresh({group: {sources: [source]}}, (route) =>
                    route === '/repos/diplodoc-platform/diplodoc/branches/master'
                        ? {commit: {}}
                        : request(route),
                ),
            );
            assert.equal(mutationCount, 1);
        },
    },
];
module.exports = {tests};
