'use strict';

const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const {createRequire} = require('node:module');
const path = require('node:path');
const yaml = require('js-yaml');
const {satisfiesStable} = require('../candidate-train/peer-range');

const INFRA = '@diplodoc/infra';
const SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
const TOOLCHAINS = {
    eslint: [
        'eslint',
        '@gravity-ui/eslint-config',
        '@typescript-eslint/parser',
        '@typescript-eslint/eslint-plugin',
    ],
    stylelint: ['stylelint', '@gravity-ui/stylelint-config'],
};

const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const version = (lock, name) => lock.packages[`node_modules/${name}`]?.version;

function changedToolchains(before, after) {
    return Object.fromEntries(
        Object.entries(TOOLCHAINS)
            .filter(([, names]) =>
                names.some(
                    (name) =>
                        version(before, name) !== version(after, name) ||
                        SECTIONS.some(
                            (section) =>
                                before.packages[''][section]?.[name] !==
                                after.packages[''][section]?.[name],
                        ),
                ),
            )
            .map(([family, names]) => [
                family,
                Object.fromEntries(
                    names.map((name) => {
                        const expected = version(after, name);
                        assert.match(
                            expected || '',
                            /^\d+\.\d+\.\d+$/,
                            `Missing exact ${name} version`,
                        );
                        return [name, expected];
                    }),
                ),
            ]),
    );
}

function verificationManifest(manifest, tools, archive) {
    const next = structuredClone(manifest);
    const infraSections = SECTIONS.filter((section) => Object.hasOwn(next[section] || {}, INFRA));
    assert.equal(infraSections.length, 1, 'Expected one installed infra declaration');
    next[infraSections[0]][INFRA] = `file:${archive}`;
    next.devDependencies ||= {};

    for (const [name, expected] of Object.entries(tools)) {
        const sections = SECTIONS.filter((section) => Object.hasOwn(next[section] || {}, name));
        for (const section of sections) {
            assert.ok(
                satisfiesStable(expected, next[section][name]),
                `${manifest.name}: ${name} ${next[section][name]} excludes candidate ${expected}`,
            );
            if (section !== 'peerDependencies') next[section][name] = expected;
        }

        if (!sections.some((section) => section !== 'peerDependencies'))
            next.devDependencies[name] = expected;
    }
    return next;
}

function git(cwd, args) {
    return execFileSync('git', args, {cwd, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024});
}

function verify(cwd, archive, toolchains) {
    const packagePath = path.join(cwd, 'package.json');
    const manifest = read(packagePath);
    if (!SECTIONS.some((section) => Object.hasOwn(manifest[section] || {}, INFRA))) return;

    const tracked = git(cwd, ['ls-files', '-z']).split('\0');
    const configs = tracked.filter((file) => /(?:^|\/)\.(?:eslint|stylelint)rc(?:\.|$)/.test(file));
    const selected = Object.entries(toolchains).filter(([family]) =>
        configs.some((file) =>
            fs.readFileSync(path.join(cwd, file), 'utf8').includes(`${INFRA}/${family}-config`),
        ),
    );
    const tools = Object.assign({}, ...selected.map(([, versions]) => versions));
    if (!Object.keys(tools).length) return;

    const prepared = verificationManifest(manifest, tools, archive);
    fs.writeFileSync(packagePath, JSON.stringify(prepared, null, 2) + '\n');

    const npm = (args) => execFileSync('npm', args, {cwd, stdio: 'inherit'});
    npm(['install', '--no-workspaces', '--no-audit', '--no-fund']);
    const consumer = createRequire(packagePath);
    const infraEntry = consumer.resolve(`${INFRA}/eslint-config`);
    const fromInfra = createRequire(infraEntry);
    const installed = read(path.join(cwd, 'package-lock.json')).packages[`node_modules/${INFRA}`];
    assert.equal(
        installed?.integrity,
        `sha512-${createHash('sha512').update(fs.readFileSync(archive)).digest('base64')}`,
        'Consumer did not install the candidate archive',
    );
    for (const [name, expected] of Object.entries(tools)) {
        for (const resolveWith of [consumer, fromInfra]) {
            assert.equal(read(resolveWith.resolve(`${name}/package.json`)).version, expected, name);
        }
        console.log(`${name}@${expected}`);
    }

    npm(['run', 'lint']);
    npm(['run', 'typecheck', '--if-present']);
    npm(['run', 'build', '--if-present']);
}

function main() {
    const [mode, cwd, archive] = process.argv.slice(2);
    if (mode === 'plan') {
        const base = process.env.BASE_SHA;
        assert.match(base || '', /^[a-f0-9]{40}$/);
        const mergeBase = git(process.cwd(), ['merge-base', base, 'HEAD']).trim();
        assert.match(mergeBase, /^[a-f0-9]{40}$/);
        const before = JSON.parse(git(process.cwd(), ['show', `${mergeBase}:package-lock.json`]));
        const expected = changedToolchains(before, read('package-lock.json'));
        const {repos} = yaml.load(fs.readFileSync('distribution.yml', 'utf8'));
        const repositories = Object.keys(repos).sort();
        assert.ok(repositories.every((repo) => /^[a-z0-9-]+$/.test(repo)));
        fs.appendFileSync(
            process.env.GITHUB_OUTPUT,
            `toolchains=${JSON.stringify(expected)}\nrepositories=${JSON.stringify(repositories)}\n`,
        );
        return;
    }
    assert.equal(mode, 'verify');
    verify(path.resolve(cwd), path.resolve(archive), JSON.parse(process.env.INFRA_TOOLCHAINS));
}

if (require.main === module) main();
module.exports = {changedToolchains, verificationManifest};
