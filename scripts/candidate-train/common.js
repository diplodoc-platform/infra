'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const {createHash} = require('node:crypto');
const {setTimeout: delay} = require('node:timers/promises');
const {buildEdges} = require('./model');
const {
    MAX_COHORT_SIZE,
    cohortIdentity,
    validateCohort,
    dependencyTargets,
    declares,
} = require('./cohort');
const {DEEP_PROFILES} = require('../dependency-verification-profiles');

const OWNER = 'diplodoc-platform';
const MAX_GROUP_ATTEMPTS = 3;

class CandidateResolutionMismatch extends Error {}
const SHA = /^[a-f0-9]{40}$/;
const REPO = /^[a-z0-9][a-z0-9-]*$/;
const SECTIONS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];
const digest = (data) => createHash('sha256').update(data).digest('hex');
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');

function planId(plan) {
    return digest(
        JSON.stringify({
            tool: plan.toolSha,
            meta: plan.metapackageSha,
            cli: plan.cli.sha,
            readyBy: plan.readyBy,
            selected: plan.selected.map(({repo, number, sha, baseSha}) => ({
                repo,
                number,
                sha,
                baseSha,
            })),
            ...cohortIdentity(plan),
        }),
    ).slice(0, 16);
}

// An independent target owns every consumer and affected build input except CLI.
function validateBatch(plan) {
    const {cohort, graph, selected} = plan;
    assert.ok(
        selected.every(
            ({risk, manualTestpack}) => ['low', 'medium'].includes(risk) && !manualTestpack,
        ),
        'Batch requires low or medium automatic sources',
    );
    const used = new Set();
    for (const {name} of dependencyTargets(cohort.dependency)) {
        const members = selected.filter((item) => declares(item.manifest, name));
        assert.ok(members.length, 'Missing batch target sources');
        const inputs = new Set(
            [
                ...graph.filter((item) => declares(item.manifest, name)),
                ...buildOrder(graph, members),
            ].map((item) => item.repo),
        );
        for (const repo of inputs) {
            if (['cli', 'vsc'].includes(repo)) continue;
            assert.ok(!used.has(repo), 'Overlapping batch input: ' + repo);
            used.add(repo);
        }
    }
}

function validatePlan(plan) {
    assert.ok(plan.schema === 1 || plan.schema === 2, 'Unsupported candidate plan schema');
    assert.match(plan.toolSha, SHA);
    assert.match(plan.metapackageSha, SHA);
    assert.match(plan.cli.sha, SHA);
    assert.equal(plan.cli.repo, 'cli');
    assert.ok(Number.isFinite(Date.parse(plan.readyBy)), 'Missing 08:00 Moscow readiness target');
    assert.ok(
        Array.isArray(plan.selected) &&
            plan.selected.length <= (plan.schema === 2 ? MAX_COHORT_SIZE : 3),
    );
    assert.ok(Array.isArray(plan.graph) && plan.graph.length <= 40);

    for (const item of [...plan.graph, ...plan.selected]) {
        assert.match(item.repo, REPO);
        assert.match(item.sha, SHA);
        assert.match(item.manifest.name, /^(?:@[a-z0-9][a-z0-9-]*\/)?[a-z0-9][a-z0-9._-]*$/);
    }
    assert.equal(new Set(plan.graph.map((item) => item.repo)).size, plan.graph.length);
    assert.equal(new Set(plan.graph.map((item) => item.manifest.name)).size, plan.graph.length);
    assert.equal(
        new Set(plan.selected.map((item) => item.repo)).size,
        plan.selected.length,
        'A selection repeats a repository',
    );
    assert.deepEqual(
        plan.cli,
        plan.graph.find((item) => item.repo === 'cli'),
    );

    for (const item of plan.selected) {
        assert.ok(Number.isSafeInteger(item.number) && item.number > 0);
        assert.match(item.baseSha, SHA);
        if (item.manualTestpack !== undefined) {
            const {id, attempt} = item.manualTestpack;
            assert.ok(
                plan.schema === 2 && item.risk !== 'low' && DEEP_PROFILES.includes(item.profile),
            );
            assert.ok(
                Number.isSafeInteger(id) && id > 0 && Number.isSafeInteger(attempt) && attempt > 0,
            );
            assert.deepEqual(item.manualTestpack, {id, attempt});
        }
        assert.deepEqual(
            plan.graph.find((node) => node.repo === item.repo),
            {repo: item.repo, sha: item.sha, manifest: item.manifest},
        );
    }
    if (plan.schema === 2) {
        assert.ok(plan.selected.length > 0);
        assert.equal(plan.selection, undefined, 'Cohorts cannot carry independent wave metadata');
        assert.equal(plan.inventory, undefined);
        assert.equal(plan.waves, undefined);
        validateCohort(plan);
        if (plan.cohort.batch) validateBatch(plan);
    } else assert.equal(plan.cohort, undefined, 'Cohorts require plan schema 2');
    if (plan.selection !== undefined || plan.inventory !== undefined || plan.waves !== undefined)
        validateWaves(plan);
    assert.equal(plan.id, planId(plan));
    return plan;
}

/** Validate diagnostic wave metadata without changing schema 1 source identities. */
function validateWaves(plan) {
    const {selection, inventory, waves} = plan;
    assert.ok(selection && Array.isArray(inventory) && Array.isArray(waves));
    assert.ok(inventory.length <= 2000 && waves.length <= 2000, 'Wave inventory is too large');
    assert.equal(selection.waveSize, 3);
    assert.equal(selection.totalWaves, waves.length);
    assert.equal(selection.eligibleCount, inventory.length);
    assert.ok(Number.isSafeInteger(selection.wave) && selection.wave > 0);
    assert.ok(selection.wave <= Math.max(1, waves.length), 'Selected wave is out of range');
    assert.ok(Array.isArray(selection.repositories) && selection.repositories.length <= 40);
    assert.equal(new Set(selection.repositories).size, selection.repositories.length);

    for (const repo of selection.repositories) {
        assert.match(repo, REPO);
        assert.notEqual(repo, 'cli');
        assert.ok(
            plan.graph.some((node) => node.repo === repo),
            `Unknown wave repository ${repo}`,
        );
    }

    const identity = ({repo, number, sha, baseSha, risk, profile}) => ({
        repo,
        number,
        sha,
        baseSha,
        risk,
        profile,
    });
    const bySource = (left, right) =>
        left.repo.localeCompare(right.repo) || left.number - right.number;
    const flattened = waves.flat();
    assert.equal(flattened.length, inventory.length);
    assert.equal(
        new Set(inventory.map((item) => `${item.repo}#${item.number}`)).size,
        inventory.length,
    );

    for (const item of inventory) {
        assert.ok(
            selection.repositories.includes(item.repo),
            'Candidate is outside the requested repositories',
        );
        assert.ok(Number.isSafeInteger(item.number) && item.number > 0);
        assert.match(item.sha, SHA);
        assert.match(item.baseSha, SHA);
        assert.equal(item.risk, 'low', 'Only low-risk candidates may enter a wave');
        assert.equal(typeof item.profile, 'string');
    }
    for (const wave of waves) {
        assert.ok(Array.isArray(wave) && wave.length > 0 && wave.length <= 3);
        assert.equal(
            new Set(wave.map((item) => item.repo)).size,
            wave.length,
            'A wave repeats a repository',
        );
    }
    assert.deepEqual(
        flattened.map(identity).sort(bySource),
        inventory.map(identity).sort(bySource),
    );
    assert.deepEqual(plan.selected.map(identity), waves[selection.wave - 1] || []);
}

function transientReadError(error) {
    return (
        error.name === 'TimeoutError' ||
        [
            'ECONNRESET',
            'ETIMEDOUT',
            'EAI_AGAIN',
            'UND_ERR_CONNECT_TIMEOUT',
            'UND_ERR_SOCKET',
        ].includes(error.cause?.code || error.code)
    );
}

// A 403 alone usually means permissions. Retry only with evidence of throttling.
async function retryDelay(response, attempt) {
    const {status, headers} = response;
    const hint = headers?.get('retry-after');
    const exhausted = headers?.get('x-ratelimit-remaining') === '0';
    if (status === 403 && !exhausted && hint == null) {
        const detail = await response.json().catch(() => null);
        if (!/\brate limit exceeded|secondary rate limit/i.test(detail?.message)) return;
    } else if (![403, 408, 429, 500, 502, 503, 504].includes(status)) return;

    const limited = status === 403 || status === 429;
    let wait = 1000 * 2 ** attempt;
    if (hint != null) {
        const retryAfter = /^\d+$/.test(hint) ? Number(hint) * 1000 : Date.parse(hint) - Date.now();
        if (!Number.isFinite(retryAfter)) return;
        wait = Math.max(wait, retryAfter);
    }
    const reset = exhausted && headers.get('x-ratelimit-reset');
    if (reset) {
        if (!/^\d+$/.test(reset)) return;
        wait = Math.max(wait, Number(reset) * 1000 - Date.now() + 1000);
    } else if (limited && hint == null) wait = 60_000 * 2 ** attempt;
    return wait;
}

async function github(
    route,
    {token = process.env.GH_TOKEN, method = 'GET', body, apiVersion} = {},
    {send = fetch, sleep = delay} = {},
) {
    assert.ok(route.startsWith('/repos/') || route === '/user' || route === '/graphql');
    const options = {
        method,
        headers: {
            Accept: 'application/vnd.github+json',
            'User-Agent': 'diplodoc-infra-candidate-train',
            ...(token ? {Authorization: `Bearer ${token}`} : {}),
            ...(apiVersion ? {'X-GitHub-Api-Version': apiVersion} : {}),
            'Content-Type': 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'error',
    };
    const operation = `GitHub ${method} ${route.split('?')[0]}`;
    let remaining = 180_000;
    for (let attempt = 0; ; attempt++) {
        let wait;
        let failure;
        try {
            const response = await send(`https://api.github.com${route}`, {
                ...options,
                signal: AbortSignal.timeout(30_000),
            });
            if (response.ok) return response.status === 204 ? null : await response.json();

            failure = new Error(`${operation}: HTTP ${response.status}`);
            failure.status = response.status;
            if (method === 'GET') {
                wait = await retryDelay(response, attempt);
                if (wait != null && !response.bodyUsed) await response.body?.cancel();
            }
        } catch (error) {
            // A write may already have reached GitHub, even after a timeout.
            if (method !== 'GET' || !transientReadError(error)) throw error;
            failure = error;
            wait = 1000 * 2 ** attempt;
        }
        if (wait == null || attempt >= 2 || wait > remaining) {
            if (wait != null && failure.status)
                failure.message += ` (retry in ${Math.ceil(wait / 1000)}s)`;
            throw failure;
        }
        remaining -= wait;
        console.warn(
            `${operation}: ${failure.status || failure.name}, retry ${attempt + 1}/2 in ${wait}ms`,
        );
        await sleep(wait);
    }
}

async function pages(route, request = github) {
    const result = [];
    for (let page = 1; page <= 20; page++) {
        const data = await request(
            `${route}${route.includes('?') ? '&' : '?'}per_page=100&page=${page}`,
        );
        assert.ok(Array.isArray(data), 'Expected a complete API array');
        result.push(...data);
        if (data.length < 100) return result;
    }
    throw new Error('API pagination limit exceeded');
}

async function fileAt(repo, sha, file, request = github) {
    assert.match(repo, REPO);
    assert.match(sha, SHA);
    assert.ok(['package.json', 'package-lock.json', '.gitmodules'].includes(file));
    const prefix = `/repos/${OWNER}/${repo}`;
    const tree = await request(`${prefix}/git/trees/${sha}`);
    assert.equal(tree.truncated, false);
    const entry = tree.tree.find((item) => item.path === file && item.type === 'blob');
    assert.ok(entry, `Missing ${repo}/${file}`);
    const blob = await request(`${prefix}/git/blobs/${entry.sha}`);
    assert.equal(blob.encoding, 'base64');
    assert.ok(blob.size < 8 * 1024 * 1024, 'Source metadata is too large');
    return Buffer.from(blob.content.replace(/\s/g, ''), 'base64').toString('utf8');
}

function buildOrder(graph, selected) {
    const byName = new Map(graph.map((item) => [item.manifest.name, item]));
    const edges = buildEdges(graph, selected);
    const reachable = new Set();
    const visit = (name) => {
        if (reachable.has(name)) return;
        reachable.add(name);
        edges(byName.get(name)).forEach(visit);
    };
    assert.ok(byName.has('@diplodoc/cli'));
    visit('@diplodoc/cli');

    const affected = new Set(selected.map((item) => item.manifest.name));
    for (const name of affected)
        assert.ok(reachable.has(name), `${name} is not in the CLI build graph`);
    let changed = true;
    while (changed) {
        changed = false;
        for (const item of graph) {
            if (
                reachable.has(item.manifest.name) &&
                !affected.has(item.manifest.name) &&
                edges(item).some((name) => affected.has(name))
            ) {
                affected.add(item.manifest.name);
                changed = true;
            }
        }
    }
    const ordered = [];
    const active = new Set();
    const done = new Set();
    function sort(name) {
        if (done.has(name) || !affected.has(name)) return;
        assert.ok(!active.has(name), 'Affected build graph contains a cycle');
        active.add(name);
        edges(byName.get(name)).forEach(sort);
        active.delete(name);
        done.add(name);
        ordered.push(byName.get(name));
    }
    sort('@diplodoc/cli');
    assert.equal(done.size, affected.size, 'An affected package does not reach CLI');
    return ordered;
}

module.exports = {
    MAX_GROUP_ATTEMPTS,
    CandidateResolutionMismatch,
    OWNER,
    SHA,
    REPO,
    SECTIONS,
    digest,
    read,
    write,
    validatePlan,
    github,
    pages,
    fileAt,
    buildOrder,
    planId,
};
