// Tampered settlement records must never verify. The chain is a local mock RPC
// that mirrors each published record, so the run needs no network access.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { AbiCoder, Interface, Result, ZeroAddress, ZeroHash, getAddress, id as hashText, keccak256, toBeHex, zeroPadValue } from 'ethers';
import { BLINDFILL_ABI, KMS_VERIFIER, getDeployment, getEvidence, readInvoice, verifyEvidence, verifyInvoice, viewEntries } from '../chain.js';
import { normalizeVerification } from '../js/evidence.js';

const deployment = getDeployment();
const records = await getEvidence();
const fill = new Interface(BLINDFILL_ABI);
const kms = new Interface(['function verifyDecryptionEIP712KMSSignatures(bytes32[] handles, bytes decryptedResult, bytes decryptionProof) returns (bool)']);
const coder = AbiCoder.defaultAbiCoder();
const RESULT = hashText('winner-slot-handle');
const PROOF = '0xbeef';

test('auditor grants add private fields to customer and lender views without duplicate keys', () => {
  const supplier = getAddress('0x0000000000000000000000000000000000000001');
  const customer = getAddress('0x0000000000000000000000000000000000000002');
  const lender = getAddress('0x0000000000000000000000000000000000000003');
  const observer = getAddress('0x0000000000000000000000000000000000000004');
  const values = [
    supplier, customer, 6, 3, 2, 0, 900, 900, 0, [lender, supplier, customer], [1, 1, 1], ZeroHash,
    hashText('amount'), ZeroHash, hashText('decision'), hashText('reason'), ZeroHash, hashText('fee'),
    hashText('advance'), ZeroHash, ZeroHash,
  ];
  const names = [
    'supplier', 'customer', 'stage', 'quotes', 'winner', 'pledge', 'window', 'quoteDeadline', 'pendingSince',
    'lenders', 'quotedAt', 'fingerprint', 'amount', 'limit', 'check', 'reason', 'result', 'fee', 'advance',
    'outstanding', 'cleared',
  ];
  const v = Result.fromItems(values, names);
  const quote = { fee: hashText('my-fee'), funded: hashText('escrowed'), refund: hashText('returned') };
  const keys = (view) => view.map(([key]) => key);
  assert.deepEqual(keys(viewEntries(v, { address: customer, slot: 0, accepted: false, auditor: true, quote })), ['reason', 'amount', 'fee', 'advance']);
  const lenderEntries = viewEntries(v, { address: lender, slot: 1, accepted: false, auditor: true, quote });
  assert.deepEqual(keys(lenderEntries), ['amount', 'myFee', 'escrowed', 'returned', 'fee', 'advance']);
  assert.equal(lenderEntries.find(([key]) => key === 'amount')[1], values[12]);
  assert.equal(lenderEntries.find(([key]) => key === 'advance')[1], values[18]);
  assert.deepEqual(keys(viewEntries(v, { address: customer, slot: 0, accepted: false, auditor: false, quote })), ['reason']);
  assert.deepEqual(keys(viewEntries(v, { address: observer, slot: 0, accepted: false, auditor: true, quote })), ['amount', 'fee', 'advance']);
});

/** Runtime code of the local build with the token immutables filled in, as deployed. */
function runtimeCode() {
  let art;
  try {
    art = JSON.parse(readFileSync(new URL('../../out/BlindFill.sol/BlindFill.json', import.meta.url), 'utf8'));
  } catch {
    throw new Error('Missing out/BlindFill.sol/BlindFill.json: run npm run build first');
  }
  const words = [deployment.usd].map((a) => zeroPadValue(a, 32).slice(2).toLowerCase());
  let code = art.deployedBytecode.object.slice(2);
  Object.values(art.deployedBytecode.immutableReferences).forEach((places, i) => {
    for (const { start, length } of places) code = code.slice(0, start * 2) + words[i] + code.slice((start + length) * 2);
  });
  return `0x${code}`;
}

/** An honest chain that holds exactly what the record says happened. */
function chainFor(record, code) {
  const id = BigInt(record.invoiceId);
  const { supplier, customer, lenders, winner } = record;
  const check = hashText('decision');
  const cleared = hashText('repayment');
  const txs = new Map();
  const blocks = new Map();
  function add(key, event, args, method, values) {
    const number = blocks.size + 100;
    blocks.set(number, { number, timestamp: 1700000000 + number, hash: hashText(key) });
    const hash = record.txs[key];
    const data = method ? fill.encodeFunctionData(method, [id, ...values, PROOF]) : '0x';
    const log = fill.encodeEventLog(event, [id, ...args]);
    txs.set(hash.toLowerCase(), { hash, number, from: supplier, data, logs: [{ address: deployment.blindFill, ...log }] });
  }
  add('submit', 'Submitted', [supplier, customer, lenders, 900]);
  add('confirm', 'Confirmed', [check, 1]);
  add('decide', 'Decided', [!!winner, winner ? 900 : 0], 'decide', [+!!winner]);
  if (winner) {
    add('close', 'Closed', [RESULT, 3]);
    add('settle', 'Settled', [winner, lenders[winner - 1]], 'settle', [winner]);
    add('repay', 'RepaymentSent', [cleared]);
    add('release', 'RepaymentChecked', [true], 'finishRepayment', [1]);
  }
  const invoice = [supplier, customer, winner ? 7 : 8, winner ? 3 : 0, winner, 0, 900, 900, 0, lenders,
    [1, 1, 1], ZeroHash, ZeroHash, ZeroHash, check, ZeroHash, RESULT, ZeroHash, ZeroHash, ZeroHash, cleared];
  return { code, blocks, txs, invoice, id, check, cleared, winner };
}

function call(chain, { to, data }, blockTag) {
  if (getAddress(to) === getAddress(KMS_VERIFIER)) {
    const [handles, clear, proof] = kms.decodeFunctionData('verifyDecryptionEIP712KMSSignatures', data);
    const values = { [chain.check]: +!!chain.winner, [chain.cleared]: chain.clearedValue ?? 1, [RESULT]: chain.winner };
    const ok = handles.length === 1 && clear === coder.encode(['uint8'], [values[handles[0]]]) && proof === PROOF;
    return coder.encode(['bool'], [ok]);
  }
  const parsed = fill.parseTransaction({ data });
  if (parsed.name === 'usd') return coder.encode(['address'], [deployment.usd]);
  if (parsed.name === 'invoice') return fill.encodeFunctionResult('invoice', [
    parsed.args.id === chain.id ? chain.invoiceAt?.(Number(blockTag)) ?? chain.invoice : [ZeroAddress, ZeroAddress, ...Array(7).fill(0),
      Array(3).fill(ZeroAddress), [0, 0, 0], ...Array(10).fill(ZeroHash)],
  ]);
  throw new Error(`unmocked call ${parsed.name}`);
}

const hex = (n) => toBeHex(n);

function rpc(chain, { method, params }) {
  const tx = params?.[0] && chain.txs.get(String(params[0]).toLowerCase());
  switch (method) {
    case 'eth_chainId': return chain.chainId ?? '0x61';
    case 'eth_blockNumber': return hex(Math.max(...chain.blocks.keys()));
    case 'eth_getCode': return getAddress(params[0]) === getAddress(deployment.blindFill) ? chain.code : '0x';
    case 'eth_call': return call(chain, params[0], params[1]);
    case 'eth_getLogs': {
      const [{ topics, fromBlock, toBlock }] = params;
      return [...chain.txs.values()].filter((t) => t.number >= Number(fromBlock) && t.number <= Number(toBlock))
        .flatMap((t) => t.logs.filter((l) => l.topics[0] === [topics[0]].flat()[0] && l.topics[1] === topics[1]).map((l) => ({
          ...l, blockHash: chain.blocks.get(t.number).hash, blockNumber: hex(t.number), transactionHash: t.hash,
          transactionIndex: '0x0', logIndex: '0x0', removed: false,
        })));
    }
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
const filled = records.find((r) => r.outcome === 'funded');
const ERROR_SELECTOR = '0x08c379a0';
test('built bytecode and all published outcomes verify, even after a wrong-chain RPC', async () => {
  assert.equal(keccak256(code), deployment.runtimeHash);
  for (const r of records) {
    const chain = chainFor(r, code);
    await withChain({ ...chain, chainId: '0x1' }, async (wrong) => {
      assert.equal((await verifyEvidence(r, { rpc: wrong })).ok, false);
      await withChain(chain, async (url) => {
        const rpc = [wrong, url];
        const result = await verifyEvidence(r, { rpc });
        assert.equal(result.ok, true, result.error);
        assert.equal(result.checks.filter(c => c.label.includes('KMS')).length, r.winner ? 3 : 1);
        assert.equal((await readInvoice(r.invoiceId, { rpc })).stage, r.winner ? 'Repaid' : 'Refused');
        assert.equal(await readInvoice(999999, { rpc }), null);
      });
    });
  }
});
test('changed parties, result, receipt ordering and omitted repayment cannot verify', async () => {
  await withChain(chainFor(filled, code), async (rpc) => {
    for (const patch of [
      { contract: ZeroAddress }, { customer: ZeroAddress }, { invoiceId: '999999' }, { winner: 0 },
      { lenders: [...filled.lenders].reverse() }, { outcome: 'refused' },
      { txs: { ...filled.txs, decide: filled.txs.submit } },
      { txs: { ...filled.txs, release: null, repay: null } },
    ]) {
      const result = await verifyEvidence({ ...filled, ...patch }, { rpc });
      assert.equal(result.ok, false);
      assert.equal(result.unavailable, undefined);
    }
  });
});
test('a receipt from a previous repayment attempt cannot verify the final payment', async () => {
  const chain = chainFor(filled, code);
  const repay = chain.txs.get(filled.txs.repay);
  repay.logs[0].data = coder.encode(['bytes32'], [hashText('prior attempt')]);
  const result = await withChain(chain, (rpc) => verifyEvidence(filled, { rpc }));
  assert.equal(result.ok, false);
  assert.match(result.error, /Repayment handle/);
});
test('reject false KMS signatures and changed bytecode', async () => {
  for (const patch of [{ code: '0x01' }, { winner: filled.winner % 3 + 1 }]) {
    const result = await withChain({ ...chainFor(filled, code), ...patch }, (rpc) => verifyEvidence(filled, { rpc }));
    assert.equal(result.ok, false);
    assert.equal(result.unavailable, undefined);
  }
});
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
  ['eth_getCode HTTP 503', (m) => m.method === 'eth_getCode', 'http', /contract/],
  ['invoice() call without revert data', (m) => m.method === 'eth_call' && !isKmsCall(m) && m.params[0].data.startsWith(fill.getFunction('invoice').selector), 'rpc', /invoice/],
  ['receipt lookup error', (m) => m.method === 'eth_getTransactionReceipt', 'rpc', /Submit transaction/],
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
  assert.equal(result.error, 'Check failed: Zama KMS signatures prove the invoice was accepted');
});

test('a mismatch found before the RPC fails stays a failure', async () => {
  const record = { ...structuredClone(filled), supplier: filled.lenders[0] };
  const result = await withChain(failing(filled, (m) => m.method === 'eth_getTransactionReceipt'), (rpcUrl) => verifyEvidence(record, { rpc: rpcUrl }));
  assert.equal(result.ok, false);
  assert.equal(result.unavailable, undefined);
  assert.equal(result.error, 'Check failed: Supplier and customer match');
});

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
  forged.winner = filled.winner % 3 + 1;
  const { status, out } = await withChain(forged, (rpcUrl) => runVerifyCli(rpcUrl));
  assert.notEqual(status, 0, out);
  assert.match(out, /-> FAILED/);
  assert.match(out, /Check failed/);
  assert.doesNotMatch(out, /NOT CONFIRMED/);
  assert.doesNotMatch(out, /Verification unavailable/);
});
/** The same honest chain with its history: the invoice as it stood at each block. */
function historyFor(record, quietBlocks = 0) {
  const chain = chainFor(record, code);
  const txs = [...chain.txs.values()];
  const blocks = new Map();
  txs.forEach((tx, i) => {
    const number = deployment.block + quietBlocks + 1000 * (i + 1) ** 2;
    blocks.set(number, { ...chain.blocks.get(tx.number), number });
    tx.number = number;
  });
  const stages = record.winner ? [1, 2, 3, 4, 5, 6, 7] : [1, 2, 8];
  const invoice = [...chain.invoice];
  invoice[7] = record.winner ? 900 : 0;
  const invoiceAt = (block) => {
    const done = txs.filter((t) => t.number <= block).length;
    const at = [...invoice];
    at[2] = done ? stages[done - 1] : 0;
    if (done < 6) at[20] = ZeroHash;
    return done ? at : [ZeroAddress, ZeroAddress, ...Array(7).fill(0), Array(3).fill(ZeroAddress), [0, 0, 0], ...Array(10).fill(ZeroHash)];
  };
  return { ...chain, blocks, invoiceAt };
}

const statuses = (result) => result.steps.map((s) => s.status);

test('an invoice verifies from chain history alone and finds the published transactions', async () => {
  for (const r of records) {
    await withChain(historyFor(r), async (rpc) => {
      const result = await verifyInvoice(r.invoiceId, { rpc });
      assert.equal(result.ok, true, result.error ?? JSON.stringify(result.steps));
      assert.deepEqual(statuses(result), ['verified', 'verified', 'verified', ...(r.winner ? ['verified', 'verified'] : ['none', 'none'])]);
      assert.deepEqual(result.steps.flatMap((s) => s.txs.map((t) => t.hash.toLowerCase())),
        (r.winner ? ['submit', 'confirm', 'decide', 'close', 'settle', 'repay', 'release'] : ['submit', 'confirm', 'decide']).map((k) => r.txs[k].toLowerCase()));
    });
  }
});

test('missing or mismatched evidence leaves only its own step unverified', async () => {
  const missing = historyFor(filled);
  const settled = fill.getEvent('Settled').topicHash;
  missing.failWhen = (m) => m.method === 'eth_getLogs' && [m.params[0].topics[0]].flat()[0] === settled && 'rpc';
  await withChain(missing, async (rpc) => {
    const result = await verifyInvoice(filled.invoiceId, { rpc });
    assert.equal(result.ok, false);
    assert.deepEqual(statuses(result), ['verified', 'verified', 'verified', 'unverified', 'verified']);
  });
  await withChain({ ...historyFor(filled), winner: 0 }, async (rpc) => {
    const result = await verifyInvoice(filled.invoiceId, { rpc });
    assert.equal(result.ok, false);
    assert.equal(result.steps[2].status, 'unverified');
  });
});

test('a payment without its proof is pending and a waived pledge is never a verified repayment', async () => {
  for (const [stage, expected] of [[6, 'pending'], [11, 'unverified']]) {
    const chain = historyFor(filled);
    const txs = [...chain.txs.values()];
    const last = txs.at(-1);
    const history = chain.invoiceAt;
    if (stage === 6) chain.txs.delete(last.hash.toLowerCase());
    else {
      const released = fill.encodeEventLog('PledgeReleased', [chain.id]);
      chain.txs = new Map([...txs.slice(0, 5), { ...last, logs: [{ address: deployment.blindFill, ...released }] }]
        .map((t) => [t.hash.toLowerCase(), t]));
    }
    chain.invoiceAt = (block) => {
      const at = [...history(Math.min(block, last.number - 1))];
      if (stage === 11 && block >= last.number) at[2] = 11;
      if (stage === 11) at[20] = ZeroHash;
      return at;
    };
    await withChain(chain, async (rpc) => {
      const result = await verifyInvoice(filled.invoiceId, { rpc });
      assert.equal(result.stage, stage === 6 ? 'Repaying' : 'Released');
      assert.equal(result.steps.at(-1).status, expected, result.steps.at(-1).detail);
    });
  }
});

test('an unreachable network never reads as verified', async () => {
  await withChain({ ...historyFor(filled), failWhen: () => 'http' }, async (rpc) => {
    const result = await verifyInvoice(filled.invoiceId, { rpc });
    assert.equal(result.ok, false);
    assert.ok(result.error);
  });
});

/** The funded record, except that the published result says the payment did not clear. */
function failedRepayment() {
  const chain = historyFor(filled);
  const last = [...chain.txs.values()].at(-1);
  last.data = fill.encodeFunctionData('finishRepayment', [chain.id, 0, PROOF]);
  last.logs = [{ address: deployment.blindFill, ...fill.encodeEventLog('RepaymentChecked', [chain.id, false]) }];
  const history = chain.invoiceAt;
  chain.invoiceAt = (block) => {
    const at = [...history(block)];
    if (block >= last.number) at[2] = 5;
    return at;
  };
  chain.invoice = chain.invoiceAt(last.number);
  return { ...chain, clearedValue: 0 };
}

test('a failed payment links the attempt and checks its signed result', async () => {
  await withChain(failedRepayment(), async (rpc) => {
    const result = await verifyInvoice(filled.invoiceId, { rpc });
    const step = result.steps.at(-1);
    assert.equal(result.stage, 'Funded');
    assert.equal(step.status, 'pending', step.detail);
    assert.match(step.detail, /did not clear.*KMS signatures match/);
    assert.deepEqual(step.txs.map((t) => t.hash.toLowerCase()), [filled.txs.repay, filled.txs.release].map((h) => h.toLowerCase()));
  });
  const unsigned = { ...failedRepayment(), clearedValue: 1 };
  const unrecorded = failedRepayment();
  const checked = fill.getEvent('RepaymentChecked').topicHash;
  unrecorded.failWhen = (m) => m.method === 'eth_getLogs' && [m.params[0].topics[0]].flat()[0] === checked && 'rpc';
  for (const chain of [unsigned, unrecorded]) {
    await withChain(chain, async (rpc) => {
      const result = await verifyInvoice(filled.invoiceId, { rpc });
      assert.equal(result.ok, false);
      assert.equal(result.steps.at(-1).status, 'unverified');
    });
  }
});

test('a missing submission record does not hide a valid confirmation', async () => {
  const submitted = fill.getEvent('Submitted').topicHash;
  for (const r of records) {
    const chain = historyFor(r, 1_000_000);
    chain.failWhen = (m) => m.method === 'eth_getLogs' && [m.params[0].topics[0]].flat()[0] === submitted && 'rpc';
    await withChain(chain, async (rpc) => {
      const result = await verifyInvoice(r.invoiceId, { rpc });
      assert.deepEqual(statuses(result).slice(0, 3), ['unverified', 'verified', 'verified']);
    });
  }
});
