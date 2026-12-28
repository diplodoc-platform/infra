'use strict';

const assert = require('node:assert/strict');
const {primaryDependency, declares} = require('./cohort');
const fs = require('node:fs');
const {isDeepStrictEqual} = require('node:util');
const {OWNER, SHA, github, pages, read, validatePlan} = require('./common');
const {readRefreshReceipt} = require('./refresh-receipt');
const {transitiveGroup} = require('./transitive');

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

/** Never infer the selection mode from an editable PR title, body or label. */
async function readOpenPlan(pr, request) {
    if (
        pr.state !== 'open' ||
        pr.user?.login !== 'diplodoc-bot' ||
        pr.head.repo?.full_name !== `${OWNER}/cli` ||
        pr.base?.repo?.full_name !== `${OWNER}/cli` ||
        pr.base.ref !== 'master' ||
        !SHA.test(pr.head.sha)
    )
        return null;

    const old = validatePlan(JSON.parse(await candidateFile(pr.head.sha, 'plan.json', request)));
    const commit = await request(`/repos/${OWNER}/cli/git/commits/${pr.head.sha}`);
    assert.equal(pr.head.ref, `codex/dependency-candidate-${old.id}`);
    assert.equal(commit.sha, pr.head.sha);
    assert.deepEqual(
        commit.parents.map(({sha}) => sha),
        [old.cli.sha],
    );

    return old;
}

// A rebase changes the SHA but does not make the same source PR independent.
function independentIntegration(old, plan) {
    if (!old || !(old.cohort?.integration || plan.cohort?.integration)) return false;
    return (
        old.selected.length > 0 &&
        plan.selected.length > 0 &&
        !old.selected.some(({repo, number}) =>
            plan.selected.some((item) => item.repo === repo && item.number === number),
        )
    );
}

/** Only replace a bot-owned immutable candidate for the exact selected group. */
function staleCandidate(pr, old, plan, receipt) {
    if (
        !old ||
        old.cohort?.integration ||
        plan.cohort?.integration ||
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
        assert.deepEqual(primaryDependency(plan), receipt.dependency);
        const primary = transitiveGroup(plan)
            ? plan.selected.filter((item) => !item.alignmentInputs)
            : plan.selected.filter(
                  ({repo, manifest}) =>
                      !plan.cohort.companions?.includes(repo) &&
                      (!plan.cohort.batch || declares(manifest, receipt.dependency.name)),
              );
        assert.deepEqual(
            sourceIdentities({selected: primary}),
            sourceIdentities({selected: receipt.sources}),
        );
    }
    const pulls = await pages(`/repos/${OWNER}/cli/pulls?state=open&base=master`, request);
    const active = pulls.filter((pr) => {
        assert.equal(typeof pr.head?.ref, 'string', 'Missing open PR branch evidence');

        return (
            pr.head.ref.startsWith('codex/dependency-candidate-') &&
            (currentNumber === undefined || pr.number !== currentNumber)
        );
    });
    const blockers = [];
    const independent = [];
    for (const pr of active) {
        const {number} = pr;
        assert.ok(Number.isSafeInteger(number) && number > 0, 'Invalid open candidate');
        const old = await readOpenPlan(pr, request);
        const link = {number, url: `https://github.com/${OWNER}/cli/pull/${number}`};
        if (independentIntegration(old, plan)) independent.push(link);
        else blockers.push({pr, old, link});
    }

    const [only] = blockers;
    const replacement =
        blockers.length === 1 ? staleCandidate(only.pr, only.old, plan, receipt) : null;

    return {
        available: blockers.length === 0 || replacement !== null,
        candidates: blockers.map(({link}) => link),
        independent,
        replacement,
    };
}

/** Report a blocker without treating an existing candidate as verified. */
function renderPreparationStatus(status) {
    const links = status.independent?.map(({number, url}) => `[CLI #${number}](${url})`);
    const note = links?.length ? `\nIndependent candidates left open: ${links.join(', ')}.\n` : '';
    return note + renderBlockers(status);
}

function renderBlockers(status) {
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

module.exports = {candidateFile, preparationStatus, renderPreparationStatus};
