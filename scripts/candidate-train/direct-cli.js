'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const yaml = require('js-yaml');
const {fetchRequiredChecks, fetchCheckRuns, deriveChecksGreen} = require('../auto-merge');
const {OWNER, SHA, fileAt, github, pages} = require('./common');
const {requireDeepProfile} = require('./deep-profile');
const {assess} = require('./plan');
const {applyDirectCliRefresh} = require('./refresh');
const {waitForRefreshedGroup} = require('./refresh-receipt');
const {riskSelection, riskWeight} = require('./risk');
const {VERIFIER_APP_ID} = require('./verdict');
const {holdMessage, matchingHoldTargets, readSourceHold} = require('./holds');

const CLI = `/repos/${OWNER}/cli`;
const INTERNAL = 'Internal check';
const URL = `https://github.com/${OWNER}/cli`;
const evidence = {fetchRequiredChecks, fetchCheckRuns};

const withoutInternal = (checks) => checks.filter(({context}) => context !== INTERNAL);

function internalCheck(checks, sha) {
    return checks.check_runs
        .filter(
            (check) =>
                check.name === INTERNAL &&
                check.app?.id === VERIFIER_APP_ID &&
                check.head_sha === sha,
        )
        .sort((a, b) => b.id - a.id)[0];
}

function heldCliUpdate(changes, holds) {
    const targets = changes.transitive.map(({change}) => ({name: change.name, version: change.to}));
    return matchingHoldTargets(targets, holds);
}

async function inspectDirectCli({token, risk, number, prepare, expected}, request, evidence) {
    const current = (await request(`${CLI}/branches/master`)).commit.sha;
    assert.match(current, SHA);
    const pulls = await pages(`${CLI}/pulls?state=open&base=master`, request);
    const sources = pulls.filter(
        (pr) => pr.user?.login === 'dependabot[bot]' && (!number || pr.number === number),
    );
    if (number) assert.equal(sources.length, 1, 'Expected one open Dependabot CLI PR');
    const holds = (
        await Promise.all(sources.map((pr) => readSourceHold('cli', pr, request)))
    ).filter(Boolean);

    const registry = yaml.load(fs.readFileSync('dependency-policy.yml', 'utf8')).entries;
    const required = withoutInternal(
        await evidence.fetchRequiredChecks(token, OWNER, 'cli', 'master'),
    );
    const load = (sha, name) => fileAt('cli', sha, name, request).then(JSON.parse);
    const pending = sources.map(async (pr) => {
        const {
            number: prNumber,
            head: {sha},
        } = pr;
        assert.match(sha, SHA);
        const row = {number: prNumber, sha, url: `${URL}/pull/${prNumber}`};

        try {
            const stale = pr.base.sha !== current;
            if (expected) {
                assert.equal(sha, expected.sha, 'Refreshed head changed');
                assert.equal(current, expected.baseSha, 'CLI master changed after refresh');
            }
            assert.ok(!stale || prepare, 'Refresh against current master');
            assert.ok(pr.head.ref.startsWith('dependabot/'), 'Unexpected Dependabot branch');
            const [before, after, beforeLock, afterLock, files] = await Promise.all([
                load(pr.base.sha, 'package.json'),
                load(sha, 'package.json'),
                load(pr.base.sha, 'package-lock.json'),
                load(sha, 'package-lock.json'),
                pages(`${CLI}/pulls/${prNumber}/files`, request),
            ]);
            const assessment = assess(pr, files, before, after, beforeLock, afterLock, registry, {
                maxRisk: risk.maxRisk,
            });
            row.risk = assessment.maxRisk;
            if (risk.exact) assert.equal(row.risk, risk.exact, 'Different risk level');
            const profile = assessment.verificationProfile;
            const changes = {direct: assessment.direct, transitive: assessment.transitive};
            const hold = heldCliUpdate(changes, holds);
            if (hold) {
                row.hold = hold;
                return row;
            }
            if (expected) {
                assert.equal(row.risk, expected.risk, 'Risk changed after refresh');
                assert.equal(
                    profile,
                    expected.profile,
                    'Verification profile changed after refresh',
                );
                assert.deepEqual(
                    changes,
                    expected.changes,
                    'Dependency updates changed after refresh',
                );
            }
            const checks = await evidence.fetchCheckRuns(token, OWNER, 'cli', sha);
            assert.ok(
                deriveChecksGreen(checks, required, sha, {allowUnboundPublisher: true}),
                'Required GitHub CI is not green',
            );
            await requireDeepProfile(
                {
                    repo: 'cli',
                    number: prNumber,
                    sha,
                    risk: row.risk,
                    profile,
                },
                checks,
                request,
            );
            const latest = await request(`${CLI}/pulls/${prNumber}`);
            assert.ok(
                latest.state === 'open' &&
                    latest.base.sha === pr.base.sha &&
                    latest.head.sha === sha,
                'CLI pull request changed during inspection',
            );
            if (stale) {
                assert.ok(
                    latest.rebaseable === true && latest.commits === 1,
                    'No safe single-commit rebase',
                );
                row.refresh = {
                    repo: 'cli',
                    number: prNumber,
                    sha,
                    baseSha: pr.base.sha,
                    refreshTo: current,
                    risk: row.risk,
                    profile,
                    changes,
                };
                row.status = 'Eligible for exact rebase';
                return row;
            }
            const check = internalCheck(checks, sha);
            if (Number.isSafeInteger(check?.id) && check.id > 0)
                row.checkUrl = `${URL}/runs/${check.id}`;
            row.status =
                check?.conclusion === 'action_required'
                    ? 'Ready for contributor to start Internal Check'
                    : check?.conclusion ||
                      check?.status ||
                      'No trusted Internal Check on this SHA yet';
            row.verified = true;
            row.ready = Boolean(
                check &&
                (check.status !== 'completed' ||
                    ['action_required', 'success'].includes(check.conclusion)),
            );
        } catch (error) {
            row.status = error.message.split('\n')[0];
        }
        return row;
    });
    const output = await Promise.all(pending);
    assert.equal(
        (await request(`${CLI}/branches/master`)).commit.sha,
        current,
        'CLI master changed during inspection',
    );
    return output;
}

function selectCliRefresh(rows) {
    if (rows.some(({ready}) => ready)) return undefined;
    return rows
        .flatMap(({refresh}) => (refresh ? [refresh] : []))
        .sort((a, b) => riskWeight(a.risk) - riskWeight(b.risk) || a.number - b.number)[0];
}

function cliRefreshAllowed(env) {
    if (env.DEPENDENCY_TRAIN_DIRECT_CLI_REFRESH !== 'true') return false;
    assert.equal(env.GITHUB_REPOSITORY, `${OWNER}/infra`);
    assert.equal(env.GITHUB_REF, 'refs/heads/master');
    assert.equal(
        env.GITHUB_WORKFLOW_REF,
        `${OWNER}/infra/.github/workflows/dependency-candidate-train.yml@refs/heads/master`,
    );
    assert.ok(['workflow_dispatch', 'schedule'].includes(env.GITHUB_EVENT_NAME));
    return true;
}

async function main(env = process.env) {
    assert.ok(
        !env.DEPENDENCY_TRAIN_COHORT_PRS &&
            !env.DEPENDENCY_TRAIN_COHORT_DEPENDENCY &&
            !env.DEPENDENCY_TRAIN_COHORT_TARGET &&
            !env.DEPENDENCY_TRAIN_TESTPACK_RUNS &&
            !env.DEPENDENCY_TRAIN_PROPOSAL_TARGET &&
            Number(env.DEPENDENCY_TRAIN_WAVE || 1) === 1,
        'Direct CLI selection accepts only risk and an optional original PR number',
    );
    const number = Number(env.DEPENDENCY_TRAIN_PR_NUMBER || '0');
    assert.ok(Number.isSafeInteger(number) && number >= 0);
    const token = env.GH_TOKEN;
    const request = (route, options) => github(route, {token, ...options});
    const risk = riskSelection(env, 'cohort');
    const prepare = cliRefreshAllowed(env);
    const rows = await inspectDirectCli({token, risk, number, prepare}, request, evidence);
    const stale = prepare && selectCliRefresh(rows);

    if (stale) {
        const pr = await request(`${CLI}/pulls/${stale.number}`);
        const sourceHold = await readSourceHold('cli', pr, request);
        const hold = sourceHold && heldCliUpdate(stale.changes, [sourceHold]);
        assert.ok(!hold, hold && holdMessage(hold));
        assert.ok(env.TRAIN_REFRESH_TOKEN, 'Missing the existing CLI refresh credential');
        const report = ({number: prNumber}, sha, status) => {
            fs.appendFileSync(
                env.GITHUB_STEP_SUMMARY,
                `- [CLI #${prNumber}](${URL}/pull/${prNumber}) @ \`${sha}\`: ${status}\n`,
            );
        };
        const updated = await applyDirectCliRefresh(
            stale,
            (route, options) => github(route, {...options, token: env.TRAIN_REFRESH_TOKEN}),
            report,
        );
        await waitForRefreshedGroup({sources: [updated]}, request, token, {
            evidence: {
                fetchCheckRuns,
                fetchRequiredChecks: async (...args) =>
                    withoutInternal(await fetchRequiredChecks(...args)),
            },
        });
        const [row] = await inspectDirectCli(
            {token, risk, number: updated.number, expected: updated},
            request,
            evidence,
        );
        assert.ok(row.verified, row.status);
        rows.splice(
            rows.findIndex(({number: prNumber}) => prNumber === row.number),
            1,
            row,
        );
    }
    const lines = [
        '## Direct CLI Dependabot PRs',
        '',
        '| Source | Head | Risk | Internal Check readiness |',
        '| --- | --- | --- | --- |',
    ];
    for (const row of rows) {
        const status = row.hold ? holdMessage(row.hold) : row.status.replace(/[|\[\]<>\r\n]/g, ' ');
        lines.push(
            `| [CLI #${row.number}](${row.url}) | \`${row.sha}\` | ${row.risk ?? '—'} | ${row.checkUrl ? `[${status}](${row.checkUrl})` : status} |`,
        );
    }
    fs.appendFileSync(env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');
}

if (require.main === module)
    main().catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
    });

module.exports = {cliRefreshAllowed, internalCheck, inspectDirectCli, selectCliRefresh};
