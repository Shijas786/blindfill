export const MARK = `<svg class="mark" viewBox="0 0 36 36" aria-hidden="true">
  <path fill="currentColor" d="M0 2h9v32H0v-2l3-1V5L0 4z"/>
  <g class="m-slats" fill="#6d359e">
    <path d="M11 2h10q7 0 10 6H11z"/><path d="M11 10h20q0 4-4 6H11z"/>
    <path d="M11 18h16q5 1 6 6H11z"/><path d="M11 26h22q-2 8-12 8H11z"/>
  </g>
</svg>`;

const icons = {
  arrow: '<path d="M4 12h16m-7-7 7 7-7 7"/>',
  cross: '<path d="M6 6l12 12M6 18 18 6"/>',
  play: '<path d="M6 4.5v15L19 12z" fill="currentColor"/>',
  replay: '<path d="M3 4v6h6M3 10a9 9 0 1 1 2.5 8"/>',
  wallet: '<path d="M20 8H5a2 2 0 0 1 0-4h12v4M3 6v12a2 2 0 0 0 2 2h15V8M20 12h-6v4h6"/>',
  file: '<path d="M5 2h9l5 5v15H5zM14 2v6h5M9 12h6M9 16h4"/>',
  shield: '<path d="m12 2 8 3v6c0 5-3 8-8 11-5-3-8-6-8-11V5zM9 12l2 2 4-5"/>',
  check: '<path d="m5 12 5 5L19 7"/>',
  globe: '<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>',
  user: '<circle cx="12" cy="7.5" r="4"/><path d="M4 21a8 7 0 0 1 16 0"/>',
  honest: '<path d="M4 3h12l3 3v4M4 3v18h6M8 8h6m-6 4h2"/><circle cx="16.5" cy="16.5" r="5.5"/><path d="m14.5 16.5 1.5 1.6 2.8-3.2"/>',
  inflated: '<path d="m3 16 6-6 4 4 8-9m-7 0h7v7M3 20h18"/>',
  repledged: '<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M5 16Q3 16 3 14V5q0-2 2-2h9q2 0 2 2"/>',
};
export const icon = (name) => `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">${icons[name]}</svg>`;

// Security-print linework generated locally, not a proof or a token.
const repeat = (n, draw) => Array.from({length:n}, (_,i) => draw(i)).join('');
const wax = `<path fill="currentColor" stroke="none" d="M-6-16q6-5 12 0 10 0 10 9 6 6 1 12 0 9-10 11-6 6-13 1-10 0-11-11-5-6 1-12 0-9 10-10Z"/>
  <circle r="13.5" stroke="var(--gold)" stroke-width="1.5"/>`;

const sealedBid = (x, tilt) => `<g transform="translate(${x} 96) rotate(${tilt})">
  <rect x="-51" y="-32" width="104" height="70" rx="3" fill="currentColor"/>
  <rect x="-52" y="-35" width="104" height="70" rx="3" fill="var(--tint)"/>
  <path d="M-51 34L0-8l51 42" fill="var(--sheet)"/>
  <path d="M-50-33 0 14l50-47" fill="var(--sheet)"/>
  <path d="M-43-33 0 6l43-39" stroke-width="1.4" stroke-dasharray="3 4"/>
  ${repeat(6, i => `<path stroke-width="1.3" d="M${-42+i*6} 31l11-9m${62-i*6} 0 11 9"/>`)}
  <g transform="translate(0 7) scale(.91)">
    ${wax}
    <path d="M-5-2v-3a5 5 0 0 1 10 0v3" stroke="var(--sheet)"/>
    <rect x="-7" y="-2" width="14" height="10" rx="2" stroke="none" fill="var(--sheet)"/>
  </g>
</g>`;

export const SEALED_BIDS = `<svg viewBox="0 0 300 190" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linejoin="round" stroke-linecap="round">
  ${sealedBid(65, -17)}
  ${sealedBid(235, 17)}
  <path d="M88 100l56-46q6-5 12 0l56 46v74H88Z" fill="currentColor"/>
  <g class="winning-slip">
    <g transform="rotate(-5 150 92)">
      <path d="M101 14h80l17 17v115h-97Z" fill="var(--sheet)"/>
      <path d="M181 14v17h17Z" fill="var(--gold)"/>
      <path d="M112 27h31m-31 8h54m-54 10h75m-75 47h43m16 0h16m-75 10h43m16 0h16m-75 10h75" stroke-width="2.4"/>
      <g transform="rotate(-4 150 67)">
        <rect x="110" y="50" width="79" height="34" rx="1" fill="var(--sheet)"/>
        <path d="M119 76V58h7a5.5 5.5 0 0 1 0 11h-7m16 7 7-18 7 18m-11-6h8m9-12h8m-4 0v18m-4 0h8m7 0V58h3a9 9 0 0 1 0 18Z" stroke-width="4.3"/>
      </g>
    </g>
  </g>
  <path d="M88 100l62 46 62-46v78H88Z" fill="var(--gold)"/>
  <path d="M88 178l62-44 62 44" fill="var(--gold)"/>
  <path d="M89 179h123v-78" stroke-width="5"/>
  ${repeat(6, i => `<path d="M94 ${113+i*5}l${8+i*4} ${6+i*3}M206 ${113+i*5}l-${8+i*4} ${6+i*3}" stroke-width="1.4"/>`)}
  <g transform="translate(150 142) scale(1.24)">
    ${wax}
    <path d="M-7 0l5 5 10-11" stroke="var(--sheet)" stroke-width="4"/>
  </g>
  <path d="M78 40 62 28m23 5-7-18m131 13 9-18m-1 26 18-11M56 164h19m151 0h22m-178 13h6m148 0h9"/>
  <path fill="var(--gold)" stroke-width="2" d="M35 28q1 15 12 15-11 1-12 15-1-14-12-15 11-1 12-15m227 1q1 16 13 17-12 1-13 16-1-15-13-16 12-1 13-17"/>
</svg>`;

export const ARCHIVE = `<svg viewBox="0 0 280 180" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true">
  <path d="M20 158h236M50 165h43m14 0h101M39 151 21 43h63l15 14h112l17 94" fill="var(--gold)"/>
  <g transform="rotate(-10 100 80)">
    <rect x="48" y="21" width="117" height="120" fill="var(--sheet)"/>
    <path d="M59 32h46m-46 7h65m-65 13h94m-94 7h94m-94 7h94"/>
  </g>
  <g transform="rotate(9 170 80)">
    <rect x="103" y="11" width="105" height="105" fill="var(--sheet)"/>
    <path d="M112 23h22m-22 7h40m-40 7h28m-28 13h83m-83 7h83m-83 7h83"/>
    <circle cx="182" cy="31" r="14" fill="var(--tint)"/><path d="M175 31l5 5 9-10" stroke-width="3"/>
  </g>
  <path fill="var(--tint)" d="M39 151l20-74h189l-19 74z"/>
  ${repeat(14,i=>`<path d="M${41+i*2} 149l${i*3} -${i*3}" stroke-width="1"/>`)}
  <path d="M107 95h80l-6 22h-80z" fill="var(--sheet)"/><path d="M117 106h54"/>
  <path fill="currentColor" stroke="none" d="M237 18q0 18 16 18-16 0-16 18 0-18-16-18 16 0 16-18m21 23q0 10 9 10-9 0-9 10 0-10-9-10 9 0 9-10"/>
</svg>`;

export const ENGRAVING = `<svg viewBox="0 0 440 80" fill="none" stroke="currentColor" stroke-width=".6" preserveAspectRatio="none">
  ${repeat(28,i=>`<path d="M0 ${5+i*2.4}Q55 ${120-i*4} 110 40T220 40T330 40T440 40"/>`)}
</svg>`;

export function stamp(funded) {
  const label = funded ? 'FUNDED' : 'REFUSED';
  return `<svg viewBox="-84 -84 168 168" fill="none" stroke="currentColor" role="img" aria-label="${funded ? 'Funded and repaid' : 'Refused'}">
    ${funded ? `<circle r="74" stroke-width="3"/><circle r="69"/><circle r="63" stroke-width="6" stroke-dasharray="1.5 3"/>
      <circle r="54" stroke-width="1.5"/><path stroke-width="6" d="M-13-34l9 8 16-17"/>
      <path d="M-38-30l7-4m-3 10 8-3m64-3-7-4m3 10-8-3" stroke-width="2"/>`
    : `<path stroke-width="4" d="M-73-32l41-41h64l41 41v64L32 73h-64l-41-41z"/>
      <path stroke-width="2" d="M-66-29l37-37h58l37 37v58L29 66h-58l-37-37z"/>
      <path d="M-11-50l22 22m0-22-22 22" stroke-width="6"/>`}
    <path stroke-width="2" fill="var(--sheet)" d="M-80-19H80v38H-80z"/>
    <g fill="currentColor" stroke="none" font-family="var(--mono)" text-anchor="middle" font-weight="850">
      <text font-size="30" y="10" textLength="142" lengthAdjust="spacingAndGlyphs">${label}</text>
      <text font-size="12" letter-spacing="1" y="38">${funded ? 'REPAID' : 'NO LOAN'}</text>
    </g>
    <path stroke-width="2" d="M-22 44h44"/>
  </svg>`;
}

export function hashBars(tx) {
  const bits = [...tx.slice(2, 34)].map(c => parseInt(c,16).toString(2).padStart(4,'0')).join('');
  return `<svg viewBox="0 0 128 24" preserveAspectRatio="none" fill="currentColor">${repeat(bits.length,
    i => bits[i] === '1' ? `<rect x="${i}" width="1" height="24"/>` : '')}</svg>`;
}

export function lockSVG() {
  return `<svg class="lock" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    <path class="shackle" d="M8 11.5V8.4a4 4 0 0 1 8 0v3.1" fill="none" stroke="currentColor" stroke-width="2.2"/>
    <rect x="5" y="11" width="14" height="10" rx="2" fill="currentColor"/>
    <rect class="keyslit" x="11" y="14" width="2" height="4" rx="1"/>
  </svg>`;
}

const frame = (inner) => `<svg class="step-svg" viewBox="0 0 320 180" aria-hidden="true" focusable="false">${inner}</svg>`;
const bars = (x, y, w, n, cls, h = 12, gap = 4) =>
  Array.from({ length: n }, (_, i) => `<rect class="${cls}" style="--i:${i}" x="${x}" y="${y + i * (h + gap)}" width="${w}" height="${h}" rx="2"/>`).join('');

/** Drawings for the three "how it works" steps. */
export const STEP_ART = {
  match: frame(`${bars(24, 34, 112, 7, 'a-slat')}${bars(184, 34, 112, 7, 'a-slat')}
    <path class="a-line" d="M136 90h48"/><circle class="a-lit" cx="160" cy="90" r="20"/><path class="a-tick" d="M151 90.5l6.5 6.5 12-13"/>`),
  check: frame(`${[0, 1, 2, 3, 4, 5, 6, 7].map((i) => {
    const x = 24 + (i % 4) * 70; const y = 30 + Math.floor(i / 4) * 66;
    return `<g class="a-cell" style="--i:${i}"><rect class="${i === 5 ? 'a-stop' : 'a-ghost'}" x="${x}" y="${y}" width="58" height="52" rx="4"/>${bars(x + 8, y + 9, 42, 3, i === 5 ? 'a-onstop' : 'a-slat', 8, 5)}</g>`;
  }).join('')}<rect class="a-scan" x="20" y="22" width="4" height="136" rx="2"/>`),
  compete: frame(`${[70, 104, 44].map((h, i) => {
    const x = 34 + i * 92; const n = Math.round(h / 14);
    return `${bars(x, 146 - n * 14, 68, n, i === 2 ? 'a-lit' : 'a-slat', 11, 3)}`;
  }).join('')}<path class="a-line" d="M20 152h280"/><path class="a-tick" d="M242 84l8 8 14-16"/>`),
};
