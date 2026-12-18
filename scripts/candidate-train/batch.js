'use strict';

const assert = require('node:assert/strict');
const {buildOrder, planId, validatePlan} = require('./common');
const {linkedFamily} = require('./cohort');

const byRepo = (a, b) => a.repo.localeCompare(b.repo);

// Refresh still owns one exact seed. Additional groups must already be complete.
function batchGroups(env, primary, eligible, graph, sources) {
    const value = env.DEPENDENCY_TRAIN_BATCH_SIZE || '1';
    assert.ok(['1', '2', '3'].includes(value), 'DEPENDENCY_TRAIN_BATCH_SIZE must be 1, 2 or 3');
    if (
        !primary ||
        value === '1' ||
        env.DEPENDENCY_TRAIN_COHORT_TARGET ||
        Number(env.DEPENDENCY_TRAIN_WAVE || 1) !== 1
    )
        return [];
    const groups = [];
    const used = new Set();
    for (const group of [primary, ...eligible.filter((item) => item !== primary)]) {
        const {dependency, risk, transitive, requests, baseline = []} = group;
        if (groups.length === Number(value)) break;
        if (group !== primary && !groups.length) break;
        if (transitive || dependency.related || !['low', 'medium'].includes(risk)) continue;
        if (
            groups.some(
                ({dependency: {name}}) =>
                    name === dependency.name || linkedFamily([name, dependency.name]),
            )
        )
            continue;
        const nodes = requests.map(({repo, number}) => sources.get(repo + '#' + number));
        if (nodes.some((node) => node.reconciles)) continue;
        const affected = [...baseline, ...buildOrder(graph, nodes)].filter(
            (node) => node.repo !== 'cli',
        );
        if (affected.some((node) => used.has(node.repo))) continue;
        for (const node of affected) used.add(node.repo);
        groups.push(group);
    }
    return groups.length > 1 ? groups : [];
}

// Every member has passed planCohort separately against the same immutable baseline.
// The batch marker and every exact version participate in the existing plan hash.
function combinePlans(plans) {
    const [primary, ...others] = plans;
    for (const plan of others) {
        assert.equal(plan.toolSha, primary.toolSha);
        assert.equal(plan.metapackageSha, primary.metapackageSha);
        assert.deepEqual(plan.cli, primary.cli);
    }
    const selected = plans.flatMap((plan) => plan.selected).sort(byRepo);
    const baseline = plans.flatMap((plan) => plan.cohort.baseline || []).sort(byRepo);
    const graph = primary.graph.map((node) => {
        const source = selected.find((item) => item.repo === node.repo);
        return source ? {repo: source.repo, sha: source.sha, manifest: source.manifest} : node;
    });
    const cohort = {
        requests: selected.map(({repo, number}) => ({repo, number})),
        batch: true,
        dependency: {
            ...primary.cohort.dependency,
            related: others.map((plan) => plan.cohort.dependency),
        },
        ...(baseline.length ? {baseline} : {}),
    };
    const plan = {...primary, cohort, graph, selected};
    plan.id = planId(plan);
    buildOrder(graph, selected);
    return validatePlan(plan);
}

module.exports = {batchGroups, combinePlans};
