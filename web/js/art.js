import { formatUsd, pad } from './money.js';
import { fnv1a } from './auction.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** The BlindFill mark: a B built from a folded stem and six blind slats. */
export const MARK = `<svg class="mark" viewBox="0 0 32 32" aria-hidden="true" focusable="false">
  <path class="m-ink" d="M5 4h3.4L11 6.6V28H5z"/>
  <path class="m-fold" d="M8.4 4H11v2.6z"/>
  <g class="m-slats">
    <rect x="12.4" y="4" width="10.4" height="3" rx="1.5"/>
    <rect x="12.4" y="8.2" width="13" height="3" rx="1.5"/>
    <rect x="12.4" y="12.4" width="10.4" height="3" rx="1.5"/>
    <rect x="12.4" y="16.6" width="12" height="3" rx="1.5"/>
    <rect x="12.4" y="20.8" width="15" height="3" rx="1.5"/>
    <rect x="12.4" y="25" width="12" height="3" rx="1.5"/>
  </g>
</svg>`;

export function lockSVG() {
  return `<svg class="lock" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    <path class="shackle" d="M8 11.5V8.4a4 4 0 0 1 8 0v3.1" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square"/>
    <rect x="5.2" y="11.2" width="13.6" height="9.6" rx="1.2" fill="currentColor"/>
    <rect class="keyslit" x="11.1" y="13.9" width="1.8" height="4.2" rx=".4"/>
  </svg>`;
}

const slats = (n) => Array.from({ length: n }, (_, i) => `<i style="--i:${i}"></i>`).join('');

/** A sealed quote envelope. Sealed lots carry no price in the markup at all. */
export function envelopeHTML(lot) {
  const open = lot.visible;
  const n = pad(lot.slot, 2);
  const status = open ? (lot.funded ? 'Funded' : 'Unfunded') : 'Sealed';
  const price = open ? formatUsd(lot.priceCents) : '';
  const label = open
    ? `Slot ${n}, ${lot.dealer}, public quote ${price}${lot.funded ? '' : ', escrow not funded'}`
    : `Slot ${n}, ${lot.dealer}, quote sealed`;
  return `<article class="env ${open ? 'is-open' : 'is-sealed'}${open && !lot.funded ? ' is-unfunded' : ''}" role="img" aria-label="${esc(label)}" data-label="${esc(label)}">
    <div class="env-body">
      <div class="env-weave"></div>
      <svg class="env-folds" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path d="M0 100 L50 64 L100 100"/><path d="M0 0 L50 46 L100 0"/></svg>
      <div class="env-window"><span class="env-price">${esc(price)}</span><div class="slats">${slats(7)}</div></div>
      <div class="env-bottom"><strong>${esc(lot.dealer)}</strong><span class="serial">${esc(lot.serial)}</span></div>
    </div>
    <div class="env-flap-wrap" aria-hidden="true"><div class="env-flap"></div></div>
    <div class="env-top" aria-hidden="true"><span>Slot ${n}</span><span>${status}</span></div>
    ${open ? '' : `<div class="env-seal" aria-hidden="true">${lockSVG()}</div>`}
    <div class="stamp" aria-hidden="true"><span>Filled</span></div>
  </article>`;
}

export function ticketSlats(n = 11) {
  return slats(n);
}

/** Deterministic slit barcode for an order id. Decorative. */
export function barcodeSVG(seed) {
  let h = fnv1a(seed);
  const bars = [];
  let x = 0;
  for (let i = 0; i < 46; i++) {
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
    const w = 1 + (h % 3);
    const gap = 1 + ((h >>> 5) % 3);
    bars.push(`<rect x="${x}" y="0" width="${w}" height="${(h >>> 9) % 5 === 0 ? 30 : 26}"/>`);
    x += w + gap;
  }
  return `<svg viewBox="0 0 ${x} 30" preserveAspectRatio="none" aria-hidden="true" focusable="false">${bars.join('')}</svg>`;
}

/** Small window illustrations for the three visibility tiers. */
export function tierArt(kind) {
  const rows = Array.from({ length: 6 }, (_, i) => i);
  const slat = (i) => {
    const y = 8 + i * 6;
    if (kind === 'public') return `<rect x="8" y="${y}" width="64" height="1" class="t-ink"/>`;
    if (kind === 'practice') return `<rect x="8" y="${y}" width="64" height="${i % 2 ? 4.4 : 2.6}" class="t-co"/>`;
    return `<rect x="8" y="${y}" width="64" height="5.2" class="t-co"/>`;
  };
  const face = kind === 'public' ? '<text x="40" y="29" class="t-num">108.42</text>' : '';
  const lock = kind === 'zama'
    ? '<g class="t-lock" transform="translate(65 30)"><circle r="9"/><path d="M-3 -1v-2.4a3 3 0 0 1 6 0V-1" fill="none" stroke-width="1.6"/><rect x="-4.6" y="-1" width="9.2" height="6.6" rx=".8"/></g>'
    : '';
  return `<svg class="tier-art" viewBox="0 0 80 52" aria-hidden="true" focusable="false">
    <rect x="4" y="4" width="72" height="44" rx="2" class="t-frame"/>${face}${rows.map(slat).join('')}${lock}
  </svg>`;
}

export const EMPTY_ART = `<svg class="empty-art" viewBox="0 0 160 120" aria-hidden="true" focusable="false">
  <rect x="20" y="14" width="120" height="92" rx="3" class="e-frame"/>
  <path d="M20 14 L80 52 L140 14" class="e-line"/>
  <path d="M20 106 L72 70 M140 106 L88 70" class="e-line"/>
  ${Array.from({ length: 5 }, (_, i) => `<rect x="44" y="${64 + i * 6}" width="72" height="2" class="e-slat"/>`).join('')}
  <circle cx="80" cy="52" r="9" class="e-seal"/>
</svg>`;
