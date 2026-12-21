#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const {isDeepStrictEqual} = require('node:util');
const {mergeSnapshot} = require('./source-status');
const {sourceDependency} = require('./cohort');
const {OWNER, SHA, github, pages, buildOrder, write} = require('./common');
const {
    fetchCheckRuns,
    fetchRequiredChecks,
    deriveChecksGreen,
    latestRequiredRun,
} = require('../auto-merge');
const {groupRisk, riskWeight} = require('./risk');
const {requireDeepProfile} = require('./deep-profile');
const {verifyManualTestpack} = require('./manual-testpack');
const {hasExactApproval, reviewerFor} = require('./verified-automation');
const {verifiedVerdict} = require('./verdict');
const {
    acceptsDocumentFailure,
    authorizeControl,
    requireOperatorWrite,
} = require('./control-authorization');
const {packageRegistrationsAt} = require('./metapackage');
const {selectMergeMethod, rebaseTrees, verifyRebase} = require('./merge-method');
const {isPreparedSource, preparedBranch} = require('./prepare-policy');
const {closeReplacedPull} = require('./prepare-plan');
const {candidateFile} = require('./open-candidate');
const {assertNotHeld, readSourceHold} = require('./holds');

// Preview can fail after verdict verification but before the first merge snapshot.
// Carry only the verified identity for the observer. This is never a merge receipt.
class CandidateCheckError extends Error {
    constructor(candidate, verified, message) {
        super(message);
        this.candidate = candidate;
        this.trainId = verified.plan.id;
        this.checkId = verified.checkId;
    }
}

function cliBlockers(checks, required, sha) {
    const reasons = [];
    for (const check of required) {
        const run = latestRequiredRun(checks.check_runs, check, sha, {allowUnboundPublisher: true});
        if (run?.status === 'completed' && run.conclusion === 'success') continue;
        const state = run?.status === 'completed' ? run.conclusion : run?.status;
        const name = check.context
            .replace(/[^a-zA-Z0-9._/-]+/g, ' ')
            .trim()
            .slice(0, 80);
        reasons.push(name + ' - ' + (state || 'missing'));
    }
    return [...new Set(reasons)].join(' / ');
}

async function readVerifiedCandidate(number, request, token, readChecks = fetchCheckRuns, options) {
    assert.ok(Number.isSafeInteger(number) && number > 0);
    const pr = await request(`/repos/${OWNER}/cli/pulls/${number}`);
    assert.equal(pr.user?.login, 'diplodoc-bot');
    if (options?.automaticChecks) {
        assert.equal(pr.state, 'open', 'The CLI candidate is closed');
    }
    assert.equal(pr.merged, false, 'Never merge a temporary CLI candidate');
    assert.equal(pr.head.repo?.full_name, `${OWNER}/cli`);
    assert.equal(pr.base.repo?.full_name, `${OWNER}/cli`);
    assert.equal(pr.base.ref, 'master');
    assert.match(pr.head.sha, SHA);
    const candidate = {owner: OWNER, repo: 'cli', number, sha: pr.head.sha};
    const [planBytes, proofBytes, checks] = await Promise.all([
        candidateFile(candidate.sha, 'plan.json', request),
        candidateFile(candidate.sha, 'proof.json', request),
        readChecks(token, OWNER, 'cli', candidate.sha),
    ]);
    const verified = verifiedVerdict(checks.check_runs, candidate, planBytes, proofBytes, options);
    const integration = verified.plan.cohort?.integration;
    if (integration) {
        assert.ok(
            !options?.automaticChecks && !options?.allowDocumentFailure,
            'Manual integration requires a successful check and a manual operator',
        );
        assert.equal(pr.state, 'open');
    }
    if (options?.automaticChecks || integration) {
        const required = await (
            options?.automaticChecks ||
            options?.integrationChecks ||
            fetchRequiredChecks
        )(token, OWNER, 'cli', 'master');
        if (!required.length)
            throw new CandidateCheckError(candidate, verified, 'Missing CLI required checks');
        // CLI always runs Dependency Review, even where it is not a required status.
        const gates = [...required, {context: 'Dependency Review', appId: 15368}];
        if (!deriveChecksGreen(checks, gates, candidate.sha, {allowUnboundPublisher: true})) {
            throw new CandidateCheckError(
                candidate,
                verified,
                'CLI checks: ' + cliBlockers(checks, gates, candidate.sha),
            );
        }
    }
    assert.ok(
        verified.plan.schema === 2 && (verified.plan.cohort?.dependency || integration),
        'The merge entrypoint requires a complete coordinated dependency group',
    );
    assert.equal(pr.head.ref, `codex/dependency-candidate-${verified.plan.id}`);
    const commit = await request(`/repos/${OWNER}/cli/git/commits/${candidate.sha}`);
    assert.deepEqual(
        commit.parents.map((parent) => parent.sha),
        [verified.plan.cli.sha],
    );
    return {...verified, candidate};
}

async function baselineUnchanged(plan, request, registrationsBySha = new Map()) {
    const cli = await request(`/repos/${OWNER}/cli/branches/master`);
    assert.equal(cli.commit.sha, plan.cli.sha, 'cli baseline changed; rebuild the train');

    const meta = await request(`/repos/${OWNER}/diplodoc/branches/master`);
    if (meta.commit.sha !== plan.metapackageSha) {
        const registrationsAt = (sha) => {
            if (!registrationsBySha.has(sha)) {
                registrationsBySha.set(sha, packageRegistrationsAt(sha, request));
            }
            return registrationsBySha.get(sha);
        };
        const [frozen, current] = await Promise.all([
            registrationsAt(plan.metapackageSha),
            registrationsAt(meta.commit.sha),
        ]);
        const changedPath = [...new Set([...frozen.keys(), ...current.keys()])].find(
            (directory) => !isDeepStrictEqual(frozen.get(directory), current.get(directory)),
        );
        assert.ok(
            !changedPath,
            `diplodoc package input changed (${changedPath}); rebuild the train`,
        );
    }
    for (const {repo, sha} of plan.cohort?.baseline || []) {
        assert.equal(
            (await request(`/repos/${OWNER}/${repo}/branches/master`)).commit.sha,
            sha,
            `${repo}: unchanged group consumer advanced; rebuild the train`,
        );
    }
}

async function verifyOpenSource(item, pr, request, token, evidence, metapackageSha) {
    const prefix = `/repos/${OWNER}/${item.repo}`;
    assert.equal(pr.state, 'open');
    assert.equal(pr.draft, false);
    assert.equal(pr.base.sha, item.baseSha, `${item.repo}: source base changed`);
    assert.equal((await request(`${prefix}/branches/master`)).commit.sha, item.baseSha);
    const checks = await evidence.fetchCheckRuns(token, OWNER, item.repo, item.sha);
    const required = await evidence.fetchRequiredChecks(token, OWNER, item.repo, 'master');
    assert.ok(
        deriveChecksGreen(checks, required, item.sha, {allowUnboundPublisher: true}),
        `${item.repo}: required exact-head CI is not green`,
    );
    if (item.manualTestpack) {
        await verifyManualTestpack(item, pr, metapackageSha, item.manualTestpack, request);
    } else await requireDeepProfile(item, checks, request);
}

async function sourceReady(item, request, token, evidence, operator, plan) {
    assert.ok(!['cli', 'vsc', 'infra'].includes(item.repo), 'Unsupported merge target');
    if (operator && !operator.automatic) await requireOperatorWrite(item.repo, operator, request);
    const prefix = `/repos/${OWNER}/${item.repo}`;
    const pr = await request(`${prefix}/pulls/${item.number}`);
    assert.equal(pr.head.repo?.full_name, `${OWNER}/${item.repo}`);
    assert.equal(pr.base.repo?.full_name, `${OWNER}/${item.repo}`);
    assert.equal(pr.base.ref, 'master');
    assert.equal(pr.head.sha, item.sha, `${item.repo}: source head changed`);
    const hold = await readSourceHold(item.repo, pr, request);
    if (plan.cohort.integration) assert.ok(!hold, item.repo + ': held');
    if (hold) assertNotHeld(plan.cohort.dependency, [hold]);
    const prepared =
        plan.cohort.dependency &&
        isPreparedSource(pr) &&
        !(plan.cohort.batch && plan.cohort.companions?.includes(item.repo)) &&
        pr.head.ref === preparedBranch(sourceDependency(plan, item.repo))
            ? {prepared: true}
            : {};
    if (pr.merged === true) {
        const commit = await request(`${prefix}/git/commits/${pr.merge_commit_sha}`);
        if (commit.parents[0]?.sha !== item.baseSha) {
            await verifyRebase(item, commit, await rebaseTrees(item, pr.commits, request), request);
        }
        assert.equal(
            (await request(`${prefix}/branches/master`)).commit.sha,
            pr.merge_commit_sha,
            `${item.repo}: previously merged source advanced; rebuild the train`,
        );
        return {
            repo: item.repo,
            number: item.number,
            sha: item.sha,
            ...prepared,
            merged: true,
            commit: pr.merge_commit_sha,
        };
    }
    await verifyOpenSource(item, pr, request, token, evidence, plan.metapackageSha);
    if (plan.cohort.integration) {
        const reviews = await pages(prefix + '/pulls/' + item.number + '/reviews', request);
        const latest = new Map();
        for (const review of reviews) {
            if (
                review.user?.type === 'User' &&
                ![pr.user.login, 'diplodoc-bot', 'yc-ui-bot'].includes(review.user.login) &&
                ['MEMBER', 'OWNER', 'COLLABORATOR'].includes(review.author_association) &&
                ['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(review.state)
            )
                latest.set(review.user.login, review);
        }
        assert.ok(
            [...latest.values()].some(
                (review) => review.state === 'APPROVED' && review.commit_id === item.sha,
            ),
            item.repo + ': missing exact human approval',
        );
    }
    if (operator?.automatic) {
        assert.ok(
            await hasExactApproval(
                `${prefix}/pulls/${item.number}`,
                request,
                reviewerFor(pr),
                item.sha,
            ),
            `${item.repo}: missing automated approval on the verified SHA`,
        );
    }
    const review = await request('/graphql', {
        method: 'POST',
        body: {
            query: 'query($owner:String!,$repo:String!,$number:Int!){repository(owner:$owner,name:$repo){squashMergeAllowed rebaseMergeAllowed pullRequest(number:$number){headRefOid baseRefOid reviewDecision mergeStateStatus}}}',
            variables: {owner: OWNER, repo: item.repo, number: item.number},
        },
    });
    assert.ok(!review.errors?.length, 'Review state is unavailable');
    const repository = review.data?.repository;
    const state = repository?.pullRequest;
    assert.equal(state?.headRefOid, item.sha, `${item.repo}: source head changed`);
    assert.equal(state?.baseRefOid, item.baseSha, `${item.repo}: source base changed`);
    assert.ok(
        state.reviewDecision === 'APPROVED' ||
            (!plan.cohort.integration && state.reviewDecision === null),
        state.reviewDecision === 'CHANGES_REQUESTED'
            ? `${item.repo}: changes requested`
            : state.reviewDecision === undefined
              ? `${item.repo}: review unavailable`
              : `${item.repo}: required review is missing`,
    );
    assert.equal(
        state.mergeStateStatus,
        'CLEAN',
        state.mergeStateStatus === 'DIRTY'
            ? `${item.repo}: merge conflict`
            : `${item.repo}: GitHub merge gate is not green`,
    );
    const mergeMethod = await selectMergeMethod(item.repo, repository, request);
    const source = {
        repo: item.repo,
        number: item.number,
        sha: item.sha,
        ...prepared,
        merged: false,
        mergeMethod,
    };
    if (mergeMethod === 'squash') return source;

    // GitHub may return null while calculating rebaseability. The linear
    // history check below proves the PR already starts at the exact target base.
    assert.notEqual(
        pr.rebaseable,
        false,
        `${item.repo}: GitHub reports that this PR cannot be rebased`,
    );
    const trees = await rebaseTrees(item, pr.commits, request);
    return {...source, trees};
}

function shortReason(error) {
    return String(error?.message || 'Verification failed')
        .split(/\r?\n/, 1)[0]
        .slice(0, 240);
}

function readinessNotice(report, error, env) {
    const verifiedFailure =
        error instanceof CandidateCheckError &&
        error.candidate.number === Number(env.CANDIDATE_PR) &&
        error.candidate.sha === env.AUTOMATIC_CANDIDATE_SHA &&
        error.trainId === env.CONFIRM_TRAIN_ID &&
        String(error.checkId) === env.AUTOMATIC_CHECK_ID;
    return {
        schema: 1,
        candidateNumber: Number(env.CANDIDATE_PR),
        requestCheckId: Number(env.REQUEST_CHECK_ID || 0),
        ...(verifiedFailure ? {candidateSha: error.candidate.sha, trainId: error.trainId} : {}),
        ...(report
            ? {
                  candidateSha: report.candidate.sha,
                  trainId: report.trainId,
                  sources: report.readiness,
              }
            : {}),
        ...(error ? {reason: shortReason(error)} : {}),
    };
}

function reportAnnotation(report, error, env = process.env) {
    const data = readinessNotice(report, error, env);
    if (report && env.GITHUB_OUTPUT) {
        fs.appendFileSync(env.GITHUB_OUTPUT, `snapshot=${JSON.stringify(mergeSnapshot(report))}\n`);
    }
    const wire = JSON.stringify(data)
        .replaceAll('%', '%25')
        .replaceAll('\r', '%0D')
        .replaceAll('\n', '%0A');
    console.log(
        `::notice file=scripts/candidate-train/merge.js,title=Dependency train readiness::${wire}`,
    );
}

async function mergeTrain(
    env = process.env,
    request = (route, options) =>
        github(route, {
            token:
                (options?.method || 'GET') === 'GET' || route === '/graphql'
                    ? env.GH_READ_TOKEN || env.GH_TOKEN
                    : env.GH_TOKEN,
            ...options,
        }),
    evidence = {fetchCheckRuns, fetchRequiredChecks},
    save = () => {},
) {
    assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch', 'Merging requires a dispatch');
    const live = env.DEPENDENCY_TRAIN_MERGE_APPROVED === 'true';
    const evidenceToken = env.GH_READ_TOKEN || env.GH_TOKEN;
    const verificationOptions = {
        allowDocumentFailure: acceptsDocumentFailure(env),
        integrationChecks: evidence.fetchRequiredChecks,
        automaticChecks: env.AUTOMATIC_CHECK_ID ? evidence.fetchRequiredChecks : undefined,
    };
    const verified = await readVerifiedCandidate(
        Number(env.CANDIDATE_PR),
        request,
        evidenceToken,
        evidence.fetchCheckRuns,
        verificationOptions,
    );
    const {plan, candidate} = verified;
    const operator = await authorizeControl(env, verified, request);
    if (live) {
        assert.equal(env.CONFIRM_TRAIN_ID, plan.id, 'Confirm the exact verified train ID');
    }
    const report = {
        schema: 1,
        trainId: plan.id,
        candidate,
        checkId: verified.checkId,
        operator,
        ...(verified.verdict.evidence.documents ? {} : {documentFailureWaived: true}),
        ...(env.REQUEST_CHECK_ID ? {requestCheckId: Number(env.REQUEST_CHECK_ID)} : {}),
        dryRun: !live,
        sources: [],
        readiness: plan.selected.map(({repo, number, sha}) => ({
            repo,
            number,
            sha,
            status: 'unchecked',
        })),
        complete: false,
    };
    save(report);
    const registrationsBySha = new Map();
    try {
        if (live) {
            const risk = groupRisk(plan.selected);
            const maxRisk = env.DEPENDENCY_TRAIN_MAX_RISK || 'low';

            assert.ok(
                riskWeight(risk) <= riskWeight(maxRisk),
                `Candidate risk ${risk} exceeds DEPENDENCY_TRAIN_MAX_RISK=${maxRisk}`,
            );
        }

        await baselineUnchanged(plan, request, registrationsBySha);
        const ordered = buildOrder(plan.graph, plan.selected)
            .map((node) => plan.selected.find((item) => item.repo === node.repo))
            .filter(Boolean);
        const readinessByRepo = new Map(report.readiness.map((row) => [row.repo, row]));
        const inspect = async (item) => {
            const row = readinessByRepo.get(item.repo);
            try {
                const state = await sourceReady(
                    item,
                    request,
                    evidenceToken,
                    evidence,
                    operator,
                    plan,
                );
                row.status = state.merged ? 'merged' : 'ready';
                delete row.reason;
                return state;
            } catch (error) {
                Object.assign(row, {status: 'blocked', reason: shortReason(error)});
                throw error;
            }
        };

        // Report every source, and keep the first failure as the reason the group stopped.
        let blocker;
        for (const item of ordered) {
            try {
                const {trees: _trees, ...source} = await inspect(item);
                report.sources.push(source);
            } catch (error) {
                blocker ||= error;
            }
        }
        save(report);
        if (blocker) throw blocker;
        if (!live) return report;
        for (const item of ordered) {
            const row = report.sources.find((source) => source.repo === item.repo);
            if (row.merged) continue;
            await baselineUnchanged(plan, request, registrationsBySha);
            const current = await readVerifiedCandidate(
                candidate.number,
                request,
                evidenceToken,
                evidence.fetchCheckRuns,
                verificationOptions,
            );
            await authorizeControl(env, current, request);
            assert.deepEqual(current.candidate, candidate, 'Candidate changed during the merge');
            assert.deepEqual(
                current.verdict,
                verified.verdict,
                'Verification changed during the merge',
            );
            let target;
            for (const source of ordered) {
                const ready = await inspect(source);
                if (source.repo === item.repo) target = ready;
            }
            assert.ok(
                target && !target.merged,
                `${item.repo}: source was merged concurrently; repeat preview`,
            );

            // GitHub only pins the PR head, so read the target base last.
            const prefix = `/repos/${OWNER}/${item.repo}`;
            const base = await request(`${prefix}/branches/master`);
            assert.equal(base.commit.sha, item.baseSha, `${item.repo}: source base changed`);

            let result;
            try {
                result = await request(`${prefix}/pulls/${item.number}/merge`, {
                    method: 'PUT',
                    body: {sha: item.sha, merge_method: target.mergeMethod},
                });
                assert.equal(result.merged, true, `${item.repo}: merge was refused`);
            } catch (error) {
                Object.assign(readinessByRepo.get(item.repo), {
                    status: 'blocked',
                    reason: 'source merge failed',
                });
                throw error;
            }
            Object.assign(row, {merged: true, commit: result.sha, mergeMethod: target.mergeMethod});
            readinessByRepo.get(item.repo).status = 'merged';
            save(report);
            const merged = await request(`${prefix}/git/commits/${result.sha}`);
            if (target.mergeMethod === 'rebase') {
                await verifyRebase(item, merged, target.trees, request);
            } else {
                assert.equal(
                    merged.parents[0]?.sha,
                    item.baseSha,
                    `${item.repo}: merged baseline differs from the verified baseline`,
                );
            }
        }
        for (const row of report.sources.filter((source) => source.prepared)) {
            try {
                await closeReplacedPull(row, sourceDependency(plan, row.repo), request);
            } catch (error) {
                console.warn(
                    `${row.repo}#${row.number}: check superseded PR manually (${error.message})`,
                );
            }
        }
        report.complete = true;
        save(report);
        return report;
    } catch (error) {
        report.error = error.message;
        save(report);
        throw error;
    }
}

/** The first reader token is CLI-only; the canonical App verdict supplies the precise scope. */
async function inventory(env = process.env) {
    assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch');
    const verified = await readVerifiedCandidate(
        Number(env.CANDIDATE_PR),
        (route, options) => github(route, {token: env.GH_TOKEN, ...options}),
        env.GH_TOKEN,
        fetchCheckRuns,
        {
            allowDocumentFailure: acceptsDocumentFailure(env),
        },
    );
    const repositories = [
        ...new Set([...verified.plan.selected.map((source) => source.repo), 'cli']),
    ];
    const readers = new Set([...repositories, 'infra', 'diplodoc']);
    if (verified.plan.selected.some((source) => source.manualTestpack)) readers.add('testpack');
    fs.appendFileSync(
        env.GITHUB_OUTPUT,
        `repositories=${repositories.join(',')}\nread-repositories=${[...readers].join(',')}\n`,
    );
}

if (require.main === module && process.argv[2] === 'inventory') {
    inventory().catch((error) => {
        reportAnnotation(undefined, error);
        console.error(error.message);
        process.exitCode = 1;
    });
} else if (require.main === module) {
    let latestReport;
    mergeTrain(process.env, undefined, undefined, (report) => {
        latestReport = report;
        write('merge-progress.json', report);
    })
        .then((report) => {
            reportAnnotation(report);
            if (process.env.GITHUB_OUTPUT)
                fs.appendFileSync(
                    process.env.GITHUB_OUTPUT,
                    `repositories=${[...new Set([...report.sources.map((item) => item.repo), 'cli'])].join(',')}\ntrain-id=${report.trainId}\ncandidate-sha=${report.candidate.sha}\n`,
                );
            if (process.env.GITHUB_STEP_SUMMARY)
                fs.appendFileSync(
                    process.env.GITHUB_STEP_SUMMARY,
                    `Verified train ${report.trainId}: ${report.sources.filter((item) => item.merged).length}/${report.sources.length} merged. ${report.dryRun ? 'Preview only.' : report.operator.automatic ? 'Automatic merge.' : 'Operator-requested merge.'}\n`,
                );
        })
        .catch((error) => {
            reportAnnotation(latestReport, error);
            console.error(error.message);
            process.exitCode = 1;
        });
}

module.exports = {
    readinessNotice,
    candidateFile,
    readVerifiedCandidate,
    baselineUnchanged,
    verifyOpenSource,
    sourceReady,
    mergeTrain,
};
