'use strict';

const yaml = require('js-yaml');
const {latestRequiredRun} = require('../auto-merge');
const {OWNER, SHA} = require('./common');

const ACTIONS = 15368;
const platforms = ['ubuntu-latest', 'windows-latest', 'macos-latest'];

async function workflowSet(repo, sha, request) {
    const prefix = `/repos/${OWNER}/${repo}`;
    const tree = await request(`${prefix}/git/trees/${sha}?recursive=1`);
    if (tree.truncated !== false) return;
    const entries = tree.tree.filter(({path}) => path.startsWith('.github/workflows/'));
    const read = async (name) => {
        const file = entries.find(({path}) => path === '.github/workflows/' + name);
        if (!file || file.type !== 'blob' || file.mode !== '100644' || !SHA.test(file.sha)) return;
        const blob = await request(`${prefix}/git/blobs/${file.sha}`);
        if (blob.encoding !== 'base64' || !(blob.size < 65536)) return;
        return yaml.load(Buffer.from(blob.content, 'base64').toString(), {
            schema: yaml.JSON_SCHEMA,
        });
    };
    const job = (await read('tests.yml'))?.jobs?.test;
    const matrix = job?.strategy?.matrix;
    if (
        job?.name ||
        !Array.isArray(matrix?.os) ||
        matrix.os.length !== platforms.length ||
        !platforms.every((os) => matrix.os.includes(os)) ||
        Object.keys(matrix).length !== 2 ||
        !Array.isArray(matrix['node-version']) ||
        matrix['node-version'].length !== 1
    )
        return;
    return {
        version: String(matrix['node-version'][0]),
        storybook: entries.some(({path}) => path === '.github/workflows/pr-storybook.yml'),
        read,
    };
}

// This evidence permits only re-running CI on a stale Dependabot source.
// Never rename a check on the new head or count absent jobs as successful.
async function canRetryChecks(pr, current, checks, required, request) {
    if (!required.length || !Array.isArray(checks?.check_runs)) return false;
    const runs = checks.check_runs;
    const finished = (run) =>
        run?.status === 'completed' && ['success', 'failure'].includes(run.conclusion);
    const missing = [];
    for (const check of required) {
        const run = latestRequiredRun(runs, check, pr.head.sha, {allowUnboundPublisher: true});
        if (finished(run)) continue;
        if (
            runs.some((job) => job.name === check.context) ||
            ![null, ACTIONS].includes(check.appId)
        )
            return false;
        missing.push(check.context);
    }
    if (!missing.length) return true;
    if (
        missing.length < platforms.length ||
        (checks.total_count !== undefined && checks.total_count !== runs.length)
    )
        return false;
    const repo = pr.base.repo.name;
    const [before, after] = await Promise.all(
        [pr.base.sha, current].map((sha) => workflowSet(repo, sha, request)),
    );
    if (
        !before ||
        !after ||
        !/^\d+\.\d+\.\d+$/.test(before.version) ||
        !/^\d+$/.test(after.version) ||
        Number(before.version.split('.')[0]) >= Number(after.version)
    )
        return false;
    const matrix = (version) => platforms.map((os) => `test (${os}, ${version})`);
    const expected = matrix(after.version);
    if (
        missing.includes('Build Storybook') &&
        !before.storybook &&
        (await after.read('pr-storybook.yml'))?.jobs?.build_storybook?.name === 'Build Storybook'
    )
        expected.push('Build Storybook');
    return (
        missing.length === expected.length &&
        expected.every((name) => missing.includes(name)) &&
        matrix(before.version).every((context) => {
            const matches = runs.filter(
                (job) => job.name === context && job.head_sha === pr.head.sha,
            );
            return matches.length === 1 && matches[0].app?.id === ACTIONS && finished(matches[0]);
        })
    );
}

module.exports = {canRetryChecks};
