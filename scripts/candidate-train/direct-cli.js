'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const yaml = require('js-yaml');
const {fetchRequiredChecks, fetchCheckRuns, deriveChecksGreen} = require('../auto-merge');
const {OWNER, SHA, fileAt, github, pages} = require('./common');
const {requireDeepProfile} = require('./deep-profile');
const {assess} = require('./plan');
const {riskSelection} = require('./risk');
const {VERIFIER_APP_ID} = require('./verdict');

const CLI = `/repos/${OWNER}/cli`;
const INTERNAL = 'Internal check';
const URL = `https://github.com/${OWNER}/cli`;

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

async function inspectDirectCli({token, risk, number}, request, evidence) {
    const current = (await request(`${CLI}/branches/master`)).commit.sha;
    assert.match(current, SHA);
    const pulls = await pages(`${CLI}/pulls?state=open&base=master`, request);
    const sources = pulls.filter(
        (pr) => pr.user?.login === 'dependabot[bot]' && (!number || pr.number === number),
    );
    if (number) assert.equal(sources.length, 1, 'Expected one open Dependabot CLI PR');

    const registry = yaml.load(fs.readFileSync('dependency-policy.yml', 'utf8')).entries;
    const required = (await evidence.fetchRequiredChecks(token, OWNER, 'cli', 'master')).filter(
        ({context}) => context !== INTERNAL,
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
            assert.equal(pr.base.sha, current, 'Refresh against current master');
            assert.ok(pr.head.ref.startsWith('dependabot/'), 'Unexpected Dependabot branch');
            const [before, after, beforeLock, afterLock, files] = await Promise.all([
                load(current, 'package.json'),
                load(sha, 'package.json'),
                load(current, 'package-lock.json'),
                load(sha, 'package-lock.json'),
                pages(`${CLI}/pulls/${prNumber}/files`, request),
            ]);
            const assessment = assess(pr, files, before, after, beforeLock, afterLock, registry, {
                maxRisk: risk.maxRisk,
            });
            row.risk = assessment.maxRisk;
            if (risk.exact) assert.equal(row.risk, risk.exact, 'Different risk level');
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
                    profile: assessment.verificationProfile,
                },
                checks,
                request,
            );
            const latest = await request(`${CLI}/pulls/${prNumber}`);
            assert.ok(
                latest.state === 'open' && latest.base.sha === current && latest.head.sha === sha,
                'CLI pull request changed during inspection',
            );
            const check = internalCheck(checks, sha);
            if (Number.isSafeInteger(check?.id) && check.id > 0)
                row.checkUrl = `${URL}/runs/${check.id}`;
            row.status =
                check?.conclusion === 'action_required'
                    ? 'Ready for contributor to start Internal Check'
                    : check?.conclusion ||
                      check?.status ||
                      'No trusted Internal Check on this SHA yet';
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
    const rows = await inspectDirectCli(
        {token, risk: riskSelection(env, 'cohort'), number},
        (route) => github(route, {token}),
        {fetchRequiredChecks, fetchCheckRuns},
    );
    const lines = [
        '## Direct CLI Dependabot PRs',
        '',
        '| Source | Head | Risk | Internal Check readiness |',
        '| --- | --- | --- | --- |',
    ];
    for (const row of rows) {
        const status = row.status.replace(/[|\[\]<>\r\n]/g, ' ');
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

module.exports = {internalCheck, inspectDirectCli};
