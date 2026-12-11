'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const {isDeepStrictEqual} = require('node:util');
const {OWNER, SHA, github, pages, read, validatePlan} = require('./common');
const {readRefreshReceipt} = require('./refresh-receipt');
const {dependencyTargets} = require('./cohort');

const HOLD_LABEL = 'dependency-train:hold';
const CLI = `/repos/${OWNER}/cli`;
const CLI_URL = `https://github.com/${OWNER}/cli`;
const CANDIDATE_PREFIX = 'codex/dependency-candidate-';

/** Read data as Git blobs, never following a symlink or executing the candidate. */
async function candidateFile(sha, name, request) {
    const prefix = `/repos/${OWNER}/cli`;
    const root = await request(`${prefix}/git/trees/${sha}`);
    assert.equal(root.truncated, false);
    const directory = root.tree.find((entry) => entry.path === 'dependency-train');
    assert.ok(
        directory?.type === 'tree' && directory.mode === '040000',
        'Missing candidate data directory',
    );
    const tree = await request(`${prefix}/git/trees/${directory.sha}`);
    assert.equal(tree.truncated, false);
    const entry = tree.tree.find((item) => item.path === name);
    assert.ok(
        entry?.type === 'blob' && entry.mode === '100644',
        'Candidate metadata must be a regular blob',
    );
    const blob = await request(`${prefix}/git/blobs/${entry.sha}`);
    assert.ok(blob.encoding === 'base64' && blob.size > 0 && blob.size < 8 * 1024 * 1024);
    return Buffer.from(blob.content.replace(/\s/g, ''), 'base64').toString('utf8');
}

function sourceIdentities(plan) {
    return plan.selected
        .map(({repo, number, sha, baseSha}) => ({repo, number, sha, baseSha}))
        .sort((a, b) => a.repo.localeCompare(b.repo));
}

function isTrainCandidate(pr) {
    return (
        pr.user?.login === 'diplodoc-bot' &&
        pr.head?.ref?.startsWith(CANDIDATE_PREFIX) &&
        pr.head.repo?.full_name === `${OWNER}/cli` &&
        pr.base?.repo?.full_name === `${OWNER}/cli` &&
        pr.base.ref === 'master' &&
        pr.merged !== true
    );
}

async function trainPlan(pr, request) {
    assert.match(pr.head.sha, SHA);
    const plan = validatePlan(JSON.parse(await candidateFile(pr.head.sha, 'plan.json', request)));
    const commit = await request(`${CLI}/git/commits/${pr.head.sha}`);
    assert.equal(pr.head.ref, `${CANDIDATE_PREFIX}${plan.id}`);
    assert.equal(commit.sha, pr.head.sha);
    assert.deepEqual(
        commit.parents.map(({sha}) => sha),
        [plan.cli.sha],
    );
    return plan;
}

function hasHoldLabel(pr) {
    return pr.labels?.some(({name}) => name === HOLD_LABEL) ?? false;
}

async function readHold(pr, request) {
    if (!hasHoldLabel(pr) || !isTrainCandidate(pr)) return null;

    const {cohort} = await trainPlan(pr, request);
    return cohort?.dependency ? {number: pr.number, dependency: cohort.dependency} : null;
}

async function candidateHolds(request = github) {
    // This is public CLI metadata. The Infra job token is scoped to a different repository.
    const entries = await pages(
        `${CLI}/issues?state=all&labels=${encodeURIComponent(HOLD_LABEL)}`,
        (route) => request(route, {anonymous: true}),
    );
    const holds = [];
    for (const entry of entries) {
        if (!entry.pull_request || entry.user?.login !== 'diplodoc-bot') continue;

        assert.ok(Number.isSafeInteger(entry.number) && entry.number > 0, 'Invalid held candidate');
        const candidate = await request(`${CLI}/pulls/${entry.number}`);
        assert.equal(candidate.number, entry.number);
        const hold = await readHold(candidate, request);
        if (hold) holds.push(hold);
    }
    return holds;
}

function matchingHoldTargets(targets, holds) {
    const versions = new Set(targets.map(({name, version}) => `${name}@${version}`));

    return holds.find(({dependency}) =>
        dependencyTargets(dependency).every(({name, version}) =>
            versions.has(`${name}@${version}`),
        ),
    );
}

function matchingHold(dependency, holds) {
    if (!dependency || !holds.length) return undefined;
    return matchingHoldTargets(dependencyTargets(dependency), holds);
}

function holdMessage({number, dependency}) {
    const versions = dependencyTargets(dependency)
        .map(({name, version}) => `${name}@${version}`)
        .join(', ');
    return `${versions} paused by ${HOLD_LABEL} on [CLI #${number}](${CLI_URL}/pull/${number})`;
}

function assertNotHeld(dependency, holds) {
    const hold = matchingHold(dependency, holds);
    assert.ok(!hold, hold && holdMessage(hold));
}

/** Only replace a bot-owned immutable candidate for the exact selected group. */
async function staleCandidate(pr, plan, request, receipt) {
    if (pr.state !== 'open' || !isTrainCandidate(pr) || !SHA.test(pr.head.sha)) return null;

    const old = await trainPlan(pr, request);
    if (
        old.cli.sha === plan.cli.sha ||
        old.schema !== plan.schema ||
        !isDeepStrictEqual(old.cohort?.dependency, plan.cohort?.dependency) ||
        (!isDeepStrictEqual(sourceIdentities(old), sourceIdentities(plan)) &&
            !isDeepStrictEqual(sourceIdentities(old), receipt?.previousSources))
    )
        return null;

    return {number: pr.number, sha: pr.head.sha, trainId: old.id};
}

/** Read open candidates before building and again in the publisher. */
async function preparationStatus(plan, request = github, currentNumber, receipt) {
    if (receipt?.previousSources) {
        assert.equal(plan.cli.sha, receipt.cliSha);
        assert.equal(plan.metapackageSha, receipt.metapackageSha);
        assert.deepEqual(plan.cohort.dependency, receipt.dependency);
        const primary = plan.selected.filter(({repo}) => !plan.cohort.companions?.includes(repo));
        assert.deepEqual(
            sourceIdentities({selected: primary}),
            sourceIdentities({selected: receipt.sources}),
        );
    }
    if (plan.cohort?.dependency)
        assertNotHeld(plan.cohort.dependency, await candidateHolds(request));
    const pulls = await pages(`${CLI}/pulls?state=open&base=master`, request);
    const active = [];
    for (const pr of pulls) {
        assert.equal(typeof pr.head?.ref, 'string', 'Missing open PR branch evidence');
        if (!pr.head.ref.startsWith(CANDIDATE_PREFIX)) continue;
        assert.ok(Number.isSafeInteger(pr.number) && pr.number > 0, 'Invalid open candidate');
        if (pr.number !== currentNumber && !(await readHold(pr, request))) active.push(pr);
    }
    const candidates = active.map(({number}) => ({number, url: `${CLI_URL}/pull/${number}`}));

    const replacement =
        active.length === 1 ? await staleCandidate(active[0], plan, request, receipt) : null;

    return {available: active.length === 0 || replacement !== null, candidates, replacement};
}

/** Report a blocker without treating an existing candidate as verified. */
function renderPreparationStatus(status) {
    if (status.replacement) {
        const [{number, url}] = status.candidates;
        return `\n[CLI #${number}](${url}) has a stale baseline. It will be closed only after the replacement is published.\n`;
    }
    if (status.available) return '\nNo open CLI candidate blocks preparation.\n';

    return (
        '\n### Preparation blocked before build\n\n' +
        status.candidates.map((pr) => `- [CLI #${pr.number}](${pr.url})`).join('\n') +
        '\n\nResolve the existing candidate before preparing another wave. ' +
        'Its presence is **not successful verification**; nothing was merged or closed.\n'
    );
}

if (require.main === module) {
    Promise.resolve()
        .then(() =>
            preparationStatus(
                validatePlan(read('train-plan.json')),
                github,
                undefined,
                readRefreshReceipt(process.env),
            ),
        )
        .then((status) => {
            fs.appendFileSync(
                process.env.GITHUB_OUTPUT,
                `available=${status.available}\nreplacing=${Boolean(status.replacement)}\n`,
            );
            fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, renderPreparationStatus(status));
        })
        .catch((error) => {
            console.error(error.message);
            process.exitCode = 1;
        });
}

module.exports = {
    HOLD_LABEL,
    assertNotHeld,
    candidateFile,
    candidateHolds,
    hasHoldLabel,
    holdMessage,
    matchingHold,
    matchingHoldTargets,
    preparationStatus,
    renderPreparationStatus,
};
