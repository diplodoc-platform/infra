'use strict';

const assert = require('node:assert/strict');
const {OWNER, pages} = require('./common');
const {dependencyTargets, validateDependencyTargets, linkedFamily} = require('./cohort');

const HOLD_LABEL = 'dependency-train:hold';
const HOLD_MARKER = '<!-- dependency-train:hold:v1 ';
const HOLD_AUTHOR = 'diplodoc-app[bot]';

async function readSourceHold(repo, pr, request) {
    if (pr.state !== 'open' || !pr.labels?.some(({name}) => name === HOLD_LABEL)) return null;

    const {number} = pr;
    assert.ok(Number.isSafeInteger(number) && number > 0);
    const comments = await pages(`/repos/${OWNER}/${repo}/issues/${number}/comments`, request);
    const record = comments
        .filter(
            ({id, body, user}) =>
                Number.isSafeInteger(id) &&
                id > 0 &&
                user?.login === HOLD_AUTHOR &&
                user.type === 'Bot' &&
                typeof body === 'string' &&
                body.startsWith(HOLD_MARKER),
        )
        .sort((a, b) => b.id - a.id)[0];
    if (!record) return null;
    const marker = record.body.split('\n')[0];
    assert.ok(marker.endsWith(' -->') && marker.length <= 2048);
    const dependency = JSON.parse(marker.slice(HOLD_MARKER.length, -4));
    // Viewer writes a single exact marker on each source, including for a batch.
    const independent =
        dependency.related && !linkedFamily(dependencyTargets(dependency).map(({name}) => name));
    validateDependencyTargets(dependency, independent);
    return {repo, number, dependency, ...(independent ? {independent: true} : {})};
}

function matchingHoldTargets(targets, holds) {
    const versions = new Set(targets.map(({name, version}) => `${name}@${version}`));

    return holds.find(({dependency, independent}) => {
        const targets = dependencyTargets(dependency);
        const matches = ({name, version}) => versions.has(name + '@' + version);
        return independent ? targets.some(matches) : targets.every(matches);
    });
}

function matchingHold(dependency, holds) {
    return dependency && holds.length
        ? matchingHoldTargets(dependencyTargets(dependency), holds)
        : undefined;
}

function holdMessage({repo, number, dependency}) {
    const versions = dependencyTargets(dependency)
        .map(({name, version}) => `${name}@${version}`)
        .join(', ');
    return `${versions} paused by ${HOLD_LABEL} on [${repo}#${number}](https://github.com/${OWNER}/${repo}/pull/${number})`;
}

function assertNotHeld(dependency, holds) {
    const hold = matchingHold(dependency, holds);
    assert.ok(!hold, hold && holdMessage(hold));
}

async function assertSourcesNotHeld(plan, sources, request) {
    if (!plan?.cohort?.dependency) return;
    for (const {repo, number} of sources) {
        const pr = await request(`/repos/${OWNER}/${repo}/pulls/${number}`);
        const hold = await readSourceHold(repo, pr, request);
        if (hold) assertNotHeld(plan.cohort.dependency, [hold]);
    }
}

module.exports = {
    HOLD_LABEL,
    assertNotHeld,
    assertSourcesNotHeld,
    holdMessage,
    matchingHold,
    matchingHoldTargets,
    readSourceHold,
};
