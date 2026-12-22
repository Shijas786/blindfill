import { h } from './dom.js';
import { explorerAddressUrl, explorerTxUrl, loadAdapter, normalizeVerification, shortHex, withTimeout } from './evidence.js';

function link(url, value, label, head, tail) {
  if (!url) return h('span', { class: 'unlinked', text: value ? 'Unvalidated, not linked' : '\u2014' });
  return h('a', { class: 'hash', href: url, target: '_blank', rel: 'noopener noreferrer', 'aria-label': `${label} ${value} on BscScan testnet (opens in a new tab)` },
    h('span', { text: shortHex(value, head, tail) }), h('span', { class: 'ext', 'aria-hidden': 'true', text: '\u2197' }));
}

export const txLink = (hash, label = 'Transaction') => link(explorerTxUrl(hash), hash, label, 6, 4);
export const addrLink = (address, label = 'Address') => link(explorerAddressUrl(address), address, label, 6, 4);
export const fact = (k, v) => h('div', { class: 'ev-fact' }, h('dt', { text: k }), h('dd', {}, v));

/** The verdict and the full list of checks from normalizeVerification(). */
export function verdictNodes(v) {
  const failed = v.checks.filter((c) => c.ok === false).length;
  const summary = v.state === 'verified' ? `All ${v.checks.length} checks passed` : v.state === 'failed' ? `${failed} of ${v.checks.length} checks failed` : 'Checks so far';
  return [
    h('p', { class: 'verdict' }, h('b', { text: v.state === 'verified' ? 'Verified' : v.state === 'failed' ? 'Failed' : 'Not confirmed' }), ` ${v.message}`),
    v.checks.length ? h('details', { class: 'checks-details', open: v.state !== 'verified' },
      h('summary', { text: summary }),
      h('ul', { class: 'checks' }, v.checks.map((c) => h('li', { class: c.ok ? 'ok' : 'bad' },
        h('span', { class: 'ck', 'aria-hidden': 'true', text: c.ok ? '\u2713' : '\u00D7' }),
        h('span', { class: 'sr-only', text: c.ok ? 'Passed: ' : 'Failed: ' }), c.label)))) : null,
  ].filter(Boolean);
}

/** Inline Verify on BSC button + live verdict for a single invoice record. */
export function createVerifyControl(record, load = loadAdapter, { label = 'Verify on BSC', className = 'desk-btn' } = {}) {
  const verdict = h('div', { 'aria-live': 'polite' });
  const verify = h('button', { class: className, type: 'button', text: label });
  async function check() {
    try {
      const chain = await load();
      const result = normalizeVerification(await withTimeout(chain.verifyEvidence(record), 90000, 'Verification'));
      verdict.replaceChildren(...verdictNodes(result));
      return result.state;
    } catch {
      verdict.textContent = 'Not confirmed. The verifier was unavailable. Try again.';
      return 'unknown';
    } finally {
      verify.disabled = false;
    }
  }
  let pending;
  const run = () => {
    if (verify.disabled) return pending;
    verify.disabled = true;
    verdict.textContent = 'Reading receipts and checking Zama signatures…';
    pending = check();
    return pending;
  };
  verify.onclick = run;
  return { button: verify, verdict, run };
}
