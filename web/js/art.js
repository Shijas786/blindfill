export const MARK = `<svg class="mark" viewBox="0 0 36 36" aria-hidden="true">
  <path fill="currentColor" d="M2 2h7v32H2z"/>
  <g class="m-slats" fill="#ff570e">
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
export const ENGRAVING = `<svg viewBox="-90 -90 180 180" fill="none" stroke="currentColor">
  <g stroke-width="1.1">
    <g class="rosette">${repeat(40, i => `<ellipse rx="45" ry="84" transform="rotate(${i*4.5})"/>`)}</g>
    <circle r="43" fill="white"/><circle r="38" stroke-dasharray="1 3" stroke-width="3"/>
    <g stroke-width="5" stroke-linecap="round">
      <path class="shackle" d="M-11-4v-7a11 11 0 0 1 22 0v7"/>
      <rect x="-16" y="-4" width="32" height="22" rx="4" fill="currentColor"/>
      <path d="M0 5v5" stroke="white"/>
    </g>
  </g>
</svg>`;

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
