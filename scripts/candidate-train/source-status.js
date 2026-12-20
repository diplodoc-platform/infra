'use strict';

const assert = require('node:assert/strict');
const {OWNER, REPO, SHA, github} = require('./common');

const START = '<!-- dependency-train:source-status:start -->';
const END = '<!-- dependency-train:source-status:end -->';

// Display only fixed labels. API errors and workflow output can contain private or untrusted text.
const labels = {
    unknown: '⚪ Review unknown · merge not checked',
    pending: '⏳ Review approved · merge not checked',
    unchecked: '⚪ Merge not checked',
    review: '🚫 Required approval missing',
    changes: '🚫 Changes requested',
    human: '🚫 Human approval missing on this SHA',
    bot: '🚫 Automated approval missing on this SHA',
    ci: '🚫 Required CI not green',
    deep: '🚫 Deep verification not green',
    hold: '⏸️ On hold',
    stale: '🚫 Head or base changed',
    conflict: '🚫 Merge conflict',
    closed: '🚫 Closed without merge',
    gate: '🚫 GitHub merge gate blocked',
    blocked: '🚫 Blocked · see run',
    write: '🚫 Merge failed · see run',
    ready: '✅ Source checks passed',
    merged: '🟣 Merged',
};

function reviewStatus(item, pr) {
    if (!pr?.headRefOid || !pr.baseRefOid) return 'unknown';
    if (pr.headRefOid !== item.sha) return 'stale';
    if (pr.state === 'MERGED') return 'merged';
    if (pr.state === 'CLOSED') return 'closed';
    if (pr.baseRefOid !== item.baseSha) return 'stale';
    if (pr.reviewDecision === 'CHANGES_REQUESTED') return 'changes';
    if (pr.reviewDecision === 'REVIEW_REQUIRED') return 'review';
    if (pr.mergeStateStatus === 'DIRTY') return 'conflict';
    if (pr.mergeStateStatus === 'BLOCKED') return 'gate';
    if (pr.reviewDecision === 'APPROVED') return 'pending';
    return pr.reviewDecision === null ? 'unchecked' : 'unknown';
}

// This snapshot is advisory. Only the verified merge preflight can mark a source ready.
async function reviewRows(items, request) {
    const fields = items.map(({repo, number}, index) => {
        assert.match(repo, REPO);
        assert.ok(Number.isSafeInteger(number) && number > 0);
        return `r${index}:repository(owner:"${OWNER}",name:"${repo}"){pullRequest(number:${number}){state headRefOid baseRefOid reviewDecision mergeStateStatus}}`;
    });
    let data;
    try {
        ({data} = await request('/graphql', {
            method: 'POST',
            body: {query: 'query {' + fields.join(' ') + '}'},
        }));
    } catch {
        console.warn('Could not read the source review snapshot');
    }
    return items.map(({repo, number, sha, baseSha}, index) => ({
        repo,
        number,
        sha,
        status: reviewStatus({sha, baseSha}, data?.['r' + index]?.pullRequest),
    }));
}

function blocker(reason = '') {
    if (reason.includes('required review is missing')) return 'review';
    if (reason.includes('changes requested')) return 'changes';
    if (reason.includes('missing exact human approval')) return 'human';
    if (reason.includes('missing automated approval')) return 'bot';
    if (reason.includes('dependency-train:hold') || reason.endsWith(': held')) return 'hold';
    if (/source (head|base) changed/.test(reason)) return 'stale';
    if (reason.includes('required exact-head CI')) return 'ci';
    if (reason.includes('comparison is not green')) return 'deep';
    if (reason.includes('merge conflict')) return 'conflict';
    if (reason.includes('GitHub merge gate')) return 'gate';
    if (reason.includes('source merge failed')) return 'write';
    return 'blocked';
}

function mergeSnapshot(report) {
    const rows = report.readiness.map(({repo, number, sha, status, reason}) => ({
        repo,
        number,
        sha,
        status: status === 'blocked' ? blocker(reason) : status,
    }));
    return {
        number: report.candidate.number,
        sha: report.candidate.sha,
        trainId: report.trainId,
        phase: report.dryRun ? 'Preview' : 'Merge',
        failed: Boolean(report.error),
        rows,
    };
}

function statusBlock(rows, phase = 'Preparation', runId, failed = false) {
    const link = runId
        ? `[${phase}](https://github.com/${OWNER}/infra/actions/runs/${runId})`
        : phase;
    return [
        START,
        '',
        `**Source PRs** · ${link}${failed ? ' · **Operation blocked**' : ''}`,
        '',
        '| Source | Tested SHA | CI at selection | Last reported status |',
        '| --- | --- | --- | --- |',
        ...rows.map(({repo, number, sha, status = 'unknown'}) => {
            assert.match(repo, REPO);
            assert.ok(Number.isSafeInteger(number) && number > 0);
            assert.match(sha, SHA);
            assert.ok(Object.hasOwn(labels, status));
            const url = `https://github.com/${OWNER}/${repo}`;
            return `| [${repo}#${number}](${url}/pull/${number}) | [\`${sha.slice(0, 8)}\`](${url}/commit/${sha}) | Passed | ${labels[status]} |`;
        }),
        '',
        'This is a snapshot. Use **Preview candidates** to refresh the checks.',
        '',
        END,
    ].join('\n');
}

async function updateStatus(snapshot, request, env = process.env) {
    const {number, sha, trainId, rows, phase, failed} = snapshot;
    assert.equal(env.GITHUB_REPOSITORY, OWNER + '/infra');
    assert.equal(env.GITHUB_REF, 'refs/heads/master');
    assert.match(env.GITHUB_RUN_ID, /^[1-9]\d*$/);
    assert.ok(Number.isSafeInteger(number) && number > 0 && number === Number(env.CANDIDATE_PR));
    assert.match(sha, SHA);
    assert.match(trainId, /^[a-f0-9]{16}$/);
    assert.ok(['Approval', 'Preview', 'Merge'].includes(phase) && rows.length);
    const route = `/repos/${OWNER}/cli/pulls/${number}`;
    const pr = await request(route);
    assert.equal(pr.user?.login, 'diplodoc-bot');
    assert.equal(pr.number, number);
    assert.equal(pr.state, 'open');
    assert.equal(pr.head.repo.full_name, OWNER + '/cli');
    assert.equal(pr.base.repo.full_name, OWNER + '/cli');
    assert.equal(pr.base.ref, 'master');
    assert.equal(pr.head.ref, 'codex/dependency-candidate-' + trainId);
    assert.equal(pr.head.sha, sha);
    const start = pr.body.indexOf(START);
    const end = pr.body.indexOf(END);
    assert.ok(
        start >= 0 &&
            end > start &&
            start === pr.body.lastIndexOf(START) &&
            end === pr.body.lastIndexOf(END),
    );
    const body =
        pr.body.slice(0, start) +
        statusBlock(rows, phase, env.GITHUB_RUN_ID, failed) +
        pr.body.slice(end + END.length);
    if (body !== pr.body) await request(route, {method: 'PATCH', body: {body}});
}

if (require.main === module) {
    updateStatus(JSON.parse(process.env.SOURCE_SNAPSHOT), github).catch(() => {
        console.warn('::warning::Could not refresh the CLI candidate description');
    });
}

module.exports = {reviewRows, mergeSnapshot, statusBlock, updateStatus};
