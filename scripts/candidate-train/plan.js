'use strict';

const assert = require('node:assert/strict');
const {isDeepStrictEqual} = require('node:util');
const fs = require('node:fs');
const yaml = require('js-yaml');
const {
    diffDirectDependencies,
    diffTransitiveDependencies,
    buildAssessment,
    classifyVersionChange,
} = require('../dependency-policy-review');
const {filterEntriesForRepo} = require('../generate-dependency-policy');
const {
    fetchRequiredChecks,
    fetchCheckRuns,
    deriveChecksGreen,
    latestRequiredRun,
} = require('../auto-merge');
const {
    OWNER,
    SHA,
    REPO,
    SECTIONS,
    MAX_GROUP_ATTEMPTS,
    planId,
    github,
    pages,
    fileAt,
    buildOrder,
    read,
    write,
    validatePlan,
} = require('./common');
const {
    WAVE_SIZE,
    INVENTORY_LIMIT,
    repositoryTargets,
    candidateWaves,
    candidateIdentity,
} = require('./waves');

const SUMMARY_LIMIT = 100;
const {safeTreeDelta, originalBase, transitiveVersions} = require('./lock-evolution');
const {batchGroups, combinePlans} = require('./batch');
const {canRetryChecks} = require('./refresh-checks');
const {planCohort} = require('./cohort-plan');
const {changedInput, automaticGroups} = require('./automatic-groups');
const {declares, dependencyTargets, primaryDependency} = require('./cohort');
const {riskSelection, groupRisk, assertRiskAllowed} = require('./risk');
const {requireDeepProfile, canRefreshFailedProfile} = require('./deep-profile');
const {DEEP_PROFILES} = require('../dependency-verification-profiles');
const {
    isPreparedSource,
    preparedBranch,
    recoveryRange,
    assertTransitiveSource,
    preparation,
    assertUnregisteredPin,
    validatePreparedLock,
    validatePinSeed,
} = require('./prepare-policy');
const {findPreparation, retargetGroup, recoverConflicts} = require('./prepare-plan');
const {packageRegistrationsAt, metapackageBaseline} = require('./metapackage');
const {reconciliationSeed} = require('./reconcile-lock');
const {readReconciledInput} = require('./reconcile-source');
const {readRefreshReceipt, waitForRefreshedGroup} = require('./refresh-receipt');
const {transitiveGroup} = require('./transitive');
const {
    assertNotHeld,
    assertSourcesNotHeld,
    holdMessage,
    matchingHold,
    readSourceHold,
} = require('./holds');

function allowlist(value) {
    const repos = (value || '')
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
    assert.ok(
        repos.length > 0 && repos.length <= 40,
        'An explicit repository allowlist or all is required (at most 40 names)',
    );
    assert.equal(new Set(repos).size, repos.length);
    repos.forEach((repo) => assert.match(repo, REPO));
    assert.ok(
        !repos.includes('cli'),
        'Direct CLI dependency updates need a separate candidate path',
    );
    assert.ok(!repos.includes('all') || repos.length === 1, 'all cannot be combined with names');
    return repos;
}

function failedLockJob(checks, sha) {
    const run = latestRequiredRun(
        checks?.check_runs || [],
        {context: 'Update package-lock.json', appId: 15368},
        sha,
    );
    return run?.status === 'completed' && run.conclusion === 'failure';
}

// Report the strongest blocker even when npm listed a path move before a major.
function pilotReason(changes, before, after, oldLock, newLock, allowTreeDelta) {
    const blockers = new Map();
    for (const {change, ignored, type} of changes) {
        const {name, from, to, changeType} = change;
        const kind = changeType === 'changed' ? classifyVersionChange(from, to) : changeType;
        if (!ignored && ['patch', 'minor'].includes(kind)) continue;
        if (!ignored && type !== 'direct' && ['added', 'removed'].includes(kind) && allowTreeDelta)
            continue;
        const path = `node_modules/${name}`;
        const direct =
            type === 'direct' ||
            ((declares(before, name) || declares(after, name)) &&
                oldLock.packages[path]?.version === from &&
                newLock.packages[path]?.version === to);
        let reason = kind;
        if (ignored) reason = 'ignored';
        else if (kind === 'major') reason = direct ? 'direct major' : 'transitive major';
        if (!blockers.has(reason))
            blockers.set(
                reason,
                `Individual pilot required: ${reason} ${name} (${from ?? '-'} -> ${to ?? '-'})`,
            );
    }
    return (
        blockers.get('ignored') ||
        blockers.get('direct major') ||
        blockers.get('transitive major') ||
        blockers.values().next().value
    );
}

function assess(
    pr,
    files,
    before,
    after,
    oldLock,
    newLock,
    registry,
    {
        manual = false,
        integration = false,
        inspect = false,
        dependency = '',
        maxRisk = 'low',
        reconciled = false,
        onPilot,
    } = {},
) {
    assert.ok(!integration || manual);
    const prepared = isPreparedSource(pr);
    if (!manual)
        assert.ok(
            pr.user?.login === 'dependabot[bot]' || prepared || reconciled,
            'Unexpected source author',
        );
    assert.equal(pr.state, 'open');
    if (!(integration && inspect))
        assert.equal(pr.draft, false, pr.base.repo.name + '#' + pr.number + ': draft');
    assert.equal(pr.base.ref, 'master');
    assert.equal(pr.head.repo?.full_name, `${OWNER}/${pr.base.repo.name}`);
    assert.match(pr.head.sha, SHA);
    assert.ok(
        files.length > 0 &&
            (integration ||
                files.every(
                    (item) =>
                        ['package.json', 'package-lock.json'].includes(item.filename) &&
                        !['removed', 'renamed'].includes(item.status),
                )),
        'Only dependency manifests/locks are supported',
    );
    const strip = (manifest) =>
        Object.fromEntries(Object.entries(manifest).filter(([key]) => !SECTIONS.includes(key)));
    const strippedAfter = strip(after);
    if (
        manual &&
        dependency &&
        !isDeepStrictEqual(before.overrides?.[dependency], after.overrides?.[dependency])
    ) {
        assert.equal(
            typeof before.overrides?.[dependency],
            'string',
            'Only an existing direct dependency override may follow its cohort update',
        );
        assert.ok(
            SECTIONS.some(
                (section) =>
                    Object.hasOwn(before[section] || {}, dependency) &&
                    after[section]?.[dependency] === after.overrides?.[dependency],
            ),
            'Cohort override must match its direct dependency declaration',
        );
        strippedAfter.overrides = {...after.overrides, [dependency]: before.overrides[dependency]};
    }
    assert.ok(isDeepStrictEqual(strip(before), strippedAfter), 'Non-dependency manifest changes');
    assert.equal(oldLock.lockfileVersion, 3);
    assert.equal(newLock.lockfileVersion, 3);
    for (const [key, entry] of Object.entries(newLock.packages)) {
        if (key === '') continue;
        assert.ok(
            !entry.link && !entry.resolved?.startsWith('file:'),
            'Local source dependencies are not supported',
        );
    }
    for (const section of SECTIONS) {
        assert.ok(
            isDeepStrictEqual(newLock.packages[''][section] || {}, after[section] || {}),
            'Stale lock root',
        );
    }
    const direct = diffDirectDependencies(before, after);
    // Include locked direct versions too: unchanged manifest ranges can still
    // resolve to a new parser/sanitizer in a lock-only Dependabot update.
    const transitive = diffTransitiveDependencies(oldLock, newLock, []);
    const assessment = buildAssessment(
        direct,
        transitive,
        filterEntriesForRepo(registry, pr.base.repo.name),
    );
    const changes = [...assessment.direct, ...assessment.transitive];
    assert.ok(integration || changes.length > 0, 'No dependency changes');
    assertRiskAllowed(assessment.maxRisk, maxRisk);
    if (reconciled) {
        assert.ok(
            !DEEP_PROFILES.includes(assessment.verificationProfile),
            'Reconciliation requires a Dependabot-only deep profile',
        );
    }
    if (prepared) {
        const target = changedInput(before, after, oldLock, newLock, false, true);
        let {manifest} = preparation(before, oldLock, target, true);
        if (!isDeepStrictEqual(before, after) && !isDeepStrictEqual(after, manifest)) {
            manifest = preparation(
                before,
                oldLock,
                target,
                false,
                recoveryRange(before, target.name),
            ).manifest;
            assessment.replacementTarget = target;
        }
        const changesManifest = manifest !== before;
        if (changesManifest) assertUnregisteredPin(pr.base.repo.name, target.name, registry);
        assert.deepEqual(after, manifest, 'Unexpected prepared manifest');
        assert.deepEqual(files.map(({filename}) => filename).sort(), [
            'package-lock.json',
            ...(changesManifest ? ['package.json'] : []),
        ]);
        assert.equal(pr.head.ref, preparedBranch(target));
        validatePreparedLock(before, oldLock, newLock, target, manifest);
    }
    const allowTreeDelta =
        !manual &&
        !prepared &&
        !reconciled &&
        pr.user.login === 'dependabot[bot]' &&
        files.length === 1 &&
        files[0].filename === 'package-lock.json' &&
        isDeepStrictEqual(before, after) &&
        safeTreeDelta(oldLock, newLock);
    const reason = pilotReason(changes, before, after, oldLock, newLock, allowTreeDelta);
    if (reason) {
        if (
            !manual &&
            !prepared &&
            !reconciled &&
            reason.startsWith('Individual pilot required: direct major ')
        )
            onPilot?.();
        assert.fail(reason);
    }
    return assessment;
}

async function graphAt(sha, request = github) {
    const registrations = await packageRegistrationsAt(sha, request);
    const graph = [];
    for (const {repo, sha: commit} of registrations.values()) {
        const manifest = JSON.parse(await fileAt(repo, commit, 'package.json', request));
        graph.push({repo, sha: commit, manifest});
    }
    return graph;
}

async function planTrain(
    env = process.env,
    request = (route) => github(route, {token: env.GH_TOKEN}),
    evidence = {fetchCheckRuns, fetchRequiredChecks},
    {
        refresh = false,
        prepareMissing = false,
        target = '',
        includeAlternatives = false,
        includeCurrent = false,
        isEmptyRebase,
        collectPeers = false,
        frozenMetapackageSha,
    } = {},
) {
    const refreshed = readRefreshReceipt(env);
    if (env.DEPENDENCY_TRAIN_SELECTION_MODE === 'integration') {
        assert.ok(
            !refreshed && env.DEPENDENCY_TRAIN_COHORT_PRS?.trim(),
            'Explicit pinned integration PRs required',
        );
        assert.equal(env.GITHUB_REF, 'refs/heads/master');
    }
    const cohortTarget = env.DEPENDENCY_TRAIN_COHORT_TARGET || '';
    if (cohortTarget) {
        assert.ok(
            env.GITHUB_EVENT_NAME === 'workflow_dispatch' &&
                env.DEPENDENCY_TRAIN_SELECTION_MODE === 'cohort' &&
                !env.DEPENDENCY_TRAIN_COHORT_PRS?.trim() &&
                !env.DEPENDENCY_TRAIN_COHORT_DEPENDENCY?.trim() &&
                Number(env.DEPENDENCY_TRAIN_PR_NUMBER || 0) === 0 &&
                Number(env.DEPENDENCY_TRAIN_WAVE || 1) === 1,
            'An exact target requires the automatic cohort selector',
        );
        const separator = cohortTarget.lastIndexOf('@');
        assert.ok(separator > 0, 'Use an exact package@version target');
        preparedBranch({
            name: cohortTarget.slice(0, separator),
            version: cohortTarget.slice(separator + 1),
        });
    }
    assert.ok(!refreshed || !refresh, 'Refresh cannot consume its own receipt');
    if (env.DEPENDENCY_TRAIN_COHORT_PRS?.trim()) {
        assert.ok(!refresh, 'Refresh only supports automatically discovered groups');
        const plan = await planCohort(env, request, evidence, {
            graphAt,
            assess,
            risk: riskSelection(env, 'cohort'),
        });
        await assertSourcesNotHeld(plan, plan.selected, request);
        return plan;
    }
    assert.ok(
        !env.DEPENDENCY_TRAIN_COHORT_DEPENDENCY?.trim(),
        'A shared dependency requires explicit cohort PRs',
    );
    assert.ok(
        !env.DEPENDENCY_TRAIN_TESTPACK_RUNS?.trim(),
        'Testpack runs require an explicit manual cohort',
    );
    const requested = allowlist(env.DEPENDENCY_TRAIN_REPOSITORIES);
    const prNumber = Number(env.DEPENDENCY_TRAIN_PR_NUMBER || 0);
    const waveNumber = Number(env.DEPENDENCY_TRAIN_WAVE || 1);
    const mode = env.DEPENDENCY_TRAIN_SELECTION_MODE || 'wave';
    assert.ok(['wave', 'cohort'].includes(mode), 'Unknown candidate selection mode');
    if (refresh) assert.equal(mode, 'cohort');
    assert.ok(!prepareMissing || refresh, 'Missing-source preparation belongs to Refresh');
    if (target) {
        assert.ok(
            prepareMissing || includeCurrent,
            'Enable missing-source preparation to select a target',
        );
        const separator = target.lastIndexOf('@');
        assert.ok(separator > 0, 'Use an exact package@version target');
        preparedBranch({name: target.slice(0, separator), version: target.slice(separator + 1)});
    }
    const risk = riskSelection(env, mode);
    assert.ok(Number.isSafeInteger(prNumber) && prNumber >= 0, 'Invalid source PR number');
    assert.ok(Number.isSafeInteger(waveNumber) && waveNumber > 0, 'Invalid wave number');
    assert.ok(
        prNumber === 0 || (requested.length === 1 && requested[0] !== 'all'),
        'An exact PR requires one repository',
    );
    assert.match(env.GITHUB_SHA, SHA);
    const holds = [];
    // A trusted Refresh receipt takes precedence over an artifact supplied to the publisher.
    const frozen = refreshed?.cliSha ? refreshed.metapackageSha : frozenMetapackageSha;
    const metapackageSha = frozen
        ? await metapackageBaseline(request, frozen)
        : (await request(`/repos/${OWNER}/diplodoc/branches/master`)).commit.sha;
    const graph = await graphAt(metapackageSha, request);
    const cli = graph.find((item) => item.repo === 'cli');
    assert.ok(cli, 'Missing CLI in the metapackage');
    cli.sha = (await request(`/repos/${OWNER}/cli/branches/master`)).commit.sha;
    if (refreshed?.cliSha) {
        assert.equal(cli.sha, refreshed.cliSha, 'CLI advanced during Morning preparation');
    }
    cli.manifest = JSON.parse(await fileAt('cli', cli.sha, 'package.json', request));
    const {repositories: repos, unsupported} = repositoryTargets(graph, requested);
    const registry = yaml.load(fs.readFileSync('dependency-policy.yml', 'utf8')).entries;
    const inventory = [];
    const inputs = new Map();
    const sourceVersions = new Map();
    const linked = env.DEPENDENCY_TRAIN_LINKED_UPDATES_ENABLED === 'true';
    const excluded = [];
    const sourceFiles = new Map();
    const masters = new Map();
    const openPulls = new Map();
    const pinSeeds = [];
    const conflicts = [];
    const peerSeeds = [];
    let cliLock;
    const readSource = (repo, sha, filename) => {
        const key = `${repo}:${sha}:${filename}`;

        if (!sourceFiles.has(key)) sourceFiles.set(key, fileAt(repo, sha, filename, request));

        return sourceFiles.get(key);
    };

    for (const repo of repos) {
        const current = (await request(`/repos/${OWNER}/${repo}/branches/master`)).commit.sha;
        masters.set(repo, current);
        let requiredChecks;
        const pulls = await pages(
            `/repos/${OWNER}/${repo}/pulls?state=open&base=master&sort=created&direction=asc`,
            request,
        );
        if (prepareMissing) openPulls.set(repo, pulls);
        if (mode === 'cohort') {
            for (const pr of pulls) {
                const hold = await readSourceHold(repo, pr, request);
                if (hold) holds.push(hold);
            }
        }
        for (const pr of pulls.filter(
            (item) =>
                (item.user?.login === 'dependabot[bot]' ||
                    (mode === 'cohort' && (isPreparedSource(item) || reconciliationSeed(item)))) &&
                (!prNumber || item.number === prNumber),
        )) {
            assert.ok(
                inventory.length + excluded.length < INVENTORY_LIMIT,
                'Candidate inventory exceeds the size limit',
            );

            try {
                const stale = pr.base.sha !== current;
                if (stale && !refresh)
                    assert.equal(
                        pr.base.sha,
                        current,
                        'Refresh the PR against current master first',
                    );
                let conflict = false;
                if (stale) {
                    const source = await request(`/repos/${OWNER}/${repo}/pulls/${pr.number}`);
                    conflict =
                        prepareMissing &&
                        source.mergeable === false &&
                        source.rebaseable === false &&
                        source.user?.login === 'dependabot[bot]' &&
                        source.head.ref.startsWith('dependabot/npm_and_yarn/');
                    assert.ok(
                        source.head.sha === pr.head.sha &&
                            source.base.sha === pr.base.sha &&
                            (source.rebaseable === true || conflict) &&
                            source.commits === 1 &&
                            (source.head.ref?.startsWith('dependabot/') ||
                                isPreparedSource(source)),
                        'Stale source has no verified single-commit rebase',
                    );
                }
                const files = await pages(
                    `/repos/${OWNER}/${repo}/pulls/${pr.number}/files`,
                    request,
                );
                const project = require('./lock-evolution').separateProject(repo, files);
                if (project) {
                    const {directory, job} = project;
                    const checks = await evidence.fetchCheckRuns(
                        env.GH_TOKEN,
                        OWNER,
                        repo,
                        pr.head.sha,
                    );
                    const check = latestRequiredRun(
                        checks.check_runs || [],
                        {context: job, appId: 15368},
                        pr.head.sha,
                    );
                    const result = check?.conclusion || check?.status || 'no exact-head result';
                    excluded.push({
                        repo,
                        number: pr.number,
                        reason:
                            'Separate ' +
                            directory +
                            ' project: ' +
                            job +
                            ' (' +
                            result +
                            ')' +
                            (conflict ? ' – conflict' : ''),
                        project: {directory, job, sha: pr.head.sha, result, conflict},
                    });
                    continue;
                }
                if (conflict) {
                    assert.ok(
                        files.every((file) => file.status === 'modified') &&
                            isDeepStrictEqual(files.map((file) => file.filename).sort(), [
                                'package-lock.json',
                                ...(files.length === 2 ? ['package.json'] : []),
                            ]),
                        'Conflict recovery requires a root lockfile and at most its manifest',
                    );
                    const commit = await request(`/repos/${OWNER}/${repo}/commits/${pr.head.sha}`);
                    assert.equal(commit.sha, pr.head.sha);
                    assert.equal(commit.author?.login, 'dependabot[bot]');
                    assert.deepEqual(
                        commit.parents.map(({sha}) => sha),
                        [pr.base.sha],
                    );
                }
                const base =
                    stale &&
                    !conflict &&
                    pr.user.login === 'dependabot[bot]' &&
                    files.length === 1 &&
                    files[0].filename === 'package-lock.json'
                        ? await originalBase(pr, repo, readSource, request)
                        : pr.base.sha;
                const [before, after, oldLock, newLock] = await Promise.all([
                    readSource(repo, base, 'package.json'),
                    readSource(repo, pr.head.sha, 'package.json'),
                    readSource(repo, base, 'package-lock.json'),
                    readSource(repo, pr.head.sha, 'package-lock.json'),
                ]).then((items) => items.map(JSON.parse));
                let reconciliation;
                if (reconciliationSeed(pr)) {
                    assert.ok(!stale, 'Rebuild reconciliation from the current original PR');
                    cliLock ||= JSON.parse(await readSource('cli', cli.sha, 'package-lock.json'));
                    reconciliation = await readReconciledInput(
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
                }
                const assessment = assess(pr, files, before, after, oldLock, newLock, registry, {
                    maxRisk: risk.maxRisk,
                    reconciled: Boolean(reconciliation),
                    onPilot: () => {
                        if (
                            !refresh ||
                            !collectPeers ||
                            !prepareMissing ||
                            !['high', 'critical'].includes(risk.maxRisk) ||
                            risk.exact
                        )
                            return;
                        const seed = require('./peer-proposal').peerSeed(
                            pr,
                            files,
                            before,
                            after,
                            oldLock,
                            newLock,
                        );
                        if (seed) peerSeeds.push(seed);
                    },
                });
                if (assessment.replacementTarget)
                    await assertTransitiveSource(pr, assessment.replacementTarget, request);
                const proposedBase = stale
                    ? JSON.parse(await readSource(repo, current, 'package.json'))
                    : after;
                if (mode === 'cohort') {
                    const input =
                        reconciliation?.input ||
                        changedInput(
                            before,
                            after,
                            oldLock,
                            newLock,
                            linked && !isPreparedSource(pr),
                            (isPreparedSource(pr) ||
                                (pr.user.login === 'dependabot[bot]' &&
                                    pr.head.ref?.startsWith('dependabot/'))) &&
                                files.length === 1 &&
                                files[0].filename === 'package-lock.json' &&
                                files[0].status === 'modified',
                        );
                    const transitive = !declares(after, input.name);
                    if (transitive) {
                        for (const version of transitiveVersions(oldLock, newLock, input.name)) {
                            assertNotHeld({name: input.name, version}, holds);
                        }
                    }
                    for (const {name} of dependencyTargets(input)) {
                        assert.ok(
                            transitive
                                ? !declares(proposedBase, name)
                                : declares(proposedBase, name),
                            transitive
                                ? `${name} is now direct on master`
                                : `${name} is no longer a direct dependency on master`,
                        );
                    }
                    const key = `${repo}#${pr.number}`;
                    inputs.set(key, input);
                    if (linked) {
                        sourceVersions.set(
                            key,
                            Object.fromEntries(
                                SECTIONS.flatMap((section) =>
                                    Object.keys(after[section] || {}),
                                ).map((name) => [
                                    name,
                                    newLock.packages[`node_modules/${name}`]?.version,
                                ]),
                            ),
                        );
                    }
                }
                const workspacePackage = graph.find((node) => node.repo === repo);
                assert.equal(
                    workspacePackage.manifest.version,
                    proposedBase.version,
                    'Update metapackage submodules before this pilot',
                );
                const source = `${repo}#${pr.number}`;
                const input = inputs.get(source);
                const rememberReplacement = () => {
                    // This is a version hint, never a source or evidence of passing CI.
                    assert.equal(workspacePackage.sha, current);
                    assert.ok(!input.related, 'A conflicting linked update needs a separate pilot');
                    const originalRange =
                        files.length === 2 ? recoveryRange(before, input.name) : undefined;
                    const {manifest} = preparation(before, oldLock, input, false, originalRange);
                    assert.deepEqual(after, manifest, 'Unexpected conflicting manifest');
                    if (originalRange !== undefined) {
                        assertUnregisteredPin(repo, input.name, registry);
                        assert.equal(
                            recoveryRange(proposedBase, input.name),
                            originalRange,
                            'Master declaration changed',
                        );
                    }
                    validatePreparedLock(before, oldLock, newLock, input, manifest);
                    assert.equal(
                        declares(after, input.name),
                        declares(workspacePackage.manifest, input.name),
                    );
                    conflicts.push({
                        ...(originalRange ? {originalRange} : {}),
                        repo,
                        number: pr.number,
                        sha: pr.head.sha,
                        baseSha: pr.base.sha,
                        ...(base !== pr.base.sha ? {patchBase: base} : {}),
                        integrity: newLock.packages[`node_modules/${input.name}`].integrity,
                        risk: assessment.maxRisk,
                        createdAt: new Date(pr.created_at).toISOString(),
                        transitive: !declares(after, input.name),
                    });
                };
                if (conflict) {
                    rememberReplacement();
                    continue;
                }
                if (
                    refresh &&
                    prepareMissing &&
                    target &&
                    pr.user?.login === 'dependabot[bot]' &&
                    pr.head.ref?.startsWith('dependabot/') &&
                    input &&
                    declares(after, input.name) &&
                    !input.related &&
                    target === `${input.name}@${input.version}`
                ) {
                    try {
                        validatePinSeed(repo, before, after, oldLock, newLock, input, registry);
                        pinSeeds.push({
                            repo,
                            number: pr.number,
                            sha: pr.head.sha,
                            baseSha: pr.base.sha,
                            risk: assessment.maxRisk,
                            createdAt: new Date(pr.created_at).toISOString(),
                        });
                    } catch {
                        // Other Dependabot updates still require the regular evidence below.
                    }
                }
                const checks = await evidence.fetchCheckRuns(
                    env.GH_TOKEN,
                    OWNER,
                    repo,
                    pr.head.sha,
                );
                requiredChecks ||= await evidence.fetchRequiredChecks(
                    env.GH_TOKEN,
                    OWNER,
                    repo,
                    'master',
                );
                // Historical CI may only authorize a stale native source to retry.
                const canRebase = refresh && stale && workspacePackage.sha === current;
                const retryable =
                    canRebase &&
                    pr.user.login === 'dependabot[bot]' &&
                    pr.head.ref.startsWith('dependabot/');
                const publisher = {allowUnboundPublisher: true};
                const green = deriveChecksGreen(checks, requiredChecks, pr.head.sha, publisher);
                // A failed legacy lock job can seed a fresh, separately tested PR.
                // No existing CI result or commit is carried into the candidate.
                if (
                    !green &&
                    prepareMissing &&
                    retryable &&
                    input &&
                    !declares(after, input.name) &&
                    pr.head.ref.startsWith('dependabot/npm_and_yarn/') &&
                    files.length === 1 &&
                    files[0].filename === 'package-lock.json' &&
                    files[0].status === 'modified' &&
                    failedLockJob(checks, pr.head.sha)
                ) {
                    const commit = await request(
                        '/repos/' + OWNER + '/' + repo + '/commits/' + pr.head.sha,
                    );
                    assert.equal(commit.sha, pr.head.sha);
                    assert.equal(commit.author?.login, 'dependabot[bot]');
                    assert.deepEqual(
                        commit.parents.map((item) => item.sha),
                        [base],
                    );
                    rememberReplacement();
                    continue;
                }
                assert.ok(
                    green ||
                        (retryable &&
                            (await canRetryChecks(pr, current, checks, requiredChecks, request))),
                    'Required exact-head CI is not green',
                );
                assert.ok(
                    typeof pr.created_at === 'string' && Number.isFinite(Date.parse(pr.created_at)),
                    'Invalid source PR date',
                );
                const item = {
                    ...(input && !declares(after, input.name)
                        ? {
                              transitive: true,
                              lines: [...transitiveVersions(oldLock, newLock, input.name)],
                          }
                        : {}),
                    ...(isPreparedSource(pr) ? {prepared: true} : {}),
                    ...(reconciliation ? {reconciles: reconciliation.seed} : {}),
                    repo,
                    number: pr.number,
                    sha: pr.head.sha,
                    baseSha: pr.base.sha,
                    ...(stale ? {refreshTo: current} : {}),
                    ...(base !== pr.base.sha ? {patchBase: base} : {}),
                    manifest: after,
                    risk: assessment.maxRisk,
                    profile: assessment.verificationProfile,
                    createdAt: new Date(pr.created_at).toISOString(),
                };
                try {
                    await requireDeepProfile(item, checks, request);
                } catch (error) {
                    // A prepared lock update still needs green required checks. Only the
                    // verified workspace-test failure may trigger a fresh attempt.
                    const retryPrepared = canRebase && item.prepared && green;
                    if (
                        !(retryable || retryPrepared) ||
                        !(await canRefreshFailedProfile(item, metapackageSha, checks, request))
                    )
                        throw error;
                }
                inventory.push(item);
            } catch (error) {
                excluded.push({repo, number: pr.number, reason: error.message.slice(0, 400)});
            }
        }
    }

    let automaticReport;
    if (mode === 'cohort') {
        if (refreshed) assertNotHeld(refreshed.dependency, holds);
        assert.equal(prNumber, 0, 'Use explicit cohort PRs for manual source selection');
        const baselines = new Map();
        for (const name of new Set(
            [...inputs.values()].flatMap(dependencyTargets).map(({name}) => name),
        )) {
            for (const node of graph.filter(
                (item) => !['cli', 'vsc'].includes(item.repo) && declares(item.manifest, name),
            )) {
                const current =
                    masters.get(node.repo) ||
                    (await request(`/repos/${OWNER}/${node.repo}/branches/master`)).commit.sha;
                if (current !== node.sha) continue;
                const lock = JSON.parse(await readSource(node.repo, node.sha, 'package-lock.json'));
                baselines.set(`${node.repo}:${name}`, {
                    sha: node.sha,
                    version: lock.packages[`node_modules/${name}`]?.version,
                });
            }
        }
        const rankGroups = (items) => {
            const {
                groups,
                incomplete,
                excluded: blocked,
            } = automaticGroups(graph, items, inputs, repos, baselines, sourceVersions);
            const deferred = [];
            const isAvailable = ({dependency}) => {
                const hold = matchingHold(dependency, holds);
                if (!hold) return true;
                deferred.push({dependency, reason: holdMessage(hold), hold});
                return false;
            };
            return {
                groups: groups.filter(isAvailable),
                incomplete: incomplete.filter(isAvailable),
                excluded: [...blocked, ...deferred],
            };
        };
        const matchesRisk = (group) => !risk.exact || group.risk === risk.exact;
        if (refresh) {
            const matchesTarget = ({dependency}) =>
                !target ||
                dependencyTargets(dependency).some(
                    ({name, version}) => target === `${name}@${version}`,
                );
            const sourceKey = ({repo, number}) => `${repo}#${number}`;
            const sources = new Map(inventory.map((item) => [sourceKey(item), item]));
            const describe = (group) => ({
                dependency: group.dependency,
                risk: group.risk,
                sources: group.requests.map((request) => {
                    const {sha, baseSha, patchBase, refreshTo, prepared, risk, profile} =
                        sources.get(sourceKey(request));
                    return {
                        repo: request.repo,
                        number: request.number,
                        ...(patchBase ? {patchBase} : {}),
                        sha,
                        baseSha,
                        risk,
                        profile,
                        ...(refreshTo ? {refreshTo} : {}),
                        ...(prepared ? {prepared} : {}),
                    };
                }),
                baseline: group.baseline || [],
                ...(group.missing ? {missing: group.missing} : {}),
                ...(group.pinSeed ? {pinSeed: group.pinSeed} : {}),
                ...(group.replacements ? {replacements: group.replacements} : {}),
            });
            const obsolete = [];
            const inspected = new Set();

            while (true) {
                const {
                    groups,
                    incomplete,
                    excluded: blockedGroups,
                } = rankGroups([...sources.values()]);
                const complete = groups.filter(
                    (group) => matchesRisk(group) && matchesTarget(group),
                );
                let group = includeCurrent
                    ? complete[0]
                    : complete.find(({requests}) =>
                          requests.some((item) => sources.get(sourceKey(item)).refreshTo),
                      );
                let preparationBlocked;
                if (!group && prepareMissing && !complete.length) {
                    const active = new Set(
                        [...openPulls.values()]
                            .flat()
                            .filter(isPreparedSource)
                            .map((pr) => pr.head.ref),
                    );
                    const candidates = [];
                    for (const item of incomplete) {
                        if (!matchesRisk(item)) continue;
                        const {name} = item.dependency;
                        if (target && !target.startsWith(`${name}@`)) continue;
                        if (target && !matchesTarget(item) && declares(cli.manifest, name))
                            cliLock ||= JSON.parse(
                                await readSource('cli', cli.sha, 'package-lock.json'),
                            );
                        const replacement = retargetGroup(item, {
                            graph,
                            baselines,
                            sources,
                            inputs,
                            holds,
                            target,
                            cliVersion: cliLock?.packages[`node_modules/${name}`]?.version,
                        });
                        if (replacement) candidates.push(replacement);
                        else if (matchesTarget(item)) candidates.push(item);
                    }
                    // A verified pin seed supplies the target even when its own CI is red.
                    // Every replacement must be independently prepared and checked.
                    if (pinSeeds.length === 1) {
                        const [seed] = pinSeeds;
                        const ready = [...sources.values()].find(
                            (item) =>
                                item.repo === seed.repo &&
                                inputs.get(sourceKey(item))?.name ===
                                    inputs.get(sourceKey(seed)).name &&
                                inputs.get(sourceKey(item))?.version ===
                                    inputs.get(sourceKey(seed)).version,
                        );
                        if (!ready || ready.prepared) {
                            const withSeed = rankGroups(
                                ready ? [...sources.values()] : [...sources.values(), seed],
                            );
                            for (const item of withSeed.excluded.filter(({hold}) => hold)) {
                                if (!blockedGroups.some(({reason}) => reason === item.reason))
                                    blockedGroups.push(item);
                            }
                            const proposal = [...withSeed.groups, ...withSeed.incomplete].find(
                                (item) =>
                                    matchesRisk(item) &&
                                    matchesTarget(item) &&
                                    item.requests.some(
                                        (source) => sourceKey(source) === sourceKey(ready || seed),
                                    ),
                            );
                            if (proposal)
                                candidates.push({
                                    ...proposal,
                                    requests: proposal.requests.filter(
                                        (source) => sourceKey(source) !== sourceKey(seed),
                                    ),
                                    missing: [
                                        ...(proposal.missing || []),
                                        ...(ready ? [] : [seed.repo]),
                                    ].sort(),
                                    pinSeed: {
                                        repo: seed.repo,
                                        number: seed.number,
                                        sha: seed.sha,
                                        baseSha: seed.baseSha,
                                    },
                                });
                        }
                    }
                    if (conflicts.length) {
                        const ranked = rankGroups([...sources.values(), ...conflicts]);
                        for (const item of ranked.excluded.filter(({hold}) => hold)) {
                            if (!blockedGroups.some(({reason}) => reason === item.reason))
                                blockedGroups.push(item);
                        }
                        for (const item of [...ranked.groups, ...ranked.incomplete]) {
                            if (
                                !matchesRisk(item) ||
                                !matchesTarget(item) ||
                                item.dependency.related
                            )
                                continue;
                            const proposal = recoverConflicts(item, conflicts);
                            if (proposal) candidates.push(proposal);
                        }
                    }
                    const waiting = candidates.filter(({dependency}) =>
                        active.has(preparedBranch(dependency)),
                    );
                    const preparation = await findPreparation(
                        !target && waiting.length ? waiting : candidates,
                        graph,
                        masters,
                        openPulls,
                        readSource,
                        request,
                        registry,
                    );
                    group = preparation.group;
                    preparationBlocked = preparation.blocked;
                }

                const selected = group ? describe(group) : null;
                let removed = false;
                for (const source of isEmptyRebase ? selected?.sources || [] : []) {
                    const key = sourceKey(source);
                    if (!source.refreshTo || inspected.has(key)) continue;
                    inspected.add(key);
                    if (!(await isEmptyRebase(source))) continue;

                    obsolete.push(source);
                    sources.delete(key);
                    if (openPulls.has(source.repo)) {
                        openPulls.set(
                            source.repo,
                            openPulls.get(source.repo).filter((pr) => pr.number !== source.number),
                        );
                    }
                    removed = true;
                }
                if (removed) continue;

                return {
                    toolSha: env.GITHUB_SHA,
                    metapackageSha,
                    ...(includeCurrent ? {cliSha: cli.sha} : {}),
                    group: selected,
                    ...(collectPeers && !selected ? {peerSeeds, holds} : {}),
                    ...(obsolete.length ? {obsolete} : {}),
                    excluded,
                    blockedGroups,
                    ...(preparationBlocked ? {preparationBlocked} : {}),
                };
            }
        }
        const {groups, excluded: blockedGroups} = rankGroups(inventory);
        const eligibleGroups = groups.filter(
            (group) =>
                matchesRisk(group) &&
                (!cohortTarget ||
                    dependencyTargets(group.dependency).some(
                        ({name, version}) => cohortTarget === `${name}@${version}`,
                    )),
        );
        automaticReport = {groups: eligibleGroups, excluded: blockedGroups, riskSelection: risk};
        assert.ok(
            waveNumber <= Math.max(1, automaticReport.groups.length),
            'Group index is out of range',
        );
        const groupsToPlan = refreshed
            ? [refreshedGroup(refreshed, eligibleGroups, inventory)]
            : automaticReport.groups.slice(
                  waveNumber - 1,
                  waveNumber - 1 + (includeAlternatives ? MAX_GROUP_ATTEMPTS : 1),
              );
        const plans = [];
        const sources = new Map(inventory.map((item) => [`${item.repo}#${item.number}`, item]));
        const batch = batchGroups(env, groupsToPlan[0], eligibleGroups, graph, sources);
        const toVerify = [...new Set([...groupsToPlan, ...batch])];
        for (const group of toVerify) {
            const plan = await planCohort(
                {
                    ...env,
                    DEPENDENCY_TRAIN_WAVE: '1',
                    DEPENDENCY_TRAIN_COHORT_PRS: group.requests
                        .map(({repo, number}) => `${repo}#${number}`)
                        .join(','),
                    DEPENDENCY_TRAIN_COHORT_DEPENDENCY: group.dependency.name,
                },
                request,
                evidence,
                {
                    graphAt,
                    assess,
                    risk,
                    automatic: true,
                    frozenMetapackageSha: metapackageSha,
                    transitive: group.transitive,
                    baseline: group.baseline || [],
                    linkedDependency: group.dependency.related ? group.dependency : undefined,
                },
            );
            assert.equal(
                plan.metapackageSha,
                metapackageSha,
                'Metapackage advanced during selection',
            );
            assert.deepEqual(plan.cli, cli, 'CLI baseline advanced during selection');
            assert.deepEqual(
                plan.cohort.dependency,
                group.dependency,
                'Group input advanced during selection',
            );
            for (const item of plan.selected) {
                const original = sources.get(`${item.repo}#${item.number}`);
                assert.ok(
                    item.sha === original.sha && item.baseSha === original.baseSha,
                    'Group source advanced during selection',
                );
                if (refreshed) {
                    assert.equal(item.risk, original.risk, 'Refreshed group risk changed');
                    assert.equal(item.profile, original.profile, 'Refreshed group profile changed');
                }
            }
            plans.push(plan);
        }
        if (plans.length) {
            const plan = batch.length
                ? combinePlans(batch.map((group) => plans[toVerify.indexOf(group)]))
                : plans[0];
            const alternatives = plans.slice(1, groupsToPlan.length);
            return {
                ...plan,
                automaticGroups: automaticReport,
                excluded,
                ...(includeAlternatives ? {alternatives} : {}),
            };
        }
    }
    const waves = mode === 'cohort' ? [] : candidateWaves(inventory);
    assert.ok(
        waveNumber <= Math.max(1, waves.length),
        `Wave ${waveNumber} is out of range; inventory contains ${waves.length} wave(s)`,
    );
    const selected = (waves[waveNumber - 1] || []).map(({createdAt, ...item}) => item);

    for (const item of selected) {
        Object.assign(
            graph.find((node) => node.repo === item.repo),
            {
                sha: item.sha,
                manifest: item.manifest,
            },
        );
    }

    const moscowDate = new Date(Date.now() + 3 * 60 * 60_000).toISOString().slice(0, 10);
    const plan = {
        schema: 1,
        toolSha: env.GITHUB_SHA,
        metapackageSha,
        readyBy: `${moscowDate}T05:00:00.000Z`,
        cli: structuredClone(cli),
        graph,
        selected,
        excluded,
        inventory: (mode === 'cohort' ? [] : inventory).map(candidateIdentity),
        waves: waves.map((wave) => wave.map(candidateIdentity)),
        selection: {
            wave: waveNumber,
            totalWaves: waves.length,
            waveSize: WAVE_SIZE,
            eligibleCount: mode === 'cohort' ? 0 : inventory.length,
            repositories: repos,
            unsupported,
        },
    };
    if (automaticReport) plan.automaticGroups = automaticReport;
    plan.id = planId(plan);
    if (selected.length) buildOrder(graph, selected);
    return validatePlan(plan);
}

function refreshedGroup(receipt, groups, inventory) {
    const group = groups.find(
        (item) =>
            isDeepStrictEqual(item.dependency, receipt.dependency) &&
            isDeepStrictEqual(item.requests, receipt.requests) &&
            isDeepStrictEqual(item.baseline || [], receipt.baseline),
    );
    assert.ok(group, 'Refreshed group is no longer eligible; inspect the current sources');
    for (const source of receipt.sources) {
        const item = inventory.find(
            ({repo, number}) => repo === source.repo && number === source.number,
        );
        for (const key of ['sha', 'baseSha', 'risk', 'profile']) {
            assert.equal(
                item?.[key],
                source[key],
                `${source.repo}#${source.number}: refreshed ${key} changed`,
            );
        }
    }
    return group;
}

function renderSelection(plan) {
    if (plan.inspected)
        return [
            '## Manual integration blocked',
            ...plan.blockers,
            ...plan.inspected.map(
                (item) => item.repo + '#' + item.number + ' ' + item.sha + ' ' + item.profile,
            ),
            'Build order: ' + plan.order.join(' → '),
            '',
        ].join('\n');
    const held = (plan.automaticGroups?.excluded || []).filter(({hold}) => hold);
    if (plan.schema === 2) {
        return [
            plan.automaticGroups
                ? plan.cohort.batch
                    ? '## Automatic batch of independent groups'
                    : '## Automatic coordinated dependency group'
                : plan.cohort.integration
                  ? '## Manual integration (no automatic merge)'
                  : '## Manual dependency cohort',
            '',
            `${plan.selected.length} exact source PRs; the group is indivisible and is **not yet verified**.`,
            ...(plan.cohort.dependency
                ? [
                      `${transitiveGroup(plan) ? 'Transitive lock update' : 'Shared dependency'}: **${dependencyTargets(
                          plan.cohort.dependency,
                      )
                          .map(({name, version}) => `${name}@${version}`)
                          .join(', ')}**.`,
                      '',
                  ]
                : []),
            `Group risk: **${groupRisk(plan.selected)}**.`,
            '',
            '| Source | Exact head | Risk | Profile |',
            '| --- | --- | --- | --- |',
            ...plan.selected.map(
                (node) =>
                    `| ${node.repo}#${node.number} | \`${node.sha}\` | ${node.risk} | ${node.profile} |`,
            ),
            '',
            `Build order: ${buildOrder(plan.graph, plan.selected)
                .map((node) => node.repo)
                .join(' → ')}.`,
            '',
            ...held.slice(0, SUMMARY_LIMIT).map(({reason}) => `- ${reason}`),
            ...(held.length ? [''] : []),
            'All selected packages and affected consumers share one candidate. Direct CLI and VSC updates retain their separate verification paths. No merge, release or schedule is enabled.',
            '',
        ].join('\n');
    }
    const clean = (value) => String(value).replace(/[|\r\n]/g, ' ');
    const lines = [
        '## Morning candidate selection',
        '',
        `Target readiness: **08:00 Europe/Moscow** (${plan.readyBy}).`,
        '',
        plan.selected.length
            ? `${plan.selected.length} source PR(s) selected; **not yet verified**.`
            : 'No eligible updates selected. **No candidate has been validated.**',
        '',
        '| Source | Exact head | Risk |',
        '| --- | --- | --- |',
    ];
    for (const item of plan.selected) {
        lines.push(`| ${item.repo}#${item.number} | \`${item.sha}\` | ${clean(item.risk)} |`);
    }

    if (plan.automaticGroups) {
        const {riskSelection: risk, groups} = plan.automaticGroups;
        lines.push(
            '',
            `Complete coordinated groups: **${groups.length}**. ` +
                (risk.exact
                    ? `Exact risk: **${risk.exact}**.`
                    : `Risk ceiling: **${risk.maxRisk}**.`),
        );
    }

    if (plan.selection && !plan.automaticGroups) {
        const waveLabel = plan.selection.totalWaves
            ? `Wave **${plan.selection.wave}/${plan.selection.totalWaves}**; `
            : 'No eligible waves; ';
        lines.push(
            '',
            `Inventory scope: **${plan.selection.repositories.length} repositories** ` +
                `(${plan.selection.repositories.join(', ')}). Direct CLI and VSC updates are excluded.`,
            '',
            waveLabel +
                `${plan.selection.eligibleCount} eligible low-risk PR(s) in the full inventory.`,
            '',
            '### Planned waves',
            '',
            'Each wave is independent, not cumulative. There is no automatic advance or merge. ' +
                'After source merges, refresh remaining PRs and CI, then generate a fresh plan.',
        );

        for (const [index, wave] of plan.waves.slice(0, SUMMARY_LIMIT).entries()) {
            lines.push(
                `- Wave ${index + 1}: ${wave.map((item) => `${item.repo}#${item.number}`).join(', ')}`,
            );
        }

        if (plan.waves.length > SUMMARY_LIMIT) {
            lines.push(
                `- Showing ${SUMMARY_LIMIT}/${plan.waves.length} waves; see the full artifact.`,
            );
        }

        if (plan.selection.unsupported.length) {
            lines.push('', '### Registered packages outside the CLI build graph', '');

            for (const item of plan.selection.unsupported) {
                lines.push(`- ${item.repo}: ${clean(item.reason)}`);
            }
        }
    }
    if (plan.automaticGroups?.excluded.length) {
        lines.push('', '### Blocked coordinated groups', '');
        for (const item of plan.automaticGroups.excluded.slice(0, SUMMARY_LIMIT)) {
            lines.push(
                `- ${clean(item.dependency.name)}@${clean(item.dependency.version)}: ${clean(item.reason)}`,
            );
        }
    }
    if (plan.excluded.length) {
        lines.push('', '### Excluded candidates', '');
        for (const item of plan.excluded.slice(0, SUMMARY_LIMIT))
            lines.push(`- ${item.repo}#${item.number}: ${clean(item.reason)}`);

        if (plan.excluded.length > SUMMARY_LIMIT) {
            lines.push(
                `- Showing ${SUMMARY_LIMIT}/${plan.excluded.length} exclusions; see the full artifact.`,
            );
        }
    }

    lines.push(
        '',
        'The full frozen inventory and all exclusions are in artifact **dependency-train-plan**, file `train-plan.json`.',
    );
    return lines.join('\n') + '\n';
}

async function select(env, mode) {
    const receipt = readRefreshReceipt(env);
    if (mode === 'resume' && !receipt) {
        if (env.DEPENDENCY_TRAIN_REFRESH_REQUIRED === 'true') {
            fs.appendFileSync(env.GITHUB_OUTPUT, 'selected=0\nattempts=0\n');
            return;
        }
        const discovery = read('train-plan.json');
        if (env.DEPENDENCY_TRAIN_INTEGRATION_DRY_RUN === 'true' && discovery.inspected) {
            fs.appendFileSync(env.GITHUB_OUTPUT, 'selected=0\nattempts=0\n');
            return;
        }
        const plan = validatePlan(discovery);
        let attempts = 1;
        while (attempts < MAX_GROUP_ATTEMPTS && fs.existsSync(`train-plan-${attempts}.json`))
            attempts++;
        fs.appendFileSync(
            env.GITHUB_OUTPUT,
            `selected=${plan.selected.length}\nattempts=${attempts}\n`,
        );
        return;
    }
    if (receipt) {
        assert.equal(mode, 'resume');
        const discovered = validatePlan(read('train-plan.json'));
        if (discovered.selected.length)
            assert.deepEqual(primaryDependency(discovered), receipt.dependency);
        const request = (route) => github(route, {token: env.GH_TOKEN});
        await waitForRefreshedGroup(receipt, request, env.GH_TOKEN);
    }

    const {alternatives = [], ...plan} = await planTrain(env, undefined, undefined, {
        includeAlternatives: true,
    });
    write('train-plan.json', plan);
    for (const [index, alternative] of alternatives.entries()) {
        write(`train-plan-${index + 1}.json`, alternative);
    }
    fs.appendFileSync(
        env.GITHUB_OUTPUT,
        `selected=${plan.selected.length}\nattempts=${1 + alternatives.length}\n` +
            `target=${plan.cohort?.dependency ? `${plan.cohort.dependency.name}@${plan.cohort.dependency.version}` : ''}\n`,
    );
    fs.appendFileSync(env.GITHUB_STEP_SUMMARY, renderSelection(plan));
}

if (require.main === module) {
    select(process.env, process.argv[2]).catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
    });
}

module.exports = {allowlist, assess, graphAt, planTrain, renderSelection, refreshedGroup};
