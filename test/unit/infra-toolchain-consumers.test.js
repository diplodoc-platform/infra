const assert = require('node:assert/strict');
const {
    changedToolchains,
    verificationManifest,
} = require('../../scripts/workflows/infra-toolchain-consumers');

const root = {
    '': {dependencies: {stylelint: '15', '@gravity-ui/stylelint-config': '^4.0.0'}},
    'node_modules/stylelint': {version: '15.11.0'},
    'node_modules/@gravity-ui/stylelint-config': {version: '4.0.1'},
};
const tests = [
    {
        name: 'a lock-only provider update checks the complete toolchain',
        fn() {
            const next = structuredClone(root);
            next['node_modules/@gravity-ui/stylelint-config'].version = '4.1.0';
            assert.deepEqual(changedToolchains({packages: root}, {packages: next}), {
                stylelint: {stylelint: '15.11.0', '@gravity-ui/stylelint-config': '4.1.0'},
            });
        },
    },
    {
        name: 'the candidate is local and an incompatible consumer pin blocks verification',
        fn() {
            const manifest = {
                name: 'consumer',
                devDependencies: {'@diplodoc/infra': '2.5.0', stylelint: '15'},
            };
            assert.throws(
                () => verificationManifest(manifest, {stylelint: '16.18.0'}, '/tmp/infra.tgz'),
                /excludes candidate/,
            );
            const updated = verificationManifest(
                manifest,
                {stylelint: '15.11.0'},
                '/tmp/infra.tgz',
            );
            assert.deepEqual(updated.devDependencies, {
                '@diplodoc/infra': 'file:/tmp/infra.tgz',
                stylelint: '15.11.0',
            });
            assert.equal(manifest.devDependencies.stylelint, '15');
        },
    },
];
module.exports = {tests};
