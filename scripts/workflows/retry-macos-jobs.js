'use strict';

const fs = require('node:fs');
const {githubData, githubRequest} = require('../github-request');

const owner = 'diplodoc-platform';
const allocationFailure =
    'The job was not acquired by Runner of type hosted even after multiple attempts';
const maxAttempts = 4; // Includes the original run and any manual retries.
const validId = (id) => Number.isSafeInteger(id) && id > 0;

async function* pages(get, path, key) {
    for (let page = 1; ; page++) {
        const response = await get(
            path + (path.includes('?') ? '&' : '?') + 'per_page=100&page=' + page,
        );
        const items = response[key];
        yield* items;
        if (items.length < 100) return;
    }
}

function eligibleRun(run) {
    return (
        validId(run.id) &&
        validId(run.run_attempt) &&
        run.run_attempt < maxAttempts &&
        run.status === 'completed' &&
        run.conclusion === 'failure' &&
        /^[a-f0-9]{40}$/.test(run.head_sha)
    );
}

function unassigned(job, run) {
    return (
        validId(job.id) &&
        job.run_id === run.id &&
        job.run_attempt === run.run_attempt &&
        job.head_sha === run.head_sha &&
        job.status === 'completed' &&
        job.conclusion === 'cancelled' &&
        job.runner_id === 0 &&
        !job.runner_name &&
        Array.isArray(job.steps) &&
        !job.steps.length &&
        Array.isArray(job.labels) &&
        job.labels.length === 1 &&
        /^macos-(latest|\d+)(-[a-z0-9]+)*$/i.test(job.labels[0])
    );
}

async function currentSource(get, path, run, item) {
    if (!run.head_branch) return false;
    if (run.event.startsWith('pull_request')) {
        const number = run.pull_requests?.[0]?.number;
        if (run.pull_requests?.length !== 1 || !validId(number)) return false;
        const pr = await get(path + '/pulls/' + number);
        if (pr.state !== 'open' || pr.head.sha !== run.head_sha || pr.head.ref !== run.head_branch)
            return;
        if (item) {
            const master = await get(path + '/branches/master');
            if (
                pr.draft !== false ||
                pr.base?.ref !== 'master' ||
                pr.base.sha !== item.baseSha ||
                master.commit.sha !== item.baseSha ||
                pr.head.repo?.full_name !== owner + '/' + item.repo ||
                pr.base.repo?.full_name !== owner + '/' + item.repo
            )
                return;
        }
        return {number, title: pr.title};
    }
    const commit = await get(path + '/commits/' + encodeURIComponent(run.head_branch));
    if (commit.sha === run.head_sha) return {title: run.display_title || run.head_branch};
}

async function capacityFailure(get, path, job) {
    const notes = await get(`${path}/check-runs/${job.id}/annotations`);
    return notes.some(
        (note) => note.annotation_level === 'failure' && note.message.startsWith(allocationFailure),
    );
}

// Morning already knows the exact required check. Never scan or retry sibling jobs here.
async function retrySourceJob(item, check, get, retry) {
    if (
        check.app?.id !== 15368 ||
        !validId(check.id) ||
        check.head_sha !== item.sha ||
        check.status !== 'completed' ||
        check.conclusion !== 'cancelled'
    )
        return;
    const path = `/repos/${owner}/${item.repo}`;
    const job = await get(`${path}/actions/jobs/${check.id}`);
    if (
        job.id !== check.id ||
        job.name !== check.name ||
        !validId(job.run_id) ||
        !validId(job.run_attempt) ||
        job.run_attempt >= maxAttempts ||
        !unassigned(job, {id: job.run_id, run_attempt: job.run_attempt, head_sha: item.sha}) ||
        !(await capacityFailure(get, path, job))
    )
        return;

    const url = `${path}/actions/runs/${job.run_id}`;
    const run = await get(url);
    if (
        run.id !== job.run_id ||
        run.head_sha !== item.sha ||
        run.event !== 'pull_request' ||
        run.pull_requests?.length !== 1 ||
        run.pull_requests[0].number !== item.number ||
        !validId(run.run_attempt) ||
        run.run_attempt < job.run_attempt
    )
        return;
    // A concurrent retry can become visible on the workflow before the new check exists.
    if (run.run_attempt > job.run_attempt) return {attempt: run.run_attempt, requested: false};
    if (run.status !== 'completed') return {waiting: true};
    if (!eligibleRun(run)) return;

    const source = await currentSource(get, path, run, item);
    if (!source) return;
    const latest = await get(url);
    if (latest.id !== run.id || latest.head_sha !== item.sha) return;
    if (latest.run_attempt > run.run_attempt)
        return {attempt: latest.run_attempt, requested: false};
    if (!eligibleRun(latest) || latest.run_attempt !== run.run_attempt) return;
    await retry(`${path}/actions/jobs/${job.id}/rerun`);
    return {attempt: run.run_attempt + 1, requested: true};
}

async function inspect(repo, run, get, retry) {
    const path = '/repos/' + owner + '/' + repo;
    const url = path + '/actions/runs/' + run.id;
    for await (const job of pages(get, url + '/jobs?filter=latest', 'jobs')) {
        if (!unassigned(job, run)) continue;
        if (!(await capacityFailure(get, path, job))) continue;

        // A manual rerun or a new commit may have arrived during discovery.
        const latest = await get(url);
        if (
            !eligibleRun(latest) ||
            latest.id !== run.id ||
            latest.run_attempt !== run.run_attempt ||
            latest.head_sha !== run.head_sha
        )
            return;

        const source = await currentSource(get, path, latest);
        if (!source) return;
        if (retry) await retry(`${path}/actions/jobs/${job.id}/rerun`);
        // GitHub starts a new attempt for the whole run. Do not submit a second job against the old attempt.
        return {source, jobId: job.id};
    }
}

function formatRetry(repo, run, {source, jobId}, live) {
    const base = `https://github.com/${owner}/${repo}`;
    const url = `${base}/actions/runs/${run.id}`;
    const attempt = run.run_attempt + 1;
    const link = live ? `${url}/attempts/${attempt}` : `${url}/job/${jobId}`;
    const action = `${live ? 'Requested' : 'Would request'} attempt ${attempt}/${maxAttempts}`;
    const label = source.number ? `${repo}#${source.number}` : repo;
    const ref = source.number ? `[${label}](${base}/pull/${source.number})` : label;
    // Untrusted PR titles must remain a single line of text in both outputs.
    const title = (source.title || '').replace(/\s+/gu, ' ').replaceAll('##[', '# #[').trim();
    const escaped = title.replace(/[&<>`*_~[\]\\!@|]/g, (c) => '&#' + c.charCodeAt(0) + ';');
    const sha = run.head_sha.slice(0, 8);
    return {
        log: `${label} ${title} (${sha}) — ${action} ${link}`,
        summary: `- ${ref} ${escaped} (\`${sha}\`) — ${live ? '[' + action + '](' + link + ')' : action + ' · [original job](' + link + ')'}`,
    };
}

async function scan({get, retry, log = () => {}, now = Date.now()}) {
    const since = encodeURIComponent(new Date(now - 24 * 60 * 60 * 1000).toISOString());
    const lines = [];
    let errors = 0;
    for await (const repo of pages(get, '/installation/repositories', 'repositories')) {
        if (
            repo.owner.login !== owner ||
            repo.archived ||
            repo.disabled ||
            !/^[a-zA-Z0-9._-]+$/.test(repo.name)
        )
            continue;
        // Never put private repository metadata in the public Actions summary.
        const visible = repo.private === false;
        const name = visible ? repo.name : 'Private repository';
        function report(message, summary = '- ' + message) {
            log(message);
            lines.push(summary);
        }
        const path = '/repos/' + owner + '/' + repo.name;
        try {
            const url = `${path}/actions/runs?status=failure&created=%3E%3D${since}`;
            for await (const run of pages(get, url, 'workflow_runs')) {
                if (!eligibleRun(run)) continue;
                try {
                    const match = await inspect(repo.name, run, get, retry);
                    if (!match) continue;
                    if (!visible) report('Private repository (details hidden)');
                    else {
                        const row = formatRetry(repo.name, run, match, Boolean(retry));
                        report(row.log, row.summary);
                    }
                } catch (error) {
                    if (error.status === 404) continue; // Removed run, ref or job.
                    errors++;
                    report(`${name}: run check failed (${error.status || 'API error'})`);
                }
            }
        } catch (error) {
            errors++;
            report(`${name}: scan failed (${error.status || 'API error'})`);
        }
    }
    return {lines, errors};
}

async function main() {
    const token = process.env.GH_TOKEN;
    const live = process.env.DRY_RUN === 'false' && process.env.GITHUB_ACTIONS === 'true';
    console.log(
        live ? 'Scanning for unassigned macOS jobs' : 'Dry run — no retries will be requested',
    );
    const {lines, errors} = await scan({
        log: console.log,
        get: (path) => githubData(token, path),
        retry: live
            ? async (path) => {
                  const response = await githubRequest(token, 'POST', path);
                  if (!response.ok) throw new Error('Retry rejected: HTTP ' + response.status);
              }
            : undefined,
    });
    const text = [
        '## macOS capacity retries — ' + (live ? 'requested' : 'dry run'),
        '',
        ...(lines.length ? lines : ['No eligible jobs.']),
        '',
    ].join('\n');
    console.log(lines.length ? `Scan complete. Errors: ${errors}` : 'No eligible jobs.');
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
    if (errors) process.exitCode = 1;
}

if (require.main === module)
    main().catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
    });

module.exports = {scan, retrySourceJob};
