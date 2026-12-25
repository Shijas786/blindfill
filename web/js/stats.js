// Live invoice totals for the dashboard, read straight from the BlindFill contract over public RPC.
// Plain JSON-RPC so the overview never waits for ethers or the FHE SDK.
import { CHAIN_HEX, RPC_URLS } from './network.js';

const INVOICE_COUNT = '0x1346f0c4';
const INVOICE = '0x3a86f049';
export const STAGE_NAMES = ['None', 'Submitted', 'Checking', 'Quoting', 'Closed', 'Funded', 'Repaying', 'Repaid', 'Refused', 'NoQuote', 'Expired', 'Released'];
const FUNDED = new Set(['Funded', 'Repaying', 'Repaid', 'Released']);
const OPEN = new Set(['Submitted', 'Checking', 'Quoting', 'Closed']);
/** Newest invoices read per refresh; totals beyond this are reported as partial. */
export const MAX_READ = 150;

export const stageGroup = (stage) => FUNDED.has(stage) ? 'funded' : stage === 'Refused' ? 'refused' : OPEN.has(stage) ? 'open' : 'closed';

async function batch(url, calls, fetcher) {
  const res = await fetcher(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(calls.map((params, id) => ({ jsonrpc: '2.0', id, ...params }))),
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) throw new Error(`RPC answered ${res.status}`);
  const answers = await res.json();
  if (!Array.isArray(answers) || answers.length !== calls.length) throw new Error('Unexpected RPC answer');
  const byId = new Map(answers.map((a) => [a.id, a]));
  return calls.map((_, id) => {
    const a = byId.get(id);
    if (typeof a?.result !== 'string') throw new Error(a?.error?.message ?? 'Missing RPC result');
    return a.result;
  });
}

const call = (to, data) => ({ method: 'eth_call', params: [{ to, data }, 'latest'] });
const word = (hex, i) => hex.slice(2 + i * 64, 66 + i * 64);
const addressWord = (hex, i) => `0x${word(hex, i).slice(-40)}`;

export function invoiceWalletRole(invoice, address) {
  if (!address) return 'Connect to see your role';
  const matches = (party) => party.toLowerCase() === address.toLowerCase();
  if (matches(invoice.supplier)) return 'Supplier';
  if (matches(invoice.customer)) return 'Customer';
  const slot = invoice.lenders.findIndex(matches) + 1;
  return slot ? `Lender ${slot}` : 'Open to check auditor access';
}

/**
 * Reads how many invoices the contract holds and the public stage and parties of the newest ones.
 */
export async function readDeskStats(contract, { rpc = RPC_URLS, fetcher = (...a) => fetch(...a) } = {}) {
  let failure;
  for (const url of rpc) {
    try {
      const [chain, count] = await batch(url, [{ method: 'eth_chainId', params: [] }, call(contract, INVOICE_COUNT)], fetcher);
      if (chain.toLowerCase() !== CHAIN_HEX) throw new Error('RPC is not BSC testnet (97).');
      const total = Number(BigInt(count));
      const first = Math.max(1, total - MAX_READ + 1);
      const ids = Array.from({ length: total - first + 1 }, (_, i) => total - i);
      const invoices = [];
      for (let i = 0; i < ids.length; i += 50) {
        const chunk = ids.slice(i, i + 50);
        const raw = await batch(url, chunk.map((id) => call(contract, INVOICE + id.toString(16).padStart(64, '0'))), fetcher);
        raw.forEach((hex, j) => {
          if (!/^0x[0-9a-f]{1600}$/i.test(hex)) throw new Error('Unexpected invoice response');
          invoices.push({
            invoiceId: String(chunk[j]),
            supplier: addressWord(hex, 0),
            customer: addressWord(hex, 1),
            stage: STAGE_NAMES[Number.parseInt(word(hex, 2), 16)] ?? 'None',
            winner: Number.parseInt(word(hex, 4), 16) || 0,
            lenders: [9, 10, 11].map((slot) => addressWord(hex, slot)),
          });
        });
      }
      const tally = { funded: 0, refused: 0, open: 0, closed: 0 };
      for (const v of invoices) tally[stageGroup(v.stage)]++;
      return { total, ...tally, partial: first > 1, invoices };
    } catch (error) {
      failure = error;
    }
  }
  throw failure ?? new Error('No BSC testnet RPC configured.');
}
