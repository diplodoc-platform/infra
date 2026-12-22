'use strict';

const assert = require('node:assert/strict');

const end = '<!-- /infra-distribution -->';
const marker = (id) => '<!-- infra-distribution:' + id + ' -->';
const owned = (issue, id) =>
    !issue.pull_request &&
    issue.user?.login === 'github-actions[bot]' &&
    issue.body?.includes(marker(id)) &&
    issue.body.includes(end);

// A partial rerun replaces only its own repositories. Both views use the latest attempt.
function record(statuses, row) {
    const previous = statuses.get(row.repo);
    if (!previous || row.attempt > previous.attempt) statuses.set(row.repo, row);
}

async function progress({github, context}) {
    const artifacts = await github.paginate(github.rest.actions.listWorkflowRunArtifacts, {
        ...context.repo,
        run_id: context.runId,
        per_page: 100,
    });
    const statuses = new Map();
    for (const {name} of artifacts) {
        const match = /^status-([1-9]\d*)-(updated|failed|skipped)-(\d+)-([a-z0-9-]+)$/.exec(name);
        if (!match) continue;
        const [, attempt, status, number, repo] = match;
        record(statuses, {repo, attempt: Number(attempt), status, pr_number: number});
    }
    return statuses;
}

function render(context, repos, statuses, final) {
    const pulls = [];
    const failed = [];
    const skipped = [];
    const waiting = [];
    for (const repo of [...repos].sort()) {
        const row = statuses.get(repo);
        if (!row && !final) {
            waiting.push(repo);
            continue;
        }
        const number = String(row?.pr_number || '');
        // Bare references in a task list let GitHub show current PR titles and states
        // after Actions stops, including merges made by hand. Never trust a payload URL.
        const hasPull = /^[1-9]\d*$/.test(number);
        if (hasPull) {
            pulls.push('- [ ] https://github.com/diplodoc-platform/' + repo + '/pull/' + number);
        }
        if (row?.status === 'skipped') skipped.push(repo);
        else if (row?.status !== 'updated' || !hasPull) failed.push(repo);
    }

    const run = 'https://github.com/diplodoc-platform/infra/actions/runs/' + context.runId;
    const lines = [
        marker(context.runId),
        `**${repos.length - waiting.length}/${repos.length} repositories processed** · [Distribution run](${run})`,
        '',
    ];
    for (const [label, group] of [
        ['Failed', failed],
        ['Waiting', waiting],
        ['No changes', skipped],
    ]) {
        if (group.length) lines.push('**' + label + '** · ' + group.join(', '), '');
    }
    if (pulls.length) lines.push('### Pull requests', '', ...pulls, '');
    lines.push(end);
    return lines.join('\n');
}

// Reuse the same issue for a rerun, but never mix two distributions of the same version.
async function start({github, context, core}, repos, version) {
    const {issues} = github.rest;
    assert.match(version, /^v?\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/);
    let issue;
    if (context.runAttempt > 1 || Number(process.env.GITHUB_RUN_ATTEMPT) > 1) {
        const matches = await github.paginate(issues.listForRepo, {
            ...context.repo,
            creator: 'github-actions[bot]',
            state: 'open',
            per_page: 100,
        });
        issue = matches.find((item) => owned(item, context.runId));
    }
    if (!issue) {
        ({data: issue} = await issues.create({
            ...context.repo,
            title: 'Infrastructure distribution ' + version + ' · run ' + context.runNumber,
            body: render(context, repos, new Map(), false),
        }));
    }
    core.setOutput('number', issue.number);
    core.notice('Track distribution: ' + issue.html_url);
    await core.summary.addRaw('[Track distribution and PRs](' + issue.html_url + ')\n').write();
}

async function update({github, context}, repos, statuses, number, final) {
    const {issues} = github.rest;
    const key = {...context.repo, issue_number: Number(number)};
    const {data: issue} = await issues.get(key);
    assert.ok(owned(issue, context.runId), 'Unexpected distribution issue');
    if (issue.state !== 'open') return;
    const previous = issue.body;
    const from = previous.indexOf(marker(context.runId));
    const to = previous.indexOf(end, from);
    assert.ok(to > from, 'Invalid distribution issue markers');
    const block = render(context, repos, statuses, final);
    // Matrix workers can finish out of order. Avoid replacing a newer snapshot
    // with an older one. The final report always reconciles all repositories.
    if (!final) {
        const count = Number(/\*\*(\d+)\//.exec(previous.slice(from, to))?.[1]);
        if (count > repos.filter((repo) => statuses.has(repo)).length) return;
    }
    const body = previous.slice(0, from) + block + previous.slice(to + end.length);
    if (body !== previous) await issues.update({...key, body});
}

module.exports = {start, update, progress, record};
