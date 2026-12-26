import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp } from '../../legacy/server/app.mjs';
import { makeLimiter } from '../../legacy/server/limits.mjs';
import { makeSender } from '../../legacy/server/runner.mjs';

const ORIGIN = 'https://site.example';

test('after a confirmation timeout the next demo send rechecks the pending nonce', async () => {
  const nonces = [];
  let pending = 5;
  const sender = makeSender({
    estimateGas: async () => 100000n,
    sendTransaction: async ({ nonce }) => { nonces.push(nonce); return { hash: 'fake' }; },
  }, {
    getFeeData: async () => ({ gasPrice: 100000000n }),
    getTransactionCount: async () => pending,
    waitForTransaction: async () => {
      if (nonces.length === 1) throw new Error('Timed out');
      return { status: 1, gasUsed: 100n, gasPrice: 100000000n };
    },
  });
  await assert.rejects(sender.send({}), /Timed out/);
  pending = 7;
  await sender.send({});
  await sender.send({});
  assert.deepEqual(nonces, [5, 7, 8]);
  assert.equal(sender.spent, 20000000000n);
});

async function serve(options, fn) {
  const app = makeApp({ balance: async () => 10n, minBalance: 5n, limiter: makeLimiter(), origins: [ORIGIN], ...options });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.address().port}`;
  const post = (ip = '1.1.1.1', origin = ORIGIN) => fetch(`${base}/runs`, { method: 'POST', headers: { origin, 'x-real-ip': ip } });
  try { await fn({ base, post, get: async (p) => (await fetch(base + p)).json() }); } finally { app.closeAllConnections(); app.close(); }
}

const settle = () => new Promise((r) => setTimeout(r, 20));

test('limiter allows three runs an hour per visitor and says how long to wait', () => {
  let t = 0;
  const l = makeLimiter({ now: () => t });
  for (let i = 0; i < 3; i++) { assert.equal(l.check('a'), 0); l.add('a'); t += 1000; }
  assert.equal(l.check('a'), 3_600_000 - 3000);
  assert.equal(l.check('b'), 0, 'other visitors are unaffected');
  t += 3_600_000;
  assert.equal(l.check('a'), 0);
});

test('limiter caps the whole site per day and gives back runs that never started', () => {
  const l = makeLimiter({ globalPerDay: 2, now: () => 0 });
  l.add('a'); l.add('b');
  assert.ok(l.check('c') > 0);
  l.refund('b');
  assert.equal(l.check('c'), 0);
});

test('a second visitor joins the run in progress, then sees its events and records', async () => {
  let finish;
  const run = (emit) => { emit({ flow: 'honest', step: 'submit', state: 'start' }); return new Promise((r) => { finish = r; }); };
  await serve({ run }, async ({ post, get }) => {
    const first = await (await post('1.1.1.1')).json();
    const second = await (await post('2.2.2.2')).json();
    assert.equal(first.joined, false);
    assert.deepEqual(second, { runId: first.runId, joined: true });
    assert.equal((await get(`/runs/${first.runId}`)).events.length, 1);
    assert.equal((await get(`/runs/${first.runId}?after=1`)).events.length, 0);
    finish([{ flow: 'honest' }]);
    await settle();
    const done = await get(`/runs/${first.runId}`);
    assert.equal(done.state, 'done');
    assert.equal(done.records.length, 1);
    assert.equal((await get('/status')).state, 'ready');
  });
});

test('out of gas, wrong origin and the per-visitor limit all refuse to start', async () => {
  let runs = 0;
  const run = async (emit) => { runs++; emit({ tx: '0x1' }); return []; };
  await serve({ run, balance: async () => 1n }, async ({ post, get }) => {
    const r = await post();
    assert.equal(r.status, 503);
    assert.equal((await r.json()).code, 'out_of_gas');
    assert.equal((await get('/status')).state, 'out_of_gas');
  });
  await serve({ run }, async ({ post }) => {
    assert.equal((await post('1.1.1.1', 'https://evil.example')).status, 403);
    for (let i = 0; i < 3; i++) { assert.equal((await post()).status, 201); await settle(); }
    const r = await post();
    assert.equal(r.status, 429);
    assert.ok((await r.json()).retryAfter > 3500);
  });
  assert.equal(runs, 3);
});

test('a failed run reports a plain code and never the error text', async () => {
  const run = async () => { throw new Error('insufficient funds for gas, key 0xabc'); };
  await serve({ run }, async ({ post, get }) => {
    const { runId } = await (await post()).json();
    await settle();
    const r = await get(`/runs/${runId}`);
    assert.equal(r.error, 'out_of_gas');
    assert.doesNotMatch(JSON.stringify(r), /0xabc/);
  });
});
