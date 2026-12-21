const assert = require('node:assert/strict');
const {github} = require('../../scripts/candidate-train/common');

const tests = [];
const test = (name, fn) => tests.push({name, fn});
const route = '/repos/diplodoc-platform/color-extension/branches/master';
const response = (status, headers, message) => Response.json({message}, {status, headers});

function replay(...replies) {
    const waits = [],
        attempts = [];
    const send = async (url, options) => {
        assert.equal(url, 'https://api.github.com' + route);
        attempts.push(options);
        const reply = replies.shift();
        if (reply instanceof Error) throw reply;
        assert.ok(reply, 'Unexpected extra GitHub call');
        return reply;
    };
    const run = (method = 'GET') =>
        github(route, {method, token: 'test'}, {send, sleep: (ms) => waits.push(ms)});
    return {run, waits, attempts};
}

test('GitHub GET honors Retry-After, uses fresh timeouts and returns only the successful response', async () => {
    const success = {commit: {sha: 'a'.repeat(40)}};
    const h = replay(response(403, {'retry-after': '3'}), response(503), Response.json(success));
    assert.deepEqual(await h.run(), success);
    assert.deepEqual(h.waits, [3000, 2000]);
    assert.notEqual(h.attempts[0].signal, h.attempts[1].signal);
    assert.ok(
        h.attempts.every((a) => a.method === 'GET' && a.headers.Authorization === 'Bearer test'),
    );
});

test('GitHub GET backs off for secondary limits and stops after two retries', async () => {
    const h = replay(
        response(403, {}, 'You have exceeded a secondary rate limit.'),
        response(429),
        response(429),
    );
    await assert.rejects(h.run(), {status: 429});
    assert.deepEqual(h.waits, [60000, 120000]);
    assert.equal(h.attempts.length, 3);
});

test('GitHub GET respects the primary reset time and never shortens a long server wait', async () => {
    const now = Math.floor(Date.now() / 1000);
    const limited = (seconds) =>
        response(403, {
            'x-ratelimit-remaining': '0',
            'x-ratelimit-reset': String(now + seconds),
            'retry-after': '1',
        });
    const h = replay(limited(45), limited(600));
    await assert.rejects(h.run(), {status: 403});
    assert.equal(h.waits.length, 1);
    assert.ok(h.waits[0] > 40000 && h.waits[0] <= 46000);
    const long = replay(
        response(503, {'retry-after': '100'}),
        response(429, {'retry-after': '90'}),
    );
    await assert.rejects(long.run(), {status: 429});
    assert.deepEqual(long.waits, [100000]);
});

test('GitHub GET retries transient transport failures but preserves permission and evidence errors', async () => {
    const timeout = new DOMException('timeout', 'TimeoutError');
    const reset = new TypeError('fetch failed', {cause: {code: 'ECONNRESET'}});
    const h = replay(timeout, reset, Response.json({ok: true}));
    assert.deepEqual(await h.run(), {ok: true});
    assert.deepEqual(h.waits, [1000, 2000]);
    for (const status of [401, 403, 404, 409, 422]) {
        const rejected = replay(response(status, {}, 'Resource not accessible by integration'));
        await assert.rejects(rejected.run(), {status});
        assert.deepEqual(rejected.waits, []);
    }
    const broken = replay(new Response('bad json'));
    await assert.rejects(broken.run(), SyntaxError);
    assert.deepEqual(broken.waits, []);
});

test('GitHub mutations are never replayed on an ambiguous failure', async () => {
    for (const method of ['POST', 'PATCH', 'PUT', 'DELETE']) {
        for (const error of [
            response(503),
            response(429, {'retry-after': '1'}),
            new DOMException('timeout', 'TimeoutError'),
        ]) {
            const h = replay(error);
            await assert.rejects(h.run(method));
            assert.equal(h.attempts.length, 1);
            assert.deepEqual(h.waits, []);
        }
    }
});

module.exports = {tests};
