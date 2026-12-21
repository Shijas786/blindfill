// Normalizes public evidence from ../chain.js for display. Pure except loadAdapter().

export const BSC_TESTNET_CHAIN_ID = 97;
export const EXPLORER = 'https://testnet.bscscan.com';

const TX_RE = /^0x[0-9a-fA-F]{64}$/;
const ADDR_RE = /^0x[0-9a-fA-F]{40}$/;

export const isTxHash = (v) => typeof v === 'string' && TX_RE.test(v);
export const isAddress = (v) => typeof v === 'string' && ADDR_RE.test(v);

const onTestnet = (chainId) => chainId == null || Number(chainId) === BSC_TESTNET_CHAIN_ID;

/** Explorer links are built only from strictly validated hashes on chain 97. */
export function explorerTxUrl(hash, chainId) {
  return isTxHash(hash) && onTestnet(chainId) ? `${EXPLORER}/tx/${hash}` : null;
}
export function explorerAddressUrl(address, chainId) {
  return isAddress(address) && onTestnet(chainId) ? `${EXPLORER}/address/${address}` : null;
}

export function shortHex(v, head = 6, tail = 4) {
  const s = String(v ?? '');
  return s.length > head + tail + 1 ? `${s.slice(0, head)}\u2026${s.slice(-tail)}` : s;
}

const toInt = (v) => {
  if (typeof v === 'bigint') return Number(v);
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** Unix seconds (or ms) -> ms. */
function toMs(v) {
  const n = toInt(v);
  if (n == null || n <= 0) return null;
  return n < 1e12 ? n * 1000 : n;
}

const tx = (hash) => (isTxHash(hash) ? hash.toLowerCase() : null);
const addr = (a) => (isAddress(a) ? a : null);

/**
 * Accepts the BlindFill settlement record published by chain.js:
 * { scenario, chainId, contract, orderId, merchant, dealers[3], winner (0 = no fill),
 *   winningDealer, outcome, absentSlots, openedAt, bidDeadline, settledAt, settledBlock,
 *   txs: { open, bids: [{ slot, tx }], close, settle } }
 */
export function normalizeRecord(raw, index = 0) {
  if (!raw || typeof raw !== 'object') {
    return { key: `record-${index}`, valid: false, problems: ['Record is not an object'], raw };
  }
  const problems = [];
  const chainId = toInt(raw.chainId ?? BSC_TESTNET_CHAIN_ID);
  if (chainId !== BSC_TESTNET_CHAIN_ID) problems.push(`Unexpected chain ${raw.chainId}`);
  const winner = toInt(raw.winner);
  const validWinner = Number.isInteger(winner) && winner >= 0 && winner <= 3;
  if (!validWinner) problems.push('Winner slot is missing or out of range');
  const dealers = Array.isArray(raw.dealers) ? raw.dealers.slice(0, 3).map((a) => addr(a)) : [null, null, null];
  const txs = raw.txs && typeof raw.txs === 'object' ? raw.txs : {};
  const bids = Array.isArray(txs.bids)
    ? txs.bids.map((b) => ({ slot: toInt(b?.slot), hash: tx(b?.tx) })).filter((b) => Number.isInteger(b.slot))
    : [];
  const absent = Array.isArray(raw.absentSlots) ? raw.absentSlots.map(toInt).filter(Number.isInteger) : [];
  const steps = [
    { id: 'open', label: 'Opened', detail: 'Requester locked an encrypted cap', hash: tx(txs.open) },
    ...bids.map((b) => ({ id: `bid-${b.slot}`, label: `Sealed bid \u00B7 slot ${String(b.slot).padStart(2, '0')}`, detail: 'Encrypted ask and escrow', hash: b.hash })),
    { id: 'close', label: 'Closed', detail: 'Encrypted comparison produced the result handle', hash: tx(txs.close) },
    { id: 'settle', label: 'Settled', detail: validWinner && winner > 0 ? `Winning slot ${String(winner).padStart(2, '0')} published` : 'No fill published', hash: tx(txs.settle) },
  ];
  if (steps.some((s) => !s.hash)) problems.push('One or more transaction hashes failed validation and are not linked');
  const orderId = raw.orderId != null ? String(raw.orderId) : null;
  return {
    key: `${raw.contract ?? 'c'}-${orderId ?? index}`,
    valid: problems.length === 0,
    problems,
    scenario: typeof raw.scenario === 'string' ? raw.scenario.slice(0, 40) : null,
    chainId,
    contract: addr(raw.contract),
    orderId: orderId && /^\d{1,78}$/.test(orderId) ? orderId : null,
    merchant: addr(raw.merchant),
    dealers,
    winner: validWinner ? winner : null,
    outcome: validWinner ? (winner > 0 ? 'filled' : 'no-fill') : 'unknown',
    winningDealer: validWinner && winner > 0 ? dealers[winner - 1] ?? addr(raw.winningDealer) : null,
    absentSlots: absent,
    openedAt: toMs(raw.openedAt),
    bidDeadline: toMs(raw.bidDeadline),
    settledAt: toMs(raw.settledAt),
    settledBlock: toInt(raw.settledBlock),
    steps,
    raw,
  };
}

/** Deployment as published by chain.js getDeployment(). */
export function normalizeDeployment(d) {
  if (!d || typeof d !== 'object') return null;
  const txs = d.txs && typeof d.txs === 'object' ? d.txs : {};
  return {
    contracts: [
      { name: 'BlindFill RFQ', address: addr(d.blindFill), tx: tx(txs.blindFill) },
      { name: 'EURC demo test token', address: addr(d.eur), tx: tx(txs.eur) },
      { name: 'USDC demo test token', address: addr(d.usd), tx: tx(txs.usd) },
    ],
    deployer: addr(d.deployer),
    block: toInt(d.block),
    runtimeHash: typeof d.runtimeHash === 'string' && /^0x[0-9a-f]{64}$/i.test(d.runtimeHash) ? d.runtimeHash : null,
    compiler: typeof d.compiler === 'string' ? d.compiler.slice(0, 80) : null,
  };
}

/**
 * verifyEvidence() resolves { ok, checks: [{ label, ok }], error?, block?, unavailable? } and never throws.
 * `unavailable: true` means the chain could not be read (RPC down, timeout), which is not a mismatch.
 */
export function normalizeVerification(res) {
  if (res === true) return { state: 'verified', message: 'Every check passed against BSC testnet.', checks: [] };
  if (res === false) return { state: 'failed', message: 'The record did not match chain state.', checks: [] };
  if (!res || typeof res !== 'object') return { state: 'unknown', message: 'The adapter returned no verification detail.', checks: [] };
  const ok = res.ok ?? res.verified ?? null;
  const checks = Array.isArray(res.checks)
    ? res.checks.map((c) => ({ label: String(c?.label ?? 'Check').slice(0, 160), ok: c?.ok === true ? true : c?.ok === false ? false : null }))
    : [];
  const unavailable = res.unavailable === true;
  const state = unavailable ? 'unknown' : ok === true ? 'verified' : ok === false ? 'failed' : 'unknown';
  const detail = res.error ?? res.message;
  const message = state === 'verified'
    ? `${checks.length || 'All'} checks passed against BSC testnet${res.block ? ` at block ${res.block}` : ''}.`
    : unavailable
      ? `BSC testnet could not be read right now${detail ? ` (${String(detail).slice(0, 160)})` : ''}. This is not a mismatch. Retry in a moment.`
      : String(detail ?? (state === 'failed' ? 'Verification failed.' : 'Verification result unclear.')).slice(0, 240);
  return { state, message, checks };
}

export function classifyError(err) {
  const detail = String(err?.message ?? err ?? 'Unknown error').slice(0, 400);
  const code = String(err?.code ?? '');
  if (code === 'NOT_DEPLOYED' || /not\s+deployed|no deployment/i.test(detail)) {
    return { kind: 'not-deployed', title: 'Contracts not deployed yet', message: 'There is no published BlindFill deployment to read. Receipts appear here after deployment.', detail };
  }
  if (code === 'TIMEOUT' || /timed?\s?out/i.test(detail)) {
    return { kind: 'timeout', title: 'The network took too long', message: 'BSC testnet did not answer in time. Try again in a moment.', detail };
  }
  if (/network|fetch|rpc|socket|ECONN|ENOTFOUND|429|50[234]|rate limit/i.test(detail)) {
    return { kind: 'network', title: 'Network unreachable', message: 'Could not reach a BSC testnet RPC endpoint. Check your connection and retry.', detail };
  }
  if (/Failed to fetch dynamically imported module|Cannot find module|does not provide an export|Importing a module script failed/i.test(detail)) {
    return { kind: 'missing', title: 'Chain adapter unavailable', message: 'The onchain module could not be loaded in this build. Practice still works.', detail };
  }
  return { kind: 'unknown', title: 'Could not read evidence', message: 'The chain adapter returned an error.', detail };
}

export function withTimeout(promise, ms, label = 'Request') {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error(`${label} timed out after ${Math.round(ms / 1000)}s`), { code: 'TIMEOUT' })), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** Loads the live adapter. Kept as a dynamic import so Practice never pays for ethers or the FHE SDK. */
export async function loadAdapter() {
  const mod = await import('../chain.js');
  if (typeof mod.getEvidence !== 'function') {
    throw Object.assign(new Error('chain.js does not export getEvidence()'), { code: 'ADAPTER_SHAPE' });
  }
  return mod;
}
