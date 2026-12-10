'use strict';

const assert = require('node:assert/strict');
const {declares, dependencyTargets, linkedFamily, validateDependencyTargets} = require('./cohort');
const {groupRisk, riskWeight} = require('./risk');

/** A group updates one direct input; unrelated lock changes still pass the full policy check. */
function changedInput(before, after, oldLock, newLock, linked = false) {
    const names = new Set();
    for (const section of [
        'dependencies',
        'devDependencies',
        'optionalDependencies',
        'peerDependencies',
    ]) {
        for (const name of Object.keys(after[section] || {})) {
            if (
                before[section]?.[name] !== after[section][name] ||
                oldLock.packages[`node_modules/${name}`]?.version !==
                    newLock.packages[`node_modules/${name}`]?.version
            )
                names.add(name);
        }
    }
    assert.ok(
        names.size,
        'Automatic groups cannot select a transitive-only update (no changed direct dependency)',
    );
    assert.ok(
        names.size === 1 || (linked && linkedFamily([...names])),
        'Automatic groups require exactly one changed direct dependency or a supported linked family',
    );
    const [primary, ...related] = [...names].sort().map((name) => ({
        name,
        version: newLock.packages[`node_modules/${name}`]?.version,
    }));
    const input = {...primary, ...(related.length ? {related} : {})};
    validateDependencyTargets(input);
    return input;
}

/** Never certify a partial shared-dependency update, including when the allowlist is narrower. */
function automaticGroups(
    graph,
    inventory,
    inputs,
    repositories,
    baselines = new Map(),
    sourceVersions = new Map(),
) {
    const buckets = new Map();
    const excluded = [];
    const incomplete = [];
    const replacements = new Set(
        inventory
            .filter(({reconciles}) => reconciles)
            .map(({repo, reconciles}) => `${repo}#${reconciles}`),
    );
    for (const item of inventory) {
        if (replacements.has(`${item.repo}#${item.number}`)) continue;
        const input = inputs.get(`${item.repo}#${item.number}`);
        if (!input) continue;
        const key = JSON.stringify(input);
        if (!buckets.has(key)) buckets.set(key, {dependency: input, candidates: []});
        buckets.get(key).candidates.push(item);
    }
    const groups = [];
    const linkedTargets = new Set(
        [...buckets.values()]
            .filter(({dependency}) => dependency.related)
            .flatMap(({dependency}) => dependencyTargets(dependency))
            .map(({name, version}) => `${name}@${version}`),
    );
    for (const {dependency, candidates: seeds} of buckets.values()) {
        const targets = dependencyTargets(dependency);
        if (!dependency.related && linkedTargets.has(`${dependency.name}@${dependency.version}`))
            continue;

        const consumers = graph.filter(
            (node) =>
                !['cli', 'vsc'].includes(node.repo) &&
                targets.some(({name}) => declares(node.manifest, name)),
        );
        const candidates = dependency.related
            ? inventory.filter((item) => {
                  const key = `${item.repo}#${item.number}`;
                  const input = inputs.get(key);
                  if (!input || item.prepared || item.reconciles || replacements.has(key))
                      return false;

                  const source = consumers.find((node) => node.repo === item.repo);
                  const provides = sourceVersions.get(key);
                  return (
                      source &&
                      provides &&
                      dependencyTargets(input).every(({name, version}) =>
                          targets.some(
                              (target) => target.name === name && target.version === version,
                          ),
                      ) &&
                      targets
                          .filter(({name}) => declares(source.manifest, name))
                          .every(({name, version}) => provides[name] === version)
                  );
              })
            : seeds;
        const baseline = [];
        const missing = consumers.filter((node) => {
            const matches = candidates.filter((item) => item.repo === node.repo);
            if (matches.length === 1 && repositories.includes(node.repo)) return false;
            if (
                matches.length === 0 &&
                targets
                    .filter(({name}) => declares(node.manifest, name))
                    .every(({name, version}) => {
                        const current = baselines.get(`${node.repo}:${name}`);
                        return current?.version === version && current.sha === node.sha;
                    })
            ) {
                baseline.push({repo: node.repo, sha: node.sha});
                return false;
            }
            return true;
        });
        const remainders = missing.map(({repo}) => repo).sort();
        if (remainders.length) {
            excluded.push({
                dependency,
                reason: `Missing or ambiguous eligible PRs: ${remainders.join(', ')}`,
            });
            if (
                dependency.related ||
                !candidates.some((item) => !item.prepared) ||
                remainders.some(
                    (repo) =>
                        !repositories.includes(repo) ||
                        candidates.some((item) => item.repo === repo),
                )
            )
                continue;
        }

        if (
            !candidates.length ||
            (dependency.related && !seeds.some((item) => candidates.includes(item)))
        )
            continue;
        const group = {
            dependency,
            risk: groupRisk(candidates),
            requests: candidates
                .map(({repo, number}) => ({repo, number}))
                .sort((a, b) => a.repo.localeCompare(b.repo)),
            ...(baseline.length
                ? {baseline: baseline.sort((a, b) => a.repo.localeCompare(b.repo))}
                : {}),
            createdAt: candidates.map((item) => item.createdAt).sort()[0],
        };
        if (remainders.length) incomplete.push({...group, missing: remainders});
        else groups.push(group);
    }
    const order = (a, b) =>
        riskWeight(a.risk) - riskWeight(b.risk) ||
        a.createdAt.localeCompare(b.createdAt) ||
        a.dependency.name.localeCompare(b.dependency.name) ||
        a.dependency.version.localeCompare(b.dependency.version);
    return {groups: groups.sort(order), excluded, incomplete: incomplete.sort(order)};
}

module.exports = {changedInput, automaticGroups};
