'use strict';

const assert = require('node:assert/strict');
const {assertRiskProfile} = require('./risk');

const MAX_COMPANIONS = 5;
const MAX_COHORT_SIZE = 40;
const DEPENDENCY_SECTIONS = [
    'dependencies',
    'devDependencies',
    'peerDependencies',
    'optionalDependencies',
];
const PACKAGE = /^(?:@[a-z0-9][a-z0-9-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const VERSION = /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/;
const LINKED_FAMILIES = [
    ['react', 'react-dom', '@types/react', '@types/react-dom'],
    ['lodash', '@types/lodash'],
];

function linkedFamily(names) {
    return LINKED_FAMILIES.some((family) => names.every((name) => family.includes(name)));
}

function dependencyTargets(dependency) {
    const {name, version, related = []} = dependency;
    return [{name, version}, ...related];
}

function validateDependencyTargets(dependency, batch = false) {
    assert.deepEqual(Object.keys(dependency).sort(), [
        'name',
        ...(dependency.related ? ['related'] : []),
        'version',
    ]);
    const targets = dependencyTargets(dependency);
    const names = targets.map((target) => target.name);
    for (const target of targets) {
        assert.deepEqual(Object.keys(target).sort(), ['name', 'version']);
        assert.match(target.name, PACKAGE);
        assert.match(target.version, VERSION, 'Missing stable exact cohort dependency version');
    }
    if (batch) {
        assert.ok(targets.length >= 2 && targets.length <= 3, 'Invalid batch size');
        assert.equal(new Set(names).size, names.length, 'Duplicate batch dependency');
        for (const [index, name] of names.entries())
            for (const other of names.slice(index + 1))
                assert.ok(!linkedFamily([name, other]), 'Keep linked dependencies together');
    } else if (dependency.related) {
        assert.ok(targets.length >= 2 && linkedFamily(names), 'Unrelated direct dependencies');
        assert.deepEqual(
            names,
            [...new Set(names)].sort(),
            'Linked dependencies must be canonical',
        );
    }
    return targets;
}

/** Parse an operator-selected group; never combine unreviewed branches in one repository. */
function parseCohort(value) {
    const items = String(value || '')
        .split(',')
        .map((item) => item.trim());
    assert.ok(items.length > 0 && items.length <= MAX_COHORT_SIZE, 'Invalid cohort size');
    const requests = items.map((item) => {
        const match = /^([a-z0-9][a-z0-9-]*)#([1-9][0-9]*)$/.exec(item);
        assert.ok(match, 'Use comma-separated repo#PR identities');
        const number = Number(match[2]);
        assert.ok(Number.isSafeInteger(number), 'Invalid cohort PR number');
        assert.ok(
            !['cli', 'vsc'].includes(match[1]),
            'Direct CLI and VSC updates need their separate verification paths',
        );
        return {repo: match[1], number};
    });
    assert.equal(
        new Set(requests.map((item) => item.repo)).size,
        requests.length,
        'A cohort repeats a repository',
    );
    return requests.sort((a, b) => a.repo.localeCompare(b.repo));
}

/** Bind the manual mode to the identity; legacy wave identifiers remain unchanged. */
function cohortIdentity(plan) {
    if (plan.schema !== 2) return {};

    const elevated = plan.selected.some(({risk}) => risk !== 'low');
    return {
        schema: 2,
        cohort: plan.cohort,
        ...(elevated
            ? {riskProfiles: plan.selected.map(({risk, profile}) => ({risk, profile}))}
            : {}),
    };
}

function declares(manifest, name) {
    return DEPENDENCY_SECTIONS.some((section) => Object.hasOwn(manifest[section] || {}, name));
}

// The check button signs off on the displayed heads and bases, never on a moving PR.
function integrationRequests(value) {
    const pins = new Map();
    const refs = String(value || '')
        .split(',')
        .map((entry) => {
            const match = /^([a-z0-9-]+)#([1-9][0-9]*)@([a-f0-9]{40}):([a-f0-9]{40})$/.exec(
                entry.trim(),
            );
            assert.ok(match, 'Expected repo#PR@headSHA:baseSHA');
            assert.notEqual(match[1], 'infra');
            pins.set(match[1], {head: match[3], base: match[4]});
            return match[1] + '#' + match[2];
        });
    return {requests: parseCohort(refs.join(',')), pins};
}

function validateCohort(plan) {
    const {cohort, selected, graph} = plan;
    assert.ok(cohort && typeof cohort === 'object' && !Array.isArray(cohort));
    assert.deepEqual(
        Object.keys(cohort).sort(),
        [
            ...(cohort.integration === true ? ['integration'] : []),
            ...(cohort.batch === true ? ['batch'] : []),
            ...(cohort.dependency ? ['dependency'] : []),
            ...(cohort.baseline ? ['baseline'] : []),
            ...(cohort.companions ? ['companions'] : []),
            'requests',
        ].sort(),
    );
    if (cohort.integration) {
        assert.deepEqual(Object.keys(cohort).sort(), ['integration', 'requests']);
        assert.ok(!selected.some((node) => node.repo === 'infra'));
    }
    const requests = parseCohort(
        cohort.requests.map(({repo, number}) => `${repo}#${number}`).join(','),
    );
    assert.deepEqual(cohort.requests, requests, 'Cohort requests must be complete and canonical');
    assert.deepEqual(
        selected.map(({repo, number}) => ({repo, number})),
        requests,
        'A manual cohort cannot be split or partially selected',
    );
    for (const node of selected) {
        assertRiskProfile(node.risk, node.profile);
        if (node.alignmentInputs !== undefined) {
            const inputs = node.alignmentInputs;
            assert.ok(
                cohort.companions?.length === selected.length &&
                    selected.some((item) => !item.alignmentInputs) &&
                    Array.isArray(inputs) &&
                    inputs.length > 0 &&
                    new Set(inputs.map(({name}) => name)).size === inputs.length,
                'Invalid baseline alignment inputs',
            );
            for (const input of inputs) {
                assert.deepEqual(Object.keys(input).sort(), ['name', 'version']);
                assert.match(input.name, PACKAGE);
                assert.match(input.version, VERSION);
                assert.ok(Object.hasOwn(node.manifest.dependencies || {}, input.name));
            }
        }
    }
    if (cohort.batch) assert.ok(cohort.dependency, 'A batch requires exact targets');
    if (cohort.dependency) {
        const targets = validateDependencyTargets(cohort.dependency, cohort.batch);
        const consumes = (node) => targets.some(({name}) => declares(node.manifest, name));
        const baseline = cohort.baseline || [];
        assert.ok(Array.isArray(baseline) && baseline.length <= MAX_COHORT_SIZE);
        assert.deepEqual(
            baseline,
            [...baseline].sort((a, b) => a.repo.localeCompare(b.repo)),
        );
        assert.equal(
            new Set([...requests, ...baseline].map((node) => node.repo)).size,
            requests.length + baseline.length,
        );
        for (const item of baseline) {
            assert.deepEqual(Object.keys(item).sort(), ['repo', 'sha']);
            assert.match(item.sha, /^[a-f0-9]{40}$/);
            assert.equal(graph.find((node) => node.repo === item.repo)?.sha, item.sha);
        }
        const companions = cohort.companions || [];
        assert.ok(Array.isArray(companions) && companions.length <= MAX_COMPANIONS);
        assert.deepEqual(companions, [...new Set(companions)].sort());
        for (const repo of companions) {
            assert.ok(
                requests.some((item) => item.repo === repo) &&
                    !consumes(graph.find((item) => item.repo === repo)),
                'A companion must be a selected non-consumer of the shared dependency',
            );
        }
        const consumers = graph.filter(
            (node) => !['cli', 'vsc'].includes(node.repo) && consumes(node),
        );
        assert.deepEqual(
            consumers.map((node) => node.repo).sort(),
            [...requests, ...baseline]
                .map((node) => node.repo)
                .filter((repo) => !companions.includes(repo))
                .sort(),
            'Include every registered consumer of the cohort dependency (CLI and VSC excluded)',
        );
    } else {
        assert.equal(cohort.companions, undefined, 'Companions require an exact shared dependency');
        assert.equal(
            cohort.baseline,
            undefined,
            'Baseline consumers require an exact shared dependency',
        );
    }
}

function primaryDependency(plan) {
    const dependency = plan.cohort?.dependency;
    return plan.cohort?.batch ? dependencyTargets(dependency)[0] : dependency;
}

function sourceDependency(plan, repo) {
    if (!plan.cohort.batch) return plan.cohort.dependency;
    const targets = sharedDependenciesFor(plan, repo);
    assert.equal(targets.length, 1, 'Expected one batch target per source');
    return targets[0];
}

function sharedDependenciesFor(plan, repo) {
    const node = plan.selected.find((item) => item.repo === repo);
    if (!plan.cohort?.dependency || plan.cohort.companions?.includes(repo) || !node) return [];
    const dependency = plan.cohort.dependency;
    const targets = dependencyTargets(dependency);
    return dependency.related ? targets.filter(({name}) => declares(node.manifest, name)) : targets;
}

module.exports = {
    integrationRequests,
    primaryDependency,
    sourceDependency,
    sharedDependenciesFor,
    dependencyTargets,
    validateDependencyTargets,
    linkedFamily,
    MAX_COMPANIONS,
    MAX_COHORT_SIZE,
    PACKAGE,
    parseCohort,
    cohortIdentity,
    validateCohort,
    declares,
};
