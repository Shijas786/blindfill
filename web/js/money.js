/** Onchain amounts are bigint token units with six decimals; one cent is 10,000 units. */
const UNITS_PER_CENT = 10_000n;
const AMOUNT_RE = /^(\d{1,9})(?:\.(\d{0,2}))?$/;

export const pad = (n, len = 2) => String(n).padStart(len, '0');

/** Parse a user-entered amount, such as 25,000 or 27,500.50, into token units. */
export function parseAmount(input, { allowZero = false } = {}) {
  const raw = String(input ?? '').trim().replace(/^\$\s*/, '');
  const s = /^\d{1,3}(,\d{3})+(\.\d*)?$/.test(raw) ? raw.replace(/,/g, '') : raw;
  if (!s) return { ok: false, units: null, error: 'Enter an amount.' };
  const m = AMOUNT_RE.exec(s);
  if (!m) return { ok: false, units: null, error: 'Use digits and at most two decimal places, like 25,000 or 27,500.50.' };
  const units = (BigInt(m[1]) * 100n + BigInt((m[2] ?? '').padEnd(2, '0'))) * UNITS_PER_CENT;
  if (units <= 0n && !(allowZero && units === 0n)) return { ok: false, units: null, error: 'The amount must be above zero.' };
  return { ok: true, units, error: null };
}

/** $27,193.48 from token units, rounded to the nearest cent for the demo. */
export function formatUsd(units) {
  const cents = (BigInt(units) + UNITS_PER_CENT / 2n) / UNITS_PER_CENT;
  return `$${(cents / 100n).toLocaleString('en-US')}.${pad(cents % 100n)}`;
}

/** 1.36% of `whole`, two decimals. */
export function formatShare(part, whole) {
  const base = BigInt(whole);
  const bps = base ? (BigInt(part) * 10_000n + base / 2n) / base : 0n;
  return `${bps / 100n}.${pad(bps % 100n)}%`;
}
