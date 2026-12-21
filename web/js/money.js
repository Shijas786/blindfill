export const MAX_CENTS = 99999;

export const pad = (n, len = 4) => String(n).padStart(len, '0');

const PRICE_RE = /^(\d{0,3})(?:\.(\d{0,2}))?$/;

/** Parse a user-entered USD price into integer cents. Never uses floating point. */
export function parsePrice(input) {
  const s = String(input ?? '').trim().replace(/^\$\s*/, '');
  if (!s) return { ok: false, cents: null, error: 'Enter a price in dollars and cents.' };
  const m = PRICE_RE.exec(s);
  if (!m || (m[1] === '' && (m[2] ?? '') === '')) {
    if (/^\d*\.\d{3,}$/.test(s)) return { ok: false, cents: null, error: 'Use at most two decimal places (cents).' };
    if (/^\d{4,}(\.\d*)?$/.test(s)) return { ok: false, cents: null, error: 'The highest price is $999.99.' };
    if (/^-/.test(s)) return { ok: false, cents: null, error: 'Price must be above $0.00.' };
    return { ok: false, cents: null, error: 'Use digits and one decimal point, like 108.42.' };
  }
  const cents = Number(m[1] || '0') * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  if (cents <= 0) return { ok: false, cents: null, error: 'Price must be above $0.00.' };
  return { ok: true, cents, error: null };
}

export function formatPlain(cents) {
  const a = Math.abs(cents);
  return `${cents < 0 ? '-' : ''}${Math.floor(a / 100)}.${pad(a % 100, 2)}`;
}

/** $1,234.56 with a true minus sign; `sign` adds + or ± for deltas. */
export function formatUsd(cents, { sign = false } = {}) {
  const a = Math.abs(cents);
  const body = `$${Math.floor(a / 100).toLocaleString('en-US')}.${pad(a % 100, 2)}`;
  if (cents < 0) return `\u2212${body}`;
  if (!sign) return body;
  return cents > 0 ? `+${body}` : `\u00B1${body}`;
}

export const formatMeur = (cents) => `${formatPlain(cents)} mEUR`;

/** Price for 100.00 mEUR in cents -> USD per EUR with four decimals. */
export function formatRate(cents) {
  return `${Math.floor(cents / 10000)}.${pad(cents % 10000, 4)}`;
}

const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

function words(n) {
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : '');
  return `${ONES[Math.floor(n / 100)]} hundred${n % 100 ? ` ${words(n % 100)}` : ''}`;
}

/** Cheque-style readback: "One hundred eight and 50/100 test dollars". */
export function amountInWords(cents) {
  const w = words(Math.floor(cents / 100));
  return `${w[0].toUpperCase()}${w.slice(1)} and ${pad(cents % 100, 2)}/100 test dollars`;
}
