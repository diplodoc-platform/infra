'use strict';

const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const yaml = require('js-yaml');
const {OWNER, fileAt, read, write} = require('./common');
const {
    preparedBranch,
    preparation,
    validatePreparedLock,
    assertUnregisteredPin,
} = require('./prepare-policy');
const {APP_RECONCILE_AUTHOR, APP_RECONCILE_AUTHOR_ID} = require('./reconcile-lock');
const {assess} = require('./plan');

function npm(directory, args, run = execFileSync) {
    run(
        'npm',
        [
            'install',
            '--package-lock-only',
            '--ignore-scripts',
            '--no-workspaces',
            '--no-audit',
            '--no-fund',
            '--cache=./npm-cache',
            '--registry=https://registry.npmjs.org',
            '--userconfig=./empty-user.npmrc',
            '--globalconfig=./empty-global.npmrc',
            ...args,
        ],
        {
            cwd: directory,
            env: {PATH: process.env.PATH},
            timeout: 90_000,
            stdio: ['ignore', 'ignore', 'pipe'],
        },
    );
}

function validateProposal(
    location,
    group,
    manifest,
    oldLock,
    newLock,
    registry,
    maxRisk,
    proposal,
) {
    const {repo, baseSha} = location;
    const recovery = group.replacements?.find((item) => item.repo === repo && item.baseSha);
    const updated = preparation(
        manifest,
        oldLock,
        group.dependency,
        Boolean(group.pinSeed),
        recovery?.originalRange,
    ).manifest;
    const manifestChanged = updated !== manifest;
    if (manifestChanged) assertUnregisteredPin(repo, group.dependency.name, registry);
    assert.deepEqual(
        proposal,
        manifestChanged ? updated : undefined,
        'Unexpected prepared manifest',
    );
    validatePreparedLock(manifest, oldLock, newLock, group.dependency, updated);
    if (recovery)
        assert.equal(
            newLock.packages[`node_modules/${group.dependency.name}`].integrity,
            recovery.integrity,
            'Rebuilt archive differs from the original Dependabot target',
        );
    // Use the same review rules that Morning applies to the actual source PR.
    return assess(
        {
            user: {login: APP_RECONCILE_AUTHOR, id: APP_RECONCILE_AUTHOR_ID},
            state: 'open',
            draft: false,
            base: {ref: 'master', repo: {name: repo, full_name: `${OWNER}/${repo}`}},
            head: {
                ref: preparedBranch(group.dependency),
                repo: {full_name: `${OWNER}/${repo}`},
                sha: baseSha,
            },
        },
        [
            {filename: 'package-lock.json', status: 'modified'},
            ...(manifestChanged ? [{filename: 'package.json', status: 'modified'}] : []),
        ],
        manifest,
        updated,
        oldLock,
        newLock,
        registry,
        {maxRisk},
    );
}

function readPolicy() {
    return yaml.load(fs.readFileSync('dependency-policy.yml', 'utf8')).entries;
}

async function canonicalInputs(item, request) {
    return Promise.all([
        fileAt(item.repo, item.baseSha, 'package.json', request),
        fileAt(item.repo, item.baseSha, 'package-lock.json', request),
    ]);
}

function generateLock(manifestText, lockText, dependency, run = execFileSync) {
    const manifest = JSON.parse(manifestText);
    const original = JSON.parse(lockText);
    const {section} = preparation(manifest, original, dependency);
    const flags = {
        dependencies: '--save-prod',
        devDependencies: '--save-dev',
        optionalDependencies: '--save-optional',
    };
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'candidate-group-lock-'));
    const manifestPath = path.join(directory, 'package.json');

    try {
        if (section === null) {
            // Resolve the exact leaf from npm, never copy metadata from the conflicted PR.
            fs.writeFileSync(manifestPath, '{"private":true}');
            npm(directory, ['--save-exact', `${dependency.name}@${dependency.version}`], run);
            const key = `node_modules/${dependency.name}`;
            const leaf = read(path.join(directory, 'package-lock.json')).packages[key];
            if (original.packages[key].dev) leaf.dev = true;
            original.packages[key] = leaf;
            return original;
        }
        fs.writeFileSync(manifestPath, manifestText);
        fs.writeFileSync(path.join(directory, 'package-lock.json'), lockText);
        npm(
            directory,
            [flags[section], '--save-exact', `${dependency.name}@${dependency.version}`],
            run,
        );
        fs.writeFileSync(manifestPath, manifestText);
        npm(directory, [], run);
        assert.equal(fs.readFileSync(manifestPath, 'utf8'), manifestText);
        return read(path.join(directory, 'package-lock.json'));
    } finally {
        fs.rmSync(directory, {recursive: true, force: true});
    }
}

async function prepareLocks(plan, maxRisk, request, generate = generateLock) {
    const {group} = plan;
    assert.ok(group?.missing?.length);
    const inputs = await Promise.all(group.missing.map((item) => canonicalInputs(item, request)));
    const registry = readPolicy();
    return group.missing.map((item, index) => {
        const [manifest, lock] = inputs[index];
        const before = JSON.parse(manifest);
        const previousLock = JSON.parse(lock);
        const desired = preparation(
            before,
            previousLock,
            group.dependency,
            Boolean(group.pinSeed),
            group.replacements?.find((previous) => previous.repo === item.repo && previous.baseSha)
                ?.originalRange,
        ).manifest;
        const proposal = desired === before ? undefined : desired;
        if (proposal) assertUnregisteredPin(item.repo, group.dependency.name, registry);
        const updated = generate(
            proposal ? JSON.stringify(proposal, null, 2) + '\n' : manifest,
            lock,
            group.dependency,
        );
        const assessment = validateProposal(
            item,
            group,
            before,
            previousLock,
            updated,
            registry,
            maxRisk,
            proposal,
        );
        return {
            ...item,
            ...(proposal ? {manifest: proposal} : {}),
            lock: updated,
            risk: assessment.maxRisk,
        };
    });
}

if (require.main === module) {
    const plan = read('dependency-refresh-plan.json');
    prepareLocks(plan, process.env.DEPENDENCY_TRAIN_MAX_RISK || 'low')
        .then((locks) => {
            write('dependency-refresh-locks.json', locks);
            const lines = locks.map(({repo, risk}) => `- ${repo}: lockfile validated (${risk})`);
            fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');
        })
        .catch((error) => {
            console.error(error.message);
            process.exitCode = 1;
        });
}

module.exports = {generateLock, prepareLocks, readPolicy, canonicalInputs, validateProposal};
