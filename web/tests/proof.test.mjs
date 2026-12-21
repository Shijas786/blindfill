// Tampered settlement records must never verify. The chain is a local mock RPC
// that mirrors each published record, so the run needs no network access.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { AbiCoder, Interface, ZeroAddress, ZeroHash, getAddress, id as hashText, keccak256, toBeHex, zeroPadValue } from 'ethers';
import { BLINDFILL_ABI, KMS_VERIFIER, getDeployment, getEvidence, readOrder, verifyEvidence } from '../chain.js';
import { normalizeVerification } from '../js/evidence.js';

const deployment = getDeployment();
const records = await getEvidence();
const fill = new Interface(BLINDFILL_ABI);
const kms = new Interface(['function verifyDecryptionEIP712KMSSignatures(bytes32[] handles, bytes decryptedResult, bytes decryptionProof) returns (bool)']);
const coder = AbiCoder.defaultAbiCoder();
const RESULT = hashText('winner-slot-handle');
const PROOF = '0xbeef';

/** Runtime code of the local build with the token immutables filled in, as deployed. */
function runtimeCode() {
  let art;
  try {
    art = JSON.parse(readFileSync(new URL('../../out/BlindFill.sol/BlindFill.json', import.meta.url), 'utf8'));
  } catch {
    throw new Error('Missing out/BlindFill.sol/BlindFill.json: run npm run build first');
  }
  const words = [deployment.eur, deployment.usd].map((a) => zeroPadValue(a, 32).slice(2).toLowerCase());
  let code = art.deployedBytecode.object.slice(2);
  Object.values(art.deployedBytecode.immutableReferences).forEach((places, i) => {
    for (const { start, length } of places) code = code.slice(0, start * 2) + words[i] + code.slice((start + length) * 2);
  });
  return `0x${code}`;
}

/** An honest chain that holds exactly what the record says happened. */
function chainFor(record, code) {
  const id = BigInt(record.orderId);
  const dealers = record.dealers.map(getAddress);
  const merchant = getAddress(record.merchant);
  const winner = record.winner;
  const blocks = new Map();
  const txs = new Map();
  const addBlock = (number, timestamp) => blocks.set(number, { number, timestamp, hash: keccak256(toBeHex(number, 32)) });
  const addTx = (hash, number, from, data, event, args) => {
    const log = fill.encodeEventLog(event, args);
    txs.set(hash.toLowerCase(), { hash, number, from, data, logs: [{ address: deployment.blindFill, ...log }] });
  };

  const openBlock = record.settledBlock - 10;
  const closeBlock = record.settledBlock - 2;
  const closedAt = record.settledAt - 6;
  addBlock(openBlock, record.openedAt);
  addBlock(closeBlock, closedAt);
  addBlock(record.settledBlock, record.settledAt);
  addTx(record.txs.open, openBlock, merchant, fill.encodeFunctionData('open', [dealers, record.bidDeadline, ZeroHash, '0x']),
    'Opened', [id, merchant, dealers, record.bidDeadline]);
  const bidAt = [0, 0, 0];
  record.txs.bids.forEach(({ slot, tx }, i) => {
    const number = openBlock + 1 + i;
    bidAt[slot - 1] = record.openedAt + 3 * (i + 1);
    addBlock(number, bidAt[slot - 1]);
    addTx(tx, number, dealers[slot - 1], fill.encodeFunctionData('bid', [id, ZeroHash, '0x']), 'Bid', [id, slot, dealers[slot - 1]]);
  });
  addTx(record.txs.close, closeBlock, merchant, fill.encodeFunctionData('close', [id]), 'Closed', [id, RESULT, record.txs.bids.length]);
  addTx(record.txs.settle, record.settledBlock, merchant, fill.encodeFunctionData('settle', [id, winner, PROOF]),
    'Settled', [id, winner, winner ? dealers[winner - 1] : ZeroAddress]);

  const order = [merchant, record.bidDeadline, closedAt, winner ? 3 : 4, record.txs.bids.length, winner, dealers, bidAt,
    ...Array(8).fill(ZeroHash)];
  order[12] = RESULT;
  const emptyOrder = [ZeroAddress, 0, 0, 0, 0, 0, [ZeroAddress, ZeroAddress, ZeroAddress], [0, 0, 0], ...Array(8).fill(ZeroHash)];

  return { code, blocks, txs, order: (oid) => (oid === id ? order : emptyOrder), winner };
}

function call(chain, { to, data }) {
  if (getAddress(to) === getAddress(KMS_VERIFIER)) {
    const [handles, clear, proof] = kms.decodeFunctionData('verifyDecryptionEIP712KMSSignatures', data);
    const ok = handles.length === 1 && handles[0] === RESULT && clear === coder.encode(['uint8'], [chain.winner]) && proof === PROOF;
    return coder.encode(['bool'], [ok]);
  }
  const parsed = fill.parseTransaction({ data });
  if (parsed.name === 'eur') return coder.encode(['address'], [deployment.eur]);
  if (parsed.name === 'usd') return coder.encode(['address'], [deployment.usd]);
  if (parsed.name === 'order') return fill.encodeFunctionResult('order', [chain.order(parsed.args.id)]);
  throw new Error(`unmocked call ${parsed.name}`);
}

const hex = (n) => toBeHex(n);

function rpc(chain, { method, params }) {
  const tx = params?.[0] && chain.txs.get(String(params[0]).toLowerCase());
  switch (method) {
    case 'eth_chainId': return chain.chainId ?? '0x61';
    case 'eth_blockNumber': return hex(Math.max(...chain.blocks.keys()));
    case 'eth_getCode': return getAddress(params[0]) === getAddress(deployment.blindFill) ? chain.code : '0x';
    case 'eth_call': return call(chain, params[0]);
    case 'eth_getTransactionByHash':
      if (!tx) return null;
      return {
        hash: tx.hash, blockHash: chain.blocks.get(tx.number).hash, blockNumber: hex(tx.number), transactionIndex: '0x0',
        type: '0x0', from: tx.from, to: deployment.blindFill, nonce: '0x1', gas: '0x1000000', gasPrice: '0x3b9aca00',
        value: '0x0', input: tx.data, chainId: '0x61', v: '0xe5', r: `0x${'11'.repeat(32)}`, s: `0x${'22'.repeat(32)}`,
      };
    case 'eth_getTransactionReceipt':
      if (!tx) return null;
      return {
        transactionHash: tx.hash, blockHash: chain.blocks.get(tx.number).hash, blockNumber: hex(tx.number),
        transactionIndex: '0x0', from: tx.from, to: deployment.blindFill, contractAddress: null, status: '0x1', type: '0x0',
        gasUsed: '0x5208', cumulativeGasUsed: '0x5208', effectiveGasPrice: '0x3b9aca00', logsBloom: `0x${'00'.repeat(256)}`,
        logs: tx.logs.map((l, i) => ({
          ...l, blockHash: chain.blocks.get(tx.number).hash, blockNumber: hex(tx.number), transactionHash: tx.hash,
          transactionIndex: '0x0', logIndex: hex(i), removed: false,
        })),
      };
    case 'eth_getBlockByNumber': {
      const latest = params[0] === 'latest';
      if (latest && chain.noLatest) return null;
      const b = chain.blocks.get(latest ? Math.max(...chain.blocks.keys()) : Number(params[0]));
      if (!b) return null;
      return {
        hash: b.hash, parentHash: ZeroHash, number: hex(b.number), timestamp: hex(b.timestamp), nonce: '0x0000000000000000',
        difficulty: '0x0', gasLimit: '0x1c9c380', gasUsed: '0x0', miner: ZeroAddress, extraData: '0x', baseFeePerGas: '0x0',
        transactions: [],
      };
    }
    default: throw new Error(`unmocked method ${method}`);
  }
}

async function withChain(chain, fn) {
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const answer = (m) => {
        const revert = chain.revertWhen?.(m);
        if (revert) return { jsonrpc: '2.0', id: m.id, error: { code: 3, message: 'execution reverted', data: revert } };
        if (chain.failWhen?.(m) === 'rpc') return { jsonrpc: '2.0', id: m.id, error: { code: -32000, message: 'header not found' } };
        try {
          return { jsonrpc: '2.0', id: m.id, result: rpc(chain, m) };
        } catch (e) {
          return { jsonrpc: '2.0', id: m.id, error: { code: -32000, message: e.message } };
        }
      };
      const msg = JSON.parse(body);
      if ((Array.isArray(msg) ? msg : [msg]).some((m) => chain.failWhen?.(m) === 'http')) {
        res.statusCode = 503;
        res.end('Service Unavailable');
        return;
      }
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(Array.isArray(msg) ? msg.map(answer) : answer(msg)));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    return await fn(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

const code = runtimeCode();
const [filled, noFill] = ['fill', 'nofill'].map((s) => records.find((r) => r.scenario === s));

test('the local build matches the pinned runtime hash, and both published records exist', () => {
  assert.equal(keccak256(code), deployment.runtimeHash);
  assert.equal(filled?.winner, 2);
  assert.deepEqual(noFill?.absentSlots, [3]);
});

for (const record of [filled, noFill]) {
  test(`untouched ${record.scenario} record verifies against its mirrored chain`, async () => {
    const result = await withChain(chainFor(record, code), (rpcUrl) => verifyEvidence(record, { rpc: rpcUrl }));
    assert.equal(result.ok, true, result.error);
    assert.equal(normalizeVerification(result).state, 'verified');
    assert.ok(result.checks.every((c) => c.ok));
  });
}

const other = getAddress(`0x${'ab'.repeat(20)}`);
const unknownTx = `0x${'cd'.repeat(32)}`;
const tampered = [
  ['fill', 'chainId', (r) => ({ ...r, chainId: 56 }), 'Record is for BSC testnet (97)'],
  ['fill', 'contract', (r) => ({ ...r, contract: other }), 'Record targets the published contract'],
  ['fill', 'orderId', (r) => ({ ...r, orderId: '99' }), 'Order merchant matches'],
  ['fill', 'merchant', (r) => ({ ...r, merchant: r.dealers[0] }), 'Order merchant matches'],
  ['fill', 'dealers order', (r) => ({ ...r, dealers: [r.dealers[1], r.dealers[0], r.dealers[2]] }), 'Order dealers match'],
  ['fill', 'winner (tied slot 3)', (r) => ({ ...r, winner: 3, winningDealer: r.dealers[2] }), 'On-chain winner matches record'],
  ['fill', 'winner out of range', (r) => ({ ...r, winner: 4 }), 'Record winner is slot 0-3'],
  ['fill', 'outcome', (r) => ({ ...r, outcome: 'no-fill' }), 'Record outcome matches'],
  ['fill', 'winningDealer', (r) => ({ ...r, winningDealer: r.dealers[2] }), 'Record winning dealer matches'],
  ['fill', 'absentSlots', (r) => ({ ...r, absentSlots: [3] }), 'Record absent slots match'],
  ['fill', 'dropped bid', (r) => ({ ...r, txs: { ...r.txs, bids: r.txs.bids.slice(0, 2) } }), 'Record lists each on-chain bid exactly once'],
  ['fill', 'duplicated bid tx', (r) => ({ ...r, txs: { ...r.txs, bids: r.txs.bids.map((b) => ({ ...b, tx: r.txs.bids[0].tx })) } }), 'Record lists each on-chain bid exactly once'],
  ['fill', 'openedAt', (r) => ({ ...r, openedAt: r.openedAt - 1 }), 'Open time and bid deadline match'],
  ['fill', 'bidDeadline', (r) => ({ ...r, bidDeadline: r.bidDeadline + 60 }), 'Open time and bid deadline match'],
  ['fill', 'unknown open tx', (r) => ({ ...r, txs: { ...r.txs, open: unknownTx } }), 'Open transaction succeeded'],
  ['fill', 'open tx swapped for close', (r) => ({ ...r, txs: { ...r.txs, open: r.txs.close } }), 'Open created this order id'],
  ['fill', 'settledBlock', (r) => ({ ...r, settledBlock: r.settledBlock + 1 }), 'Settle block and time match'],
  ['fill', 'settledAt', (r) => ({ ...r, settledAt: r.settledAt + 1 }), 'Settle block and time match'],
  ['nofill', 'winner (claims a fill)', (r) => ({ ...r, winner: 1, outcome: 'filled', winningDealer: r.dealers[0] }), 'On-chain winner matches record'],
  ['nofill', 'absentSlots (hides the missing dealer)', (r) => ({ ...r, absentSlots: [] }), 'Record absent slots match'],
  ['nofill', 'winningDealer', (r) => ({ ...r, winningDealer: r.dealers[0] }), 'Record winning dealer matches'],
];

for (const [scenario, field, alter, label] of tampered) {
  test(`${scenario} record with altered ${field} is not verified`, async () => {
    const original = scenario === 'fill' ? filled : noFill;
    const record = alter(structuredClone(original));
    const result = await withChain(chainFor(original, code), (rpcUrl) => verifyEvidence(record, { rpc: rpcUrl }));
    assert.equal(result.ok, false);
    assert.equal(result.outcome, null);
    assert.equal(normalizeVerification(result).state, 'failed');
    assert.equal(result.error, `Check failed: ${label}`);
    assert.equal(result.unavailable, undefined, 'a mismatch is not an outage');
  });
}

test('a forged KMS answer or a non-97 RPC is not verified', async () => {
  const forged = chainFor(filled, code);
  forged.winner = 3;
  let result = await withChain(forged, (rpcUrl) => verifyEvidence(filled, { rpc: rpcUrl }));
  assert.equal(result.ok, false);
  assert.equal(result.error, 'Check failed: Zama KMS signatures prove the winner slot');
  const wrongChain = Object.assign(chainFor(filled, code), { chainId: '0x38' });
  result = await withChain(wrongChain, (rpcUrl) => verifyEvidence(filled, { rpc: rpcUrl }));
  assert.equal(result.error, 'Check failed: RPC is BSC testnet (97)');
});

// ------------------------------------------------ unavailable transport vs. mismatch

const ERROR_SELECTOR = '0x08c379a0';

/** A chain whose RPC fails on `when(message)`: 'http' answers 503, 'rpc' a JSON-RPC error with no revert data. */
function failing(record, when, kind = 'rpc') {
  const c = chainFor(record, code);
  c.failWhen = (m) => (when(m) ? kind : null);
  return c;
}
const isKmsCall = (m) => m.method === 'eth_call' && getAddress(m.params[0].to) === getAddress(KMS_VERIFIER);

async function closedPortUrl() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return `http://127.0.0.1:${port}`;
}

function assertUnavailable(result, pattern) {
  assert.equal(result.ok, false);
  assert.equal(result.unavailable, true);
  assert.equal(result.outcome, null);
  assert.match(result.error, /^Verification unavailable: could not /);
  assert.match(result.error, pattern);
  assert.equal(typeof result.reason, 'string');
  assert.ok(result.reason.length > 0);
  assert.ok(result.checks.every((c) => c.ok), 'no check is reported as a mismatch');
  assert.notEqual(normalizeVerification(result).state, 'verified');
}

test('an unreachable RPC is reported as unavailable, not as a mismatch', async () => {
  const result = await verifyEvidence(filled, { rpc: await closedPortUrl() });
  assertUnavailable(result, /chain id/);
  assert.equal(result.checks.length, 3, 'only the offline record checks ran');
});

for (const [name, when, kind, pattern] of [
  ['eth_chainId JSON-RPC error', (m) => m.method === 'eth_chainId', 'rpc', /chain id/],
  ['eth_getCode HTTP 503', (m) => m.method === 'eth_getCode', 'http', /contract code/],
  ['order() call without revert data', (m) => m.method === 'eth_call' && !isKmsCall(m) && m.params[0].data.startsWith(fill.getFunction('order').selector), 'rpc', /order/],
  ['receipt lookup error', (m) => m.method === 'eth_getTransactionReceipt', 'rpc', /open transaction/],
  ['block lookup HTTP 503', (m) => m.method === 'eth_getBlockByNumber', 'http', /block/],
  ['KMS verifier HTTP 503', isKmsCall, 'http', /KMS/],
  ['KMS verifier JSON-RPC error without revert data', isKmsCall, 'rpc', /KMS/],
]) {
  test(`${name} makes verification unavailable`, async () => {
    const result = await withChain(failing(filled, when, kind), (rpcUrl) => verifyEvidence(filled, { rpc: rpcUrl }));
    assertUnavailable(result, pattern);
  });
}

test('a KMS verifier that reverts with data is an explicit failure, not unavailable', async () => {
  const c = chainFor(filled, code);
  c.revertWhen = (m) => (isKmsCall(m) ? ERROR_SELECTOR + coder.encode(['string'], ['KMS signatures invalid']).slice(2) : null);
  const result = await withChain(c, (rpcUrl) => verifyEvidence(filled, { rpc: rpcUrl }));
  assert.equal(result.ok, false);
  assert.equal(result.unavailable, undefined);
  assert.equal(result.error, 'Check failed: Zama KMS signatures prove the winner slot');
});

test('a mismatch found before the RPC fails stays a failure', async () => {
  const record = { ...structuredClone(filled), merchant: filled.dealers[0] };
  const result = await withChain(failing(filled, (m) => m.method === 'eth_getTransactionReceipt'), (rpcUrl) => verifyEvidence(record, { rpc: rpcUrl }));
  assert.equal(result.ok, false);
  assert.equal(result.unavailable, undefined);
  assert.equal(result.error, 'Check failed: Order merchant matches');
});

test('tampered records and a false KMS answer are never marked unavailable', async () => {
  const forged = chainFor(filled, code);
  forged.winner = 3;
  const result = await withChain(forged, (rpcUrl) => verifyEvidence(filled, { rpc: rpcUrl }));
  assert.equal(result.unavailable, undefined);
  const [scenario, , alter] = tampered[0];
  const tamperedResult = await withChain(chainFor(scenario === 'fill' ? filled : noFill, code), (rpcUrl) => verifyEvidence(alter(structuredClone(filled)), { rpc: rpcUrl }));
  assert.equal(tamperedResult.unavailable, undefined);
});

// ------------------------------------------------------------------- CLI

async function runVerifyCli(rpcUrl) {
  const { spawn } = await import('node:child_process');
  const script = new URL('../../scripts/verify.mjs', import.meta.url);
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script.pathname], {
      env: { PATH: process.env.PATH, BSC_TESTNET_RPC: rpcUrl },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('close', (status) => resolve({ status, out }));
  });
}

test('npm run verify exits nonzero when the RPC is unavailable', async () => {
  const { status, out } = await runVerifyCli(await closedPortUrl());
  assert.notEqual(status, 0, out);
  assert.match(out, /-> NOT CONFIRMED/);
  assert.doesNotMatch(out, /FAILED/);
  assert.match(out, /Verification unavailable/);
});

test('npm run verify exits nonzero on a mismatch', async () => {
  const forged = chainFor(filled, code);
  forged.winner = 3;
  const { status, out } = await withChain(forged, (rpcUrl) => runVerifyCli(rpcUrl));
  assert.notEqual(status, 0, out);
  assert.match(out, /-> FAILED/);
  assert.match(out, /Check failed/);
  assert.doesNotMatch(out, /NOT CONFIRMED/);
  assert.doesNotMatch(out, /Verification unavailable/);
});

// ------------------------------------------------------------------- readOrder

function withStage(record, stage, winner) {
  const c = chainFor(record, code);
  const base = c.order;
  c.order = (oid) => {
    const o = [...base(oid)];
    if (o[3] !== 0) {
      o[3] = stage;
      o[5] = winner;
    }
    return o;
  };
  return c;
}

for (const [stage, name, winner, expected] of [
  [1, 'Open', 0, null],
  [2, 'Closed', 0, null],
  [3, 'Filled', 2, 2],
  [4, 'NoFill', 0, 0],
  [5, 'Expired', 0, null],
]) {
  test(`readOrder reports winner ${expected} for a ${name} order, with the latest block time`, async () => {
    const c = withStage(filled, stage, winner);
    const o = await withChain(c, (rpcUrl) => readOrder(filled.orderId, { rpc: rpcUrl }));
    assert.equal(o.stage, name);
    assert.equal(o.winner, expected);
    assert.equal(typeof o.chainTime, 'number');
    assert.equal(o.chainTime, filled.settledAt, 'chainTime is the latest block timestamp');
    assert.equal(o.role, 'observer');
  });
}

test('readOrder returns null for an unknown order and fails when the latest block is missing', async () => {
  const c = chainFor(filled, code);
  assert.equal(await withChain(c, (rpcUrl) => readOrder('99', { rpc: rpcUrl })), null);
  c.noLatest = true;
  await assert.rejects(withChain(c, (rpcUrl) => readOrder(filled.orderId, { rpc: rpcUrl })), /latest/);
});
