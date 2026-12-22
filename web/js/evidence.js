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

const tx = (hash) => (isTxHash(hash) ? hash.toLowerCase() : null);
const addr = (a) => (isAddress(a) ? a : null);

const STEPS = {
  submit: ['Submitted', 'Supplier sends an encrypted fingerprint, amount and highest fee'],
  confirm: ['Confirmed', 'Customer\u2019s encrypted copy is compared, then checked against every open pledge'],
  decide: ['Decided', 'Only yes or no is published, signed by Zama\u2019s KMS'],
  close: ['Quoted and closed', 'Three sealed fees, each backed by the full amount'],
  settle: ['Paid', 'Supplier paid, losing lenders refunded, in one transaction'],
  repay: ['Repaid', 'Customer pays the winning lender'],
  release: ['Released', 'Repayment proven, pledge removed'],
};
export const STEP_LABELS = Object.fromEntries(Object.entries(STEPS).map(([k, [label]]) => [k, label]));

/** Validates one record of web/evidence.json for display. */
export function normalizeRecord(raw, index = 0) {
  if (!raw || typeof raw !== 'object') return { key: `record-${index}`, valid: false, problems: ['Record is not an object'], raw };
  const problems = [];
  if (toInt(raw.chainId) !== BSC_TESTNET_CHAIN_ID) problems.push(`Unexpected chain ${raw.chainId}`);
  const funded = raw.outcome === 'funded';
  if (!funded && raw.outcome !== 'refused') problems.push('Outcome is missing');
  const winner = toInt(raw.winner);
  if (!Number.isInteger(winner) || (funded ? winner < 1 || winner > 3 : winner !== 0)) problems.push('Winner slot is out of range');
  const steps = Object.entries(STEPS)
    .filter(([id]) => funded || ['submit', 'confirm', 'decide'].includes(id))
    .map(([id, [label, detail]]) => ({ id, label, detail, hash: tx(raw.txs?.[id]) }));
  if (steps.some((s) => !s.hash)) problems.push('One or more transaction hashes failed validation and are not linked');
  const invoiceId = String(raw.invoiceId ?? '');
  if (!/^[1-9]\d{0,77}$/.test(invoiceId)) problems.push('Invalid invoice number');
  if (![raw.contract, raw.supplier, raw.customer].every(isAddress) || !Array.isArray(raw.lenders) ||
    raw.lenders.length !== 3 || !raw.lenders.every(isAddress)) problems.push('Invalid contract or party address');
  return {
    key: `${raw.contract}-${invoiceId || index}`,
    valid: problems.length === 0,
    problems,
    flow: ['honest', 'inflated', 'repledged'].includes(raw.flow) ? raw.flow : null,
    contract: addr(raw.contract),
    invoiceId: /^\d{1,78}$/.test(invoiceId) ? invoiceId : null,
    supplier: addr(raw.supplier),
    customer: addr(raw.customer),
    lenders: [0, 1, 2].map((i) => addr(raw.lenders?.[i])),
    outcome: funded ? 'funded' : raw.outcome === 'refused' ? 'refused' : 'unknown',
    winner: funded ? winner : 0,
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
      { name: 'BlindFill', address: addr(d.blindFill), tx: tx(txs.blindFill) },
      { name: 'Zama cUSDCMock', address: addr(d.usd), tx: tx(txs.usd) },
      { name: 'Test customer and lenders', address: addr(d.demoDesk), tx: tx(txs.demoDesk) },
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
    return { kind: 'missing', title: 'Chain adapter unavailable', message: 'The onchain module could not be loaded in this build.', detail };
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

/** Loads the live adapter. Kept as a dynamic import so the first paint never waits for ethers or the FHE SDK. */
export async function loadAdapter() {
  const mod = await import('../chain.js');
  if (typeof mod.getEvidence !== 'function') {
    throw Object.assign(new Error('chain.js does not export getEvidence()'), { code: 'ADAPTER_SHAPE' });
  }
  return mod;
}
