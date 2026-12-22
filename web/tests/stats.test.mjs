import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_READ, readDeskStats, stageGroup } from '../js/stats.js';

const CONTRACT = '0xE503eE5706e19095FaA03E713637Aa7F701760eA';
const pad = (n) => n.toString(16).padStart(64, '0');
const invoiceWords = (stage, winner = 0) => `0x${pad(1)}${pad(2)}${pad(stage)}${pad(3)}${pad(winner)}`;

function rpc({ chain = '0x61', count = 3, stages = { 1: [7, 2], 2: [8], 3: [1] } } = {}) {
  const seen = [];
  const fetcher = async (url, init) => {
    seen.push(url);
    const calls = JSON.parse(init.body);
    const answers = calls.map(({ id, method, params }) => {
      if (method === 'eth_chainId') return { jsonrpc: '2.0', id, result: chain };
      const data = params[0].data;
      if (data.length === 10) return { jsonrpc: '2.0', id, result: `0x${pad(count)}` };
      const invoiceId = Number(BigInt(`0x${data.slice(10)}`));
      return { jsonrpc: '2.0', id, result: invoiceWords(...(stages[invoiceId] ?? [5, 1])) };
    });
    return { ok: true, json: async () => answers.reverse() };
  };
  return { fetcher, seen };
}

test('reads invoice count and public stages, newest first', async () => {
  const { fetcher } = rpc();
  const stats = await readDeskStats(CONTRACT, { rpc: ['a'], fetcher });
  assert.deepEqual(stats.invoices, [
    { invoiceId: '3', stage: 'Submitted', winner: 0 },
    { invoiceId: '2', stage: 'Refused', winner: 0 },
    { invoiceId: '1', stage: 'Repaid', winner: 2 },
  ]);
  assert.deepEqual([stats.total, stats.funded, stats.refused, stats.open, stats.partial], [3, 1, 1, 1, false]);
});

test('an empty contract reports zero invoices', async () => {
  const { fetcher } = rpc({ count: 0 });
  const stats = await readDeskStats(CONTRACT, { rpc: ['a'], fetcher });
  assert.deepEqual([stats.total, stats.invoices.length, stats.partial], [0, 0, false]);
});

test('reads only the newest invoices of a long ledger', async () => {
  const { fetcher } = rpc({ count: MAX_READ + 20, stages: {} });
  const stats = await readDeskStats(CONTRACT, { rpc: ['a'], fetcher });
  assert.equal(stats.total, MAX_READ + 20);
  assert.equal(stats.invoices.length, MAX_READ);
  assert.equal(stats.invoices.at(-1).invoiceId, '21');
  assert.equal(stats.partial, true);
});

test('falls through to the next RPC on a wrong chain or a failed request', async () => {
  const good = rpc();
  const wrong = rpc({ chain: '0x38' });
  const fetcher = (url, init) => {
    if (url === 'down') throw new Error('offline');
    if (url === 'limited') return { ok: false, status: 429 };
    return (url === 'mainnet' ? wrong : good).fetcher(url, init);
  };
  const stats = await readDeskStats(CONTRACT, { rpc: ['down', 'limited', 'mainnet', 'good'], fetcher });
  assert.equal(stats.total, 3);
  await assert.rejects(readDeskStats(CONTRACT, { rpc: ['mainnet'], fetcher }), /not BSC testnet/);
});

test('rejects malformed RPC answers', async () => {
  const fetcher = async () => ({ ok: true, json: async () => ({ error: 'nope' }) });
  await assert.rejects(readDeskStats(CONTRACT, { rpc: ['a'], fetcher }), /Unexpected RPC answer/);
  const missing = async (_, init) => ({ ok: true, json: async () => JSON.parse(init.body).map(({ id }) => ({ id, error: { message: 'execution reverted' } })) });
  await assert.rejects(readDeskStats(CONTRACT, { rpc: ['a'], fetcher: missing }), /execution reverted/);
});

test('groups stages for the dashboard', () => {
  assert.deepEqual(['Repaying', 'Refused', 'Quoting', 'Expired'].map(stageGroup), ['funded', 'refused', 'open', 'closed']);
});
