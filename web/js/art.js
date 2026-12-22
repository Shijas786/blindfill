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
  muted: '<path d="M11 4 6 9H2v6h4l5 5zM16 10l5 5m-5 0 5-5"/>',
  audio: '<path d="M11 4 6 9H2v6h4l5 5zM15 9q3 3 0 6m3-9q6 6 0 12"/>',
  honest: '<path d="M4 3h12l3 3v4M4 3v18h6M8 8h6m-6 4h2"/><circle cx="16.5" cy="16.5" r="5.5"/><path d="m14.5 16.5 1.5 1.6 2.8-3.2"/>',
  inflated: '<path d="m3 16 6-6 4 4 8-9m-7 0h7v7M3 20h18"/>',
  repledged: '<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M5 16Q3 16 3 14V5q0-2 2-2h9q2 0 2 2"/>',
};
export const icon = (name) => `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">${icons[name]}</svg>`;

// Security-print linework generated locally, not a proof or a token.
const repeat = (n, draw) => Array.from({length:n}, (_,i) => draw(i)).join('');
export const COURIER = `<svg viewBox="0 0 278 176" aria-hidden="true" fill="currentColor">
  <g fill="none" stroke="currentColor" stroke-linecap="round">
    <path d="M2 131c54 20 95-30 62-32-32-2-25 65 52 32" stroke-width="1.6" stroke-dasharray="4 5"/>
    ${repeat(6,i=>`<path d="M${63+i*9} ${78+i*5}l${48-i*4} -7"/>`)}
    <path d="M132 47l-9-11m18 7-4-14m77 39 12-9m-8 16 17-4" stroke-width="2"/>
  </g>
  <path d="M151 81C172 30 207 39 250 5q-2 12-20 25l9-1q-2 9-28 18l13-2q-8 9-25 13l9 1-32 32z"/>
  <g stroke="var(--sheet)" fill="none">
    ${repeat(6,i=>`<path d="M${161+i*4} 75Q${173+i*4} ${49+i} ${237-i*8} ${19+i*7}"/>`)}
  </g>
  <path d="M187 72q17-12 30 11l15 6-21 2c-5 24-43 44-84 23Q100 108 60 119q28-20 54-20L73 81q31 0 62 11z"/>
  <path fill="var(--sheet)" d="M123 109c30-3 51 9 70-14 4 2 11 0 17-5-19 29-42 34-87 19z"/>
  <circle cx="204" cy="80" r="4" fill="var(--sheet)"/><circle cx="205" cy="80" r="2"/>
  <g stroke="var(--sheet)" fill="none">
    <path d="M211 87l12 1M124 105q-8-5-36-1m42 4q-18-3-51 4M88 86l35 14"/>
    ${repeat(7,i=>`<path d="M${148+i*5} ${104-i*1.4}l4 6"/>`)}
  </g>
  <path d="M183 89C167 54 111 51 55 4q0 16 28 38L62 31q6 15 35 32L76 55q13 17 37 24l-13-1q7 11 53 17z" stroke="var(--sheet)" stroke-width="2"/>
  <g fill="none" stroke="var(--sheet)" stroke-width="1.4">
    <path d="M65 18q19 24 78 47M74 43q33 24 69 29M89 64q28 15 54 15M112 83l33 4"/>
    ${repeat(5,i=>`<path d="M${126+i*8} ${58+i*5}q9 8 ${-2+i} 10q12 6 2 10q7 4 1 8"/>`)}
  </g>
  <g transform="translate(224 88) rotate(24)" stroke="currentColor" stroke-width="2.8" stroke-linejoin="round">
    <path fill="var(--sheet)" d="M0 0h54v35H0z"/><path d="M0 0l27 22L54 0M1 34l18-18m16 0 18 18" fill="none"/>
    <circle cx="27" cy="21" r="5" fill="var(--gold)" stroke-width="1.4"/>
  </g>
  <path d="M43 19q0 11 10 12-10 1-10 13-1-12-11-13 10 0 11-12m144 107q0 13 11 14-10 1-11 15-1-14-12-15 11-1 12-14M32 65q0 9 8 9-8 0-8 9-1-9-9-9 8 0 9-9"/>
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
