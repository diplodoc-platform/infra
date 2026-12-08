const assert = require('node:assert/strict');
const {
    assertDependencyDelta,
    assertSourceBaselines,
} = require('../../scripts/candidate-train/dependency-delta');
const {alignConsumerLocks} = require('../../scripts/candidate-train/baseline-alignment');

const tests = [];
const test = (name, fn) => tests.push({name, fn});
const LEAF = '@diplodoc/leaf';
const CONSUMER = '@diplodoc/consumer';
const HTML = '@diplodoc/html-extension';
const metadata = (name, version, dependencies = {}) => ({
    version,
    dependencies,
    resolved: `https://registry.npmjs.org/${name}/-/${version}.tgz`,
    integrity: `sha512-${name}-${version}`,
});
const node = (repo, dependencies = {}) => ({
    repo,
    sha: 'a'.repeat(40),
    manifest: {name: `@diplodoc/${repo}`, version: '1.0.0', dependencies},
});
const source = (root, packages) => ({
    lockfileVersion: 3,
    packages: {'': {version: '1.0.0', dependencies: root}, ...packages},
});
const archived = (repo, dependencies) => ({
    ...metadata(`@diplodoc/${repo}`, '1.0.0', dependencies),
    resolved: `file:dependency-train/payload/${repo}.tgz`,
    integrity: `sha512-archive-${repo}`,
});

function fixture() {
    const graph = [
        node('leaf', {changed: '^1.0.0'}),
        node('consumer', {[LEAF]: '^1.0.0', parser: '^1.0.0'}),
        node('cli', {[CONSUMER]: '^1.0.0', stable: '^1.0.0'}),
    ];
    const baseline = source(graph[2].manifest.dependencies, {
        [`node_modules/${CONSUMER}`]: metadata(CONSUMER, '1.0.0', graph[1].manifest.dependencies),
        [`node_modules/${LEAF}`]: metadata(LEAF, '1.0.0', {changed: '^1.0.0'}),
        'node_modules/parser': metadata('parser', '1.0.0', {'js-yaml': '^4.0.0'}),
        'node_modules/js-yaml': metadata('js-yaml', '4.3.2'),
        'node_modules/changed': metadata('changed', '1.0.0'),
        'node_modules/stable': metadata('stable', '1.0.0'),
        'node_modules/tool': metadata('tool', '1.0.0'),
    });
    baseline.packages[''].devDependencies = {tool: '^1.0.0'};
    const candidate = structuredClone(baseline);
    candidate.packages[''].dependencies[CONSUMER] = 'file:dependency-train/payload/consumer.tgz';
    candidate.packages[`node_modules/${CONSUMER}`] = archived(
        'consumer',
        graph[1].manifest.dependencies,
    );
    candidate.packages[`node_modules/${LEAF}`] = archived('leaf', {changed: '^1.0.0'});
    candidate.packages['node_modules/changed'] = metadata('changed', '1.1.0');
    const locks = new Map([
        [
            'leaf',
            source(
                {changed: '^1.0.0'},
                {
                    'node_modules/changed': metadata('changed', '1.1.0'),
                },
            ),
        ],
        [
            'consumer',
            source(graph[1].manifest.dependencies, {
                [`node_modules/${LEAF}`]: metadata(LEAF, '1.0.0', {changed: '^1.0.0'}),
                'node_modules/changed': metadata('changed', '1.0.0'),
                'node_modules/parser': metadata('parser', '1.0.0', {'js-yaml': '^4.0.0'}),
                'node_modules/js-yaml': metadata('js-yaml', '4.3.2'),
            }),
        ],
    ]);

    return {plan: {graph, selected: [graph[0]]}, baseline, candidate, locks};
}

const check = ({plan, baseline, candidate, locks}) =>
    assertDependencyDelta(plan, baseline, candidate, locks);

function optInFixture(repo = 'html-extension') {
    const data = fixture();
    const extension = node(repo, {'opt-parser': '^2.0.0'});
    const name = extension.manifest.name;
    data.plan.graph.splice(2, 0, extension);
    data.plan.selected.push(extension);
    data.candidate.packages[''].dependencies[name] = `file:dependency-train/payload/${repo}.tgz`;
    data.candidate.packages[`node_modules/${name}`] = archived(
        extension.repo,
        extension.manifest.dependencies,
    );
    data.candidate.packages['node_modules/opt-parser'] = metadata('opt-parser', '2.1.0');
    data.locks.set(
        extension.repo,
        source(extension.manifest.dependencies, {
            'node_modules/opt-parser': metadata('opt-parser', '2.1.0'),
        }),
    );

    if (repo === 'folding-headings-extension') {
        const utils = '@diplodoc/utils';
        extension.manifest.devDependencies = {[utils]: '^1.0.0'};
        const lock = data.locks.get(repo);
        lock.packages[''].devDependencies = {[utils]: '^1.0.0'};
        lock.packages[`node_modules/${utils}`] = metadata(utils, '1.0.0');

        for (const candidate of [data.baseline, data.candidate]) {
            candidate.packages[''].dependencies[utils] = '^1.0.0';
            candidate.packages[`node_modules/${utils}`] = metadata(utils, '1.0.0');
        }
    }

    return data;
}

test('dependency delta permits only the selected source-lock update and archive substitutions', () => {
    assert.equal(check(fixture()), true);
});

test('selected opt-in archives may add an exact CLI dependency without changing its baseline', () => {
    for (const repo of [
        'algolia-extension',
        'folding-headings-extension',
        'html-extension',
        'quote-link-extension',
    ]) {
        const data = optInFixture(repo);
        const baseline = structuredClone(data.baseline);
        const manifests = data.plan.graph.map((item) => structuredClone(item.manifest));

        assert.equal(check(data), true);
        assert.deepEqual(data.baseline, baseline);
        assert.deepEqual(
            data.plan.graph.map((item) => item.manifest),
            manifests,
        );
    }
});

test('an opt-in archive cannot authorize an unknown new CLI dependency', () => {
    const data = optInFixture();
    data.candidate.packages[''].dependencies['@diplodoc/unknown-extension'] =
        'file:dependency-train/payload/unknown-extension.tgz';
    data.candidate.packages['node_modules/@diplodoc/unknown-extension'] =
        archived('unknown-extension');

    assert.throws(() => check(data), /unknown-extension.*dependency edge was added or removed/);
});

test('a new opt-in archive is allowed only in the CLI dependencies section', () => {
    for (const section of ['devDependencies', 'optionalDependencies', 'peerDependencies']) {
        const data = optInFixture();
        delete data.candidate.packages[''].dependencies[HTML];
        data.candidate.packages[''][section] ||= {};
        data.candidate.packages[''][section][HTML] =
            'file:dependency-train/payload/html-extension.tgz';

        assert.throws(() => check(data), /html-extension.*dependency edge was added or removed/);
    }
});

test('a new opt-in archive cannot add a second CLI dependency section', () => {
    const data = optInFixture();
    data.candidate.packages[''].devDependencies[HTML] =
        'file:dependency-train/payload/html-extension.tgz';

    assert.throws(() => check(data), /html-extension.*dependency edge was added or removed/);
});

test('an unselected opt-in archive cannot be added to the CLI root', () => {
    const data = optInFixture();
    data.plan.selected = data.plan.selected.filter((item) => item.manifest.name !== HTML);

    assert.throws(() => check(data), /html-extension.*dependency edge was added or removed/);
});

test('an opt-in archive must match the trusted profile repository identity', () => {
    const data = optInFixture();
    const extension = data.plan.graph.find((item) => item.manifest.name === HTML);
    extension.repo = 'unexpected-extension';
    const cli = data.plan.graph.find((item) => item.repo === 'cli');
    cli.manifest.dependencies = {...cli.manifest.dependencies, [HTML]: '^1.0.0'};
    data.locks.set(extension.repo, data.locks.get('html-extension'));
    data.candidate.packages[''].dependencies[HTML] =
        'file:dependency-train/payload/unexpected-extension.tgz';
    data.candidate.packages[`node_modules/${HTML}`].resolved =
        'file:dependency-train/payload/unexpected-extension.tgz';

    assert.throws(() => check(data), /html-extension.*dependency edge was added or removed/);
});

test('an opt-in CLI declaration must use its exact archive path', () => {
    for (const spec of ['^1.0.0', 'file:dependency-train/payload/algolia-extension.tgz']) {
        const data = optInFixture();
        data.candidate.packages[''].dependencies[HTML] = spec;

        assert.throws(() => check(data), /html-extension.*dependency edge was added or removed/);
    }
});

test('a new opt-in archive cannot fall back to the registry resolution', () => {
    const data = optInFixture();
    data.candidate.packages[`node_modules/${HTML}`] = metadata(HTML, '1.0.0', {
        'opt-parser': '^2.0.0',
    });

    assert.throws(() => check(data), /Archive resolution mismatch.*html-extension/);
});

test('a new opt-in archive preserves unrelated CLI runtime and development identities', () => {
    for (const name of ['stable', 'tool']) {
        const data = optInFixture();
        data.candidate.packages[`node_modules/${name}`].integrity = 'sha512-unrelated-drift';

        assert.throws(() => check(data), /Unplanned CLI dependency delta.*resolution changed/);
    }
});

test('a new opt-in subtree must match its exact canonical source identity', () => {
    for (const field of ['version', 'resolved', 'integrity']) {
        const data = optInFixture();
        data.candidate.packages['node_modules/opt-parser'][field] += '-changed';

        assert.throws(() => check(data), /Canonical source lock html-extension.*opt-parser/);
    }
});

test('modeled runtime imports cannot resolve to a shadowed noncanonical build dependency', () => {
    const data = optInFixture('folding-headings-extension');
    const nested = 'node_modules/@diplodoc/folding-headings-extension/node_modules/@diplodoc/utils';
    data.candidate.packages[nested] = metadata('@diplodoc/utils', '0.9.0');

    assert.throws(() => check(data), /Modeled runtime input.*resolution changed/);
});

function modeledArchiveFixture() {
    const data = optInFixture('folding-headings-extension');
    const utils = node('utils', {'modeled-child': '^1.0.0'});
    const utilsName = utils.manifest.name;
    data.plan.graph.push(utils);
    data.plan.selected.push(utils);

    for (const lock of [data.baseline, data.candidate]) {
        lock.packages[`node_modules/${utilsName}`] = metadata(
            utilsName,
            '1.0.0',
            utils.manifest.dependencies,
        );
        lock.packages['node_modules/modeled-child'] = metadata('modeled-child', '1.0.0');
    }

    data.candidate.packages[''].dependencies[utilsName] = 'file:dependency-train/payload/utils.tgz';
    data.candidate.packages[`node_modules/${utilsName}`] = archived(
        'utils',
        utils.manifest.dependencies,
    );
    data.locks.set(
        'utils',
        source(utils.manifest.dependencies, {
            'node_modules/modeled-child': metadata('modeled-child', '1.0.0'),
        }),
    );
    const foldingLock = data.locks.get('folding-headings-extension');
    foldingLock.packages[`node_modules/${utilsName}`].dependencies = utils.manifest.dependencies;
    foldingLock.packages['node_modules/modeled-child'] = metadata('modeled-child', '1.0.0');
    const nested = 'node_modules/@diplodoc/folding-headings-extension/node_modules/@diplodoc/utils';
    data.candidate.packages[nested] = archived('utils', utils.manifest.dependencies);

    return {...data, nested};
}

test('modeled runtime replacement archives validate every nested canonical subtree', () => {
    const data = modeledArchiveFixture();
    data.candidate.packages[`${data.nested}/node_modules/modeled-child`] = metadata(
        'modeled-child',
        '1.9.0',
    );

    assert.throws(
        () => check(data),
        /Canonical source lock utils.*modeled-child.*resolution changed/,
    );
});

test('modeled runtime replacement archives accept canonical nested and hoisted subtrees', () => {
    const data = modeledArchiveFixture();

    assert.equal(check(data), true);
    data.candidate.packages[`${data.nested}/node_modules/modeled-child`] = metadata(
        'modeled-child',
        '1.0.0',
    );
    assert.equal(check(data), true);
});

test('modeled runtime discovery checks archive cycle-closing identities without recursing forever', () => {
    const data = modeledArchiveFixture();
    const utils = '@diplodoc/utils';
    const closing = {[utils]: '^1.0.0'};
    const dependencies = {'modeled-child': '^1.0.0'};

    for (const lock of [data.baseline, data.candidate, ...data.locks.values()]) {
        if (lock.packages['node_modules/modeled-child']) {
            lock.packages['node_modules/modeled-child'].dependencies = closing;
        }
    }
    data.locks.get('utils').packages[`node_modules/${utils}`] = metadata(
        utils,
        '1.0.0',
        dependencies,
    );
    const nestedChild = `${data.nested}/node_modules/modeled-child`;
    data.candidate.packages[nestedChild] = metadata('modeled-child', '1.0.0', closing);
    assert.equal(check(data), true);

    data.candidate.packages[`${nestedChild}/node_modules/${utils}`] = metadata(
        utils,
        '1.0.0',
        dependencies,
    );
    assert.throws(() => check(data), /Canonical source lock utils.*archive does not match/);
});

test('dependency delta is independent of physical npm hoisting', () => {
    const data = fixture();
    const leaf = data.candidate.packages['node_modules/changed'];
    delete data.candidate.packages['node_modules/changed'];
    data.candidate.packages[`node_modules/${LEAF}/node_modules/changed`] = leaf;
    assert.equal(check(data), true);
});

test('dependency delta rejects a vulnerable translation-style source-lock downgrade', () => {
    const data = fixture();
    data.candidate.packages['node_modules/js-yaml'] = metadata('js-yaml', '4.1.1');
    data.locks.get('consumer').packages['node_modules/js-yaml'] = metadata('js-yaml', '4.1.1');
    assert.throws(() => check(data), /Unselected consumer consumer.*js-yaml/);
});

test('canonical consumer drift is rejected before a candidate install is needed', () => {
    const data = fixture();
    data.locks.get('consumer').packages['node_modules/js-yaml'] = metadata('js-yaml', '4.1.1');
    assert.throws(
        () => assertSourceBaselines(data.plan, data.baseline, data.locks),
        /Unselected consumer consumer.*js-yaml/,
    );
});

function baselineFixture() {
    const data = fixture();
    const consumer = data.plan.graph[1];
    const lock = data.locks.get('consumer');
    consumer.manifest.engines = {node: '>=24'};
    for (const [name, before, after] of [
        ['xml-formatter', '3.6.7', '3.7.1'],
        ['yaml', '2.9.0', '2.9.1'],
    ]) {
        const key = `node_modules/${name}`;
        const range = `^${before}`;
        consumer.manifest.dependencies[name] = range;
        lock.packages[''].dependencies[name] = range;
        data.baseline.packages[`node_modules/${CONSUMER}`].dependencies[name] = range;
        lock.packages[key] = {
            ...metadata(name, before),
            resolved: `https://registry.npmjs.org/${name}/-/${name}-${before}.tgz`,
            integrity: `sha512-${Buffer.alloc(64, 1).toString('base64')}`,
        };
        data.baseline.packages[key] = {
            ...metadata(name, after),
            resolved: `https://registry.npmjs.org/${name}/-/${name}-${after}.tgz`,
            integrity: `sha512-${Buffer.alloc(64, 2).toString('base64')}`,
        };
    }
    lock.packages['node_modules/xml-formatter'].engines = {node: '>=16'};
    data.baseline.packages['node_modules/xml-formatter'].engines = {node: '>=20'};
    return data;
}

test('baseline alignment plans all compatible drifts and leaves the original source unchanged', () => {
    const {plan, baseline, locks} = baselineFixture();
    const before = structuredClone(locks.get('consumer'));
    const [proposal] = alignConsumerLocks(plan, baseline, locks, {registry: [], maxRisk: 'high'});
    assert.equal(proposal.repo, 'consumer');
    assert.deepEqual(proposal.changes, [
        {name: 'xml-formatter', from: '3.6.7', to: '3.7.1'},
        {name: 'yaml', from: '2.9.0', to: '2.9.1'},
    ]);
    assert.deepEqual(proposal.lock.packages['node_modules/xml-formatter'].engines, {node: '>=20'});
    assert.deepEqual(locks.get('consumer'), before);
    assert.deepEqual(proposal.lock.packages[''], before.packages['']);
    assert.equal(
        assertSourceBaselines(plan, baseline, new Map(locks).set('consumer', proposal.lock), true),
        true,
    );
});

test('baseline alignment rejects unsupported engines, range changes, and dependency-tree drift', () => {
    const cases = [
        [
            ({plan}) => {
                plan.graph[1].manifest.engines.node = '>=18';
            },
            /consumer's supported Node range/,
        ],
        [
            ({plan, baseline, locks}) => {
                plan.graph[1].manifest.dependencies['xml-formatter'] = '3.6.7';
                baseline.packages[`node_modules/${CONSUMER}`].dependencies['xml-formatter'] =
                    '3.6.7';
                locks.get('consumer').packages[''].dependencies['xml-formatter'] = '3.6.7';
            },
            /incoming range excludes/,
        ],
        [
            ({baseline}) => {
                baseline.packages['node_modules/xml-formatter'].dependencies = {stable: '^1.0.0'};
            },
            /provider metadata or dependencies differ/,
        ],
    ];
    for (const [change, error] of cases) {
        const data = baselineFixture();
        change(data);
        assert.throws(
            () =>
                alignConsumerLocks(data.plan, data.baseline, data.locks, {
                    registry: [],
                    maxRisk: 'high',
                }),
            error,
        );
    }
});

test('dependency delta rejects unrelated changes in CLI development dependencies', () => {
    const data = fixture();
    data.candidate.packages['node_modules/tool'] = metadata('tool', '0.9.0');
    assert.throws(() => check(data), /Unplanned CLI dependency delta.*tool/);
});

test('dependency delta rejects changed integrity even when the version is identical', () => {
    const data = fixture();
    data.candidate.packages['node_modules/stable'].integrity = 'sha512-different-content';
    assert.throws(() => check(data), /Unplanned CLI dependency delta.*stable/);
});

test('selected packages must still match their exact canonical runtime source lock', () => {
    const data = fixture();
    data.candidate.packages['node_modules/changed'] = metadata('changed', '1.2.0');
    assert.throws(() => check(data), /Canonical source lock leaf.*changed/);
});

test('the candidate cannot fall back from an archive to its registry package', () => {
    const data = fixture();
    data.candidate.packages[`node_modules/${LEAF}`] = metadata(LEAF, '1.0.0', {
        changed: '^1.0.0',
    });
    assert.throws(() => check(data), /Archive resolution mismatch/);
});

test('dependency delta rejects missing canonical source locks and incomplete identities', () => {
    const data = fixture();
    data.locks.delete('consumer');
    assert.throws(() => check(data), /v3 lock/);
    const incomplete = fixture();
    delete incomplete.baseline.packages['node_modules/stable'].integrity;
    delete incomplete.candidate.packages['node_modules/stable'].integrity;
    assert.throws(() => check(incomplete), /Missing dependency integrity/);
});

test('dependency delta rejects added or removed unselected dependency edges', () => {
    for (const add of [false, true]) {
        const data = fixture();
        if (add) {
            data.candidate.packages[''].dependencies.extra = '^1.0.0';
            data.candidate.packages['node_modules/extra'] = metadata('extra', '1.0.0');
        } else {
            delete data.candidate.packages[''].dependencies.stable;
        }
        assert.throws(() => check(data), /dependency edge was added or removed/);
    }
});

test('archive substitution cannot add another dependency section', () => {
    const data = fixture();
    data.candidate.packages[''].devDependencies[CONSUMER] =
        'file:dependency-train/payload/consumer.tgz';
    assert.throws(() => check(data), /devDependencies edge was added or removed/);
});

test('dependency delta rejects an unselected archive package version change', () => {
    const data = fixture();
    data.candidate.packages[`node_modules/${CONSUMER}`].version = '1.1.0';
    data.plan.graph[1].manifest.version = '1.1.0';
    data.locks.get('consumer').packages[''].version = '1.1.0';
    assert.throws(() => check(data), /Unplanned archive version change/);
});

test('dependency delta checks peer resolutions and cycle-closing identities', () => {
    const data = fixture();
    for (const lock of [data.baseline, data.candidate]) {
        lock.packages['node_modules/stable'].peerDependencies = {tool: '^1.0.0'};
        lock.packages['node_modules/tool'].dependencies = {stable: '^1.0.0'};
    }
    assert.equal(check(data), true);
    data.candidate.packages['node_modules/tool'].integrity = 'sha512-mismatched-peer';
    assert.throws(() => check(data), /resolution changed/);
});

test('optional packages may be absent but present versions and declarations must match', () => {
    const data = fixture();
    for (const lock of [data.baseline, data.candidate]) {
        lock.packages[''].optionalDependencies = {native: '^1.0.0'};
        lock.packages['node_modules/native'] = metadata('native', '1.0.0');
    }
    delete data.candidate.packages['node_modules/native'];
    assert.equal(check(data), true);
    data.candidate.packages['node_modules/native'] = metadata('native', '1.1.0');
    assert.throws(() => check(data), /resolution changed/);
    delete data.candidate.packages[''].optionalDependencies;
    assert.throws(() => check(data), /dependency edge was added or removed/);
});

test('a present optional package requires a canonical resolution identity', () => {
    const data = fixture();
    for (const lock of [data.baseline, data.candidate])
        lock.packages[''].optionalDependencies = {native: '^1.0.0'};
    data.candidate.packages['node_modules/native'] = metadata('native', '1.0.0');
    assert.throws(() => check(data), /missing canonical or candidate resolution/);
});

function selectedParent() {
    const data = fixture();
    const parent = node('parent', {[CONSUMER]: '^1.0.0', [LEAF]: '^1.0.0'});
    data.plan.graph.splice(2, 0, parent);
    data.plan.graph[3].manifest.dependencies = {'@diplodoc/parent': '^1.0.0', stable: '^1.0.0'};
    data.plan.selected.push(parent);
    data.baseline.packages[''].dependencies = structuredClone(
        data.plan.graph[3].manifest.dependencies,
    );
    data.candidate.packages[''].dependencies = {
        '@diplodoc/parent': 'file:dependency-train/payload/parent.tgz',
        stable: '^1.0.0',
    };
    data.baseline.packages['node_modules/@diplodoc/parent'] = metadata(
        '@diplodoc/parent',
        '1.0.0',
        parent.manifest.dependencies,
    );
    data.candidate.packages['node_modules/@diplodoc/parent'] = archived(
        'parent',
        parent.manifest.dependencies,
    );
    data.locks.set(
        'parent',
        source(parent.manifest.dependencies, {
            [`node_modules/${CONSUMER}`]: metadata(CONSUMER, '1.0.0'),
            [`node_modules/${LEAF}`]: metadata(LEAF, '1.0.0'),
        }),
    );
    return data;
}

test('unchanged archives under a selected parent cannot bypass CLI baseline protection', () => {
    const data = selectedParent();
    data.candidate.packages['node_modules/js-yaml'] = metadata('js-yaml', '4.1.1');
    data.locks.get('consumer').packages['node_modules/js-yaml'] = metadata('js-yaml', '4.1.1');
    assert.throws(() => check(data), /Unselected consumer consumer.*js-yaml/);
});

test('every baseline context is checked rather than choosing the first compatible consumer', () => {
    const data = selectedParent();
    for (const lock of [data.baseline, data.candidate, data.locks.get('parent')]) {
        lock.packages['node_modules/holder'] = metadata('holder', '1.0.0', {[CONSUMER]: '^1.0.0'});
    }
    data.baseline.packages['node_modules/@diplodoc/parent'].dependencies.holder = '^1.0.0';
    data.candidate.packages['node_modules/@diplodoc/parent'].dependencies.holder = '^1.0.0';
    data.locks.get('parent').packages[''].dependencies.holder = '^1.0.0';
    data.baseline.packages[`node_modules/holder/node_modules/${CONSUMER}`] = metadata(
        CONSUMER,
        '1.0.0',
        {[LEAF]: '^1.0.0', parser: '^1.0.0'},
    );
    data.baseline.packages['node_modules/holder/node_modules/js-yaml'] = metadata(
        'js-yaml',
        '4.1.1',
    );
    data.baseline.packages['node_modules/holder/node_modules/parser'] = metadata(
        'parser',
        '1.0.0',
        {'js-yaml': '^4.0.0'},
    );
    assert.throws(() => check(data), /Unselected consumer consumer.*js-yaml/);
});

test('dependency comparison rejects excessive depth instead of truncating evidence', () => {
    const data = fixture();
    for (const lock of [data.baseline, data.candidate]) {
        lock.packages[''].dependencies.deep0 = '*';
        for (let index = 0; index < 102; index++) {
            lock.packages[`node_modules/deep${index}`] = metadata(
                `deep${index}`,
                '1.0.0',
                index < 101 ? {[`deep${index + 1}`]: '*'} : {},
            );
        }
    }
    assert.throws(() => check(data), /depth limit/);
});

test('dependency comparison memoizes repeated hoisted contexts without dropping identities', () => {
    const data = fixture();
    for (const lock of [data.baseline, data.candidate]) {
        lock.packages[''].dependencies.n0a = '*';
        for (let index = 0; index < 16; index++) {
            const dependencies =
                index < 15 ? {[`n${index + 1}a`]: '*', [`n${index + 1}b`]: '*'} : {};
            for (const suffix of ['a', 'b']) {
                const name = `n${index}${suffix}`;
                lock.packages[`node_modules/${name}`] = metadata(name, '1.0.0', dependencies);
            }
        }
    }
    assert.equal(check(data), true);
    data.candidate.packages['node_modules/n15b'].version = '0.9.0';
    assert.throws(() => check(data), /resolution changed/);
});

test('dependency comparison rejects excessive distinct edges instead of truncating evidence', () => {
    const data = fixture();
    for (const lock of [data.baseline, data.candidate]) {
        for (let index = 0; index < 20001; index++) {
            const name = `many${index}`;
            lock.packages[''].dependencies[name] = '*';
            lock.packages[`node_modules/${name}`] = metadata(name, '1.0.0');
        }
    }
    assert.throws(() => check(data), /size limit/);
});

function hostPeerFixture() {
    const data = fixture();
    for (const entry of [
        data.plan.graph[0].manifest,
        data.baseline.packages[`node_modules/${LEAF}`],
        data.candidate.packages[`node_modules/${LEAF}`],
        data.locks.get('leaf').packages[''],
    ]) {
        entry.peerDependencies = {react: '^17.0.0 || ^18.0.0'};
        entry.peerDependenciesMeta = {react: {optional: true}};
    }
    for (const lock of [data.baseline, data.candidate]) {
        lock.packages[''].devDependencies.react = '18.3.1';
        lock.packages['node_modules/react'] = metadata('react', '18.3.1', {
            'host-helper': '^1.0.0',
        });
        lock.packages['node_modules/host-helper'] = metadata('host-helper', '1.0.0');
    }
    return data;
}

const shadowPeer = (data) => {
    const key = `node_modules/${LEAF}/node_modules/react`;
    data.candidate.packages[key] = structuredClone(data.baseline.packages['node_modules/react']);
    return key;
};

test('an absent canonical optional peer uses the exact frozen CLI provider without mutating evidence', () => {
    const data = hostPeerFixture();
    const snapshot = JSON.stringify([data.baseline, data.candidate, [...data.locks]]);
    const providers = [];
    assert.equal(
        assertDependencyDelta(data.plan, data.baseline, data.candidate, data.locks, (...binding) =>
            providers.push(binding),
        ),
        true,
    );
    assert.deepEqual(providers, [
        ['react', 'node_modules/react', 'node_modules/react', 'leaf', ''],
    ]);
    assert.equal(JSON.stringify([data.baseline, data.candidate, [...data.locks]]), snapshot);
});

test('host optional peers may be hoisted or nested when their complete frozen identity matches', () => {
    const data = hostPeerFixture();
    shadowPeer(data);
    assert.equal(check(data), true);
});

test('host optional peers reject compatible-version changes, repacked content and URL substitution', () => {
    for (const [field, value] of [
        ['version', '18.3.2'],
        ['integrity', 'sha512-repacked'],
        ['resolved', 'https://example.com/react.tgz'],
    ]) {
        const data = hostPeerFixture();
        data.candidate.packages[shadowPeer(data)][field] = value;
        assert.throws(() => check(data), /Canonical source lock leaf.*react.*resolution changed/);
    }
});

test('host optional peers freeze transitive versions, integrity and dependency declarations', () => {
    for (const field of ['version', 'integrity', 'declaration']) {
        const data = hostPeerFixture();
        const key = shadowPeer(data);
        const child = `${key}/node_modules/host-helper`;
        data.candidate.packages[child] = metadata('host-helper', '1.0.0');
        if (field === 'version') data.candidate.packages[child].version = '1.1.0';
        if (field === 'integrity') data.candidate.packages[child].integrity = 'sha512-repacked';
        if (field === 'declaration') data.candidate.packages[key].dependencies['host-helper'] = '*';
        assert.throws(() => check(data), /frozen CLI peer react.*host-helper/);
    }
});

test('an existing frozen host provider must satisfy the selected source peer range', () => {
    const data = hostPeerFixture();
    data.locks.get('leaf').packages[''].peerDependencies.react = '^19.0.0';
    data.candidate.packages[`node_modules/${LEAF}`].peerDependencies.react = '^19.0.0';
    assert.throws(() => check(data), /optional peer declaration changed/);
});

test('a newly declared optional peer cannot borrow an unrelated CLI provider', () => {
    const data = hostPeerFixture();
    delete data.baseline.packages[`node_modules/${LEAF}`].peerDependencies;
    assert.throws(() => check(data), /optional peer has no frozen CLI provider/);
});

test('a host optional peer provider cannot be newly installed by the train', () => {
    const data = hostPeerFixture();
    delete data.baseline.packages[''].devDependencies.react;
    delete data.candidate.packages[''].devDependencies.react;
    delete data.baseline.packages['node_modules/react'];
    assert.throws(() => check(data), /optional peer has no frozen CLI provider/);
});

test('an optional peer may stay absent in both source and CLI without inventing a provider', () => {
    const data = hostPeerFixture();
    for (const lock of [data.baseline, data.candidate]) {
        delete lock.packages[''].devDependencies.react;
        delete lock.packages['node_modules/react'];
    }
    assert.equal(check(data), true);
});

test('a canonical peer resolution keeps precedence over the host fallback', () => {
    const data = hostPeerFixture();
    data.locks.get('leaf').packages['node_modules/react'] = metadata('react', '17.0.2');
    assert.throws(() => check(data), /Canonical source lock leaf.*react.*resolution changed/);
});

test('host fallback does not apply to required peers or ordinary optional dependencies', () => {
    for (const kind of ['required', 'optional-dependency', 'mixed']) {
        const data = hostPeerFixture();
        for (const entry of [
            data.locks.get('leaf').packages[''],
            data.candidate.packages[`node_modules/${LEAF}`],
        ]) {
            if (kind === 'required') entry.peerDependenciesMeta.react.optional = false;
            if (kind === 'optional-dependency') {
                delete entry.peerDependencies;
                entry.optionalDependencies = {react: '^18.0.0'};
            }
            if (kind === 'mixed') entry.dependencies.react = '^18.0.0';
        }
        assert.throws(() => check(data), /missing canonical or candidate resolution/);
    }
});

test('every original archive context must agree with the frozen host provider', () => {
    const data = hostPeerFixture();
    for (const lock of [data.baseline, data.candidate]) {
        lock.packages[''].devDependencies.holder = '*';
        lock.packages['node_modules/holder'] = metadata('holder', '1.0.0', {[LEAF]: '^1.0.0'});
    }
    const nested = `node_modules/holder/node_modules/${LEAF}`;
    data.baseline.packages[nested] = structuredClone(
        data.baseline.packages[`node_modules/${LEAF}`],
    );
    data.candidate.packages[nested] = structuredClone(
        data.candidate.packages[`node_modules/${LEAF}`],
    );
    data.baseline.packages['node_modules/holder/node_modules/react'] = metadata('react', '17.0.2');
    assert.throws(() => check(data), /react.*resolution changed/);
});

function nestedHostPeerFixture() {
    const data = hostPeerFixture();
    const nested = metadata('nested', '1.0.0');
    for (const lock of [data.baseline, data.candidate, data.locks.get('leaf')]) {
        const root =
            lock === data.locks.get('leaf')
                ? lock.packages['']
                : lock.packages[`node_modules/${LEAF}`];
        Object.assign(nested, {
            peerDependencies: root.peerDependencies,
            peerDependenciesMeta: root.peerDependenciesMeta,
        });
        delete root.peerDependencies;
        delete root.peerDependenciesMeta;
        root.dependencies.nested = '^1.0.0';
        lock.packages['node_modules/nested'] = structuredClone(nested);
    }
    return data;
}

test('nested absent optional peers bind to their original logical CLI owner', () => {
    const data = nestedHostPeerFixture();
    const bindings = [];
    assert.equal(
        assertDependencyDelta(data.plan, data.baseline, data.candidate, data.locks, (...entry) =>
            bindings.push(entry),
        ),
        true,
    );
    assert.deepEqual(bindings, [
        ['react', 'node_modules/react', 'node_modules/react', 'leaf', 'node_modules/nested'],
    ]);
    data.candidate.packages['node_modules/nested/node_modules/react'] = metadata('react', '18.3.2');
    assert.throws(() => check(data), /resolution changed/);
});

test('nested optional peers require the same owner declaration and frozen tree', () => {
    const data = nestedHostPeerFixture();
    delete data.baseline.packages['node_modules/nested'].peerDependencies;
    assert.throws(() => check(data), /no frozen CLI provider/);
});

test('shared canonical owners cannot hide a different frozen provider behind another path', () => {
    const data = nestedHostPeerFixture();
    for (const lock of [data.baseline, data.candidate, data.locks.get('leaf')]) {
        const root =
            lock === data.locks.get('leaf')
                ? lock.packages['']
                : lock.packages[`node_modules/${LEAF}`];
        root.dependencies.wrapper = '^1.0.0';
        lock.packages['node_modules/wrapper'] = metadata('wrapper', '1.0.0', {nested: '^1.0.0'});
    }
    data.baseline.packages['node_modules/wrapper/node_modules/nested'] = structuredClone(
        data.baseline.packages['node_modules/nested'],
    );
    data.baseline.packages['node_modules/wrapper/node_modules/react'] = metadata('react', '17.0.2');
    assert.throws(() => check(data), /react.*resolution changed/);
});

module.exports = {tests};

test('schema 3 freezes compatible external peers and rejects identity or descendant drift', () => {
    const f = fixture();
    f.plan.cli = f.plan.graph.at(-1);
    const leaf = f.locks.get('leaf');
    leaf.packages[''].peerDependencies = {react: '>=18 <20'};
    f.plan.graph[0].manifest.peerDependencies = {react: '>=18 <20'};
    for (const lock of [f.baseline, f.candidate]) {
        lock.packages[`node_modules/${LEAF}`].peerDependencies = {react: '>=18 <20'};
        lock.packages['node_modules/react'] = metadata('react', '18.3.1', {scheduler: '^1.0.0'});
        lock.packages['node_modules/scheduler'] = metadata('scheduler', '1.0.0');
    }
    leaf.packages['node_modules/react'] = metadata('react', '19.2.7');
    const checkModern = () =>
        assertDependencyDelta(f.plan, f.baseline, f.candidate, f.locks, undefined, true);
    assert.equal(checkModern(), true);
    f.candidate.packages['node_modules/react'].integrity = 'sha512-tampered';
    assert.throws(checkModern, /integrity/);
    f.candidate.packages['node_modules/react'] = structuredClone(
        f.baseline.packages['node_modules/react'],
    );
    f.candidate.packages['node_modules/scheduler'].version = '1.0.1';
    assert.throws(checkModern, /resolution changed/);
    f.candidate.packages['node_modules/scheduler'] = structuredClone(
        f.baseline.packages['node_modules/scheduler'],
    );
    leaf.packages[''].peerDependencies.react = '^19.0.0';
    f.candidate.packages[`node_modules/${LEAF}`].peerDependencies.react = '^19.0.0';
    assert.throws(checkModern, /does not accept frozen CLI/);
});

test('schema 3 never treats an ordinary dependency overlapping an optional peer as host-owned', () => {
    const f = fixture();
    f.plan.cli = f.plan.graph.at(-1);
    for (const lock of [f.locks.get('leaf'), f.candidate]) {
        const root =
            lock === f.candidate ? lock.packages[`node_modules/${LEAF}`] : lock.packages[''];
        root.peerDependencies = {changed: '*'};
        root.peerDependenciesMeta = {changed: {optional: true}};
    }
    assert.equal(
        assertDependencyDelta(f.plan, f.baseline, f.candidate, f.locks, undefined, true),
        true,
    );
    delete f.candidate.packages['node_modules/changed'];
    assert.throws(
        () => assertDependencyDelta(f.plan, f.baseline, f.candidate, f.locks, undefined, true),
        /missing|Missing/,
    );
});
