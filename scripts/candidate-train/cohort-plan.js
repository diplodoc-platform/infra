'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const yaml = require('js-yaml');
const {OWNER, SHA, fileAt, pages, planId, validatePlan, buildOrder} = require('./common');
const {metapackageBaseline} = require('./metapackage');
const {
    integrationRequests,
    parseCohort,
    PACKAGE,
    declares,
    validateDependencyTargets,
} = require('./cohort');
const {repositoryTargets} = require('./waves');
const {deriveChecksGreen} = require('../auto-merge');
const {groupRisk} = require('./risk');
const {runtimeArtifacts} = require('./artifacts');
const {integrationDrift} = require('./dependency-delta');
const {requireDeepProfile} = require('./deep-profile');
const {parseManualTestpackRuns, verifyManualTestpack} = require('./manual-testpack');
const {MAX_EXTRA_DEPENDENCIES, reconciliationSeed} = require('./reconcile-lock');
const {readReconciledInput} = require('./reconcile-source');
const {agreeOnLines, transitiveVersions} = require('./lock-evolution');
const {transitiveInput} = require('./transitive');
const {assertTransitiveSource} = require('./prepare-policy');

/** Select the entire explicit group or fail; this path is unavailable to schedules. */
async function planCohort(
    env,
    request,
    evidence,
    {
        graphAt,
        assess,
        risk,
        automatic = false,
        frozenMetapackageSha,
        baseline = [],
        linkedDependency,
        transitive,
    },
) {
    if (automatic) {
        assert.ok(['schedule', 'workflow_dispatch'].includes(env.GITHUB_EVENT_NAME));
        assert.equal(env.DEPENDENCY_TRAIN_SELECTION_MODE, 'cohort');
    } else
        assert.equal(
            env.GITHUB_EVENT_NAME,
            'workflow_dispatch',
            'Cohorts require an explicit manual dispatch',
        );
    assert.equal(
        Number(env.DEPENDENCY_TRAIN_PR_NUMBER || 0),
        0,
        'Do not combine cohort and single-PR selection',
    );
    assert.equal(
        Number(env.DEPENDENCY_TRAIN_WAVE || 1),
        1,
        'A cohort is indivisible, not a wave number',
    );
    const integration = env.DEPENDENCY_TRAIN_SELECTION_MODE === 'integration';
    const {requests, pins} = integration
        ? integrationRequests(env.DEPENDENCY_TRAIN_COHORT_PRS)
        : {requests: parseCohort(env.DEPENDENCY_TRAIN_COHORT_PRS)};
    if (integration)
        assert.ok(
            !automatic &&
                !env.DEPENDENCY_TRAIN_COHORT_DEPENDENCY?.trim() &&
                !baseline.length &&
                !linkedDependency &&
                !transitive,
        );
    assert.ok(
        !automatic || !env.DEPENDENCY_TRAIN_TESTPACK_RUNS?.trim(),
        'Testpack runs require an explicit manual cohort',
    );
    const testpackRuns = parseManualTestpackRuns(env.DEPENDENCY_TRAIN_TESTPACK_RUNS, requests);
    const dependency = (env.DEPENDENCY_TRAIN_COHORT_DEPENDENCY || '').trim();
    if (dependency) assert.match(dependency, PACKAGE);
    const targets = linkedDependency ? validateDependencyTargets(linkedDependency) : [];
    if (linkedDependency) {
        assert.ok(automatic && targets.length > 1);
        assert.equal(dependency, linkedDependency.name);
    }

    function verifyTargets(repo, manifest, lock) {
        const relevant = targets.filter(({name}) => declares(manifest, name));
        assert.ok(relevant.length, `${repo}: no linked cohort dependency`);
        for (const {name, version} of relevant) {
            assert.equal(
                lock.packages[`node_modules/${name}`]?.version,
                version,
                `${repo}: canonical linked dependency ${name} changed`,
            );
        }
    }
    assert.match(env.GITHUB_SHA, SHA);
    const metapackageSha = automatic
        ? await metapackageBaseline(request, frozenMetapackageSha)
        : (await request(`/repos/${OWNER}/diplodoc/branches/master`)).commit.sha;
    const graph = await graphAt(metapackageSha, request);
    const cli = graph.find((node) => node.repo === 'cli');
    assert.ok(cli, 'Missing CLI in the metapackage');
    cli.sha = (await request(`/repos/${OWNER}/cli/branches/master`)).commit.sha;
    cli.manifest = JSON.parse(await fileAt('cli', cli.sha, 'package.json', request));
    repositoryTargets(
        graph,
        requests.map((item) => item.repo),
    );
    const registry = yaml.load(fs.readFileSync('dependency-policy.yml', 'utf8')).entries;
    const selected = [];
    const inspect = integration && env.DEPENDENCY_TRAIN_INTEGRATION_DRY_RUN === 'true';
    const blockers = [];
    const missing = [];
    const lines = new Set();
    const versions = new Set();
    const additional = new Set();
    let cliLock;
    for (const {repo, number} of requests) {
        const prefix = `/repos/${OWNER}/${repo}`;
        const pr = await request(`${prefix}/pulls/${number}`);
        assert.equal(pr.number, number);
        if (integration) {
            assert.deepEqual(
                pins.get(repo),
                {head: pr.head.sha, base: pr.base.sha},
                repo + '#' + number + ': selection changed',
            );
            assert.equal(pr.base.repo.full_name, OWNER + '/' + repo);
            assert.ok(
                !pr.labels?.some((label) => label.name === 'dependency-train:hold'),
                repo + ': held',
            );
        }
        assert.equal(pr.base.repo.name, repo);
        assert.equal(
            pr.base.sha,
            (await request(`${prefix}/branches/master`)).commit.sha,
            `${repo}#${number}: refresh against current master`,
        );
        const [before, after, oldLock, newLock] = await Promise.all([
            fileAt(repo, pr.base.sha, 'package.json', request),
            fileAt(repo, pr.head.sha, 'package.json', request),
            fileAt(repo, pr.base.sha, 'package-lock.json', request),
            fileAt(repo, pr.head.sha, 'package-lock.json', request),
        ]).then((items) => items.map(JSON.parse));
        const reconciled = Boolean(reconciliationSeed(pr));
        if (reconciled) {
            cliLock ||= JSON.parse(await fileAt('cli', cli.sha, 'package-lock.json', request));
            const readSource = (name, sha, filename) => fileAt(name, sha, filename, request);
            const canonical = await readReconciledInput(
                pr,
                before,
                after,
                oldLock,
                newLock,
                cli,
                cliLock,
                readSource,
                request,
            );
            assert.equal(dependency, canonical.input.name);
            for (const name of canonical.additional) additional.add(name);
            assert.ok(
                additional.size <= MAX_EXTRA_DEPENDENCIES,
                'More than five additional dependencies in the group',
            );
        }
        if (inspect && pr.draft) blockers.push(repo + '#' + number + ': draft');
        const assessment = assess(
            pr,
            await pages(`${prefix}/pulls/${number}/files`, request),
            before,
            after,
            oldLock,
            newLock,
            registry,
            {
                manual: !automatic,
                integration,
                inspect,
                dependency,
                maxRisk: risk.maxRisk,
                reconciled,
            },
        );
        if (assessment.replacementTarget)
            await assertTransitiveSource(pr, assessment.replacementTarget, request);
        const node = graph.find((item) => item.repo === repo);
        assert.equal(
            node.manifest.version,
            after.version,
            'Update metapackage submodules before this cohort',
        );
        const checks = await evidence.fetchCheckRuns(env.GH_TOKEN, OWNER, repo, pr.head.sha);
        const required = await evidence.fetchRequiredChecks(env.GH_TOKEN, OWNER, repo, 'master');
        assert.ok(
            deriveChecksGreen(checks, required, pr.head.sha, {allowUnboundPublisher: true}),
            `${repo}#${number}: required exact-head CI is not green`,
        );
        if (transitive) {
            assert.ok(automatic && !linkedDependency);
            const target = transitiveInput(before, after, oldLock, newLock);
            for (const v of transitiveVersions(oldLock, newLock, target.name)) lines.add(v);
            assert.ok(agreeOnLines(lines), 'Inconsistent transitive targets across repositories');
            await assertTransitiveSource(pr, target, request);
            assert.equal(target.name, dependency);
            versions.add(target.version);
        } else if (linkedDependency) verifyTargets(repo, after, newLock);
        else if (dependency) {
            const version = newLock.packages[`node_modules/${dependency}`]?.version;
            assert.ok(version, `${repo}: missing canonical cohort dependency`);
            versions.add(version);
        }
        Object.assign(node, {sha: pr.head.sha, manifest: after});
        const item = {
            ...node,
            number,
            baseSha: pr.base.sha,
            risk: assessment.maxRisk,
            profile: assessment.verificationProfile,
        };
        const runId = testpackRuns.get(repo);
        if (runId) {
            item.manualTestpack = await verifyManualTestpack(
                item,
                pr,
                metapackageSha,
                {id: runId},
                request,
            );
        } else {
            try {
                await requireDeepProfile(item, checks, request);
            } catch (error) {
                if (!inspect || !(error instanceof assert.AssertionError)) throw error;
                if (pr.user.login !== 'dependabot[bot]')
                    missing.push({repo, number, sha: item.sha, profile: item.profile});
                blockers.push(
                    repo + '#' + number + ': missing verified ' + item.profile + ' evidence',
                );
            }
        }
        selected.push(item);
    }
    if (risk.exact)
        assert.equal(
            groupRisk(selected),
            risk.exact,
            'The group does not match the requested risk',
        );
    assert.ok(
        versions.size <= 1,
        'Cohort sources lock different versions of the shared dependency',
    );
    const cohort = {
        ...(integration ? {integration: true} : {}),
        requests,
        ...(transitive ? {companions: requests.map(({repo}) => repo).sort()} : {}),
        ...(dependency
            ? {dependency: linkedDependency || {name: dependency, version: [...versions][0]}}
            : {}),
        ...(baseline.length ? {baseline} : {}),
    };
    for (const item of baseline) {
        assert.ok(
            automatic && dependency,
            'Only independently selected baseline consumers may be omitted',
        );
        assert.equal(graph.find((node) => node.repo === item.repo)?.sha, item.sha);
        assert.equal(
            (await request(`/repos/${OWNER}/${item.repo}/branches/master`)).commit.sha,
            item.sha,
        );
        const lock = JSON.parse(await fileAt(item.repo, item.sha, 'package-lock.json', request));
        if (linkedDependency)
            verifyTargets(item.repo, graph.find((node) => node.repo === item.repo).manifest, lock);
        else
            assert.equal(
                lock.packages[`node_modules/${dependency}`]?.version,
                cohort.dependency.version,
                'An unchanged consumer must already lock the exact group version',
            );
    }
    const date = new Date(Date.now() + 3 * 60 * 60_000).toISOString().slice(0, 10);
    const plan = {
        schema: 2,
        toolSha: env.GITHUB_SHA,
        metapackageSha,
        cli: structuredClone(cli),
        graph,
        selected,
        cohort,
        readyBy: `${date}T05:00:00.000Z`,
    };
    plan.id = planId(plan);
    validatePlan(plan);
    const order = buildOrder(graph, selected);
    if (
        integration &&
        runtimeArtifacts(plan).some((node) => !selected.some((item) => item.repo === node.repo))
    ) {
        const lock = JSON.parse(await fileAt('cli', cli.sha, 'package-lock.json', request));
        const drift = integrationDrift(plan, lock);
        if (!inspect) assert.equal(drift.length, 0, drift.join('; '));
        blockers.push(...drift);
    }
    // Diagnostic records are deliberately not train plans and have no publishable ID.
    if (blockers.length)
        return {
            selected: [],
            inspected: selected,
            blockers,
            missing,
            order: order.map((node) => node.repo),
        };
    return plan;
}

module.exports = {planCohort};
