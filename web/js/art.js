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

export const HANDOFF = `<svg viewBox="0 0 540 340" aria-hidden="true" fill="var(--wash)" stroke="currentColor" stroke-width="3.4" stroke-linejoin="round" stroke-linecap="round">
  <g transform="translate(8 6) rotate(-4 260 172)">
    <path d="M123 181C132 150 139 118 168 106L238 75C256 65 282 71 312 69Q345 66 379 42L449 152C408 157 372 180 353 198C339 210 331 218 312 221Q284 243 249 241L164 204Z" fill="currentColor"/>
    <path d="M430 157C388 163 361 194 349 203C341 210 333 212 325 212C315 217 304 224 299 222L286 201L331 145L412 119Z"/>
    <g stroke-width="1.7" fill="none">
      ${repeat(18, i=>`<path d="M${321+i*3} ${164-i*.9}q-4 12 ${-22+i*1.42} ${42-i*1.35}"/>`)}
      ${repeat(9,i=>`<path d="M${302+i*5} ${190+i*.7}l17 13"/>`)}
    </g>
    <path d="M320 176C319 199 312 219 293 228L268 243C239 257 224 249 217 238Q209 228 220 219L260 184Z"/>
    <path d="M274 202Q276 225 260 236L232 254Q211 266 180 248Q171 243 179 226L230 187Z"/>
    <path d="M300 192q25 7 25 21-5 10-29 17-7 2-13-2M264 214q11 10 11 22"/>
    <g fill="none" stroke-width="1.75">
      ${repeat(14,i=>`<path d="M${302-i*4} ${195+i*1.65}q-6 14 ${-9+i*.44} ${24+i*.5}"/>`)}
      ${repeat(8,i=>`<path d="M${285-i*4} ${211+i*2}l${10-i*.8} 12"/>`)}
      <path d="M277 233q-6-1-10-9m14 5-10-11M297 219q11-5 18-14m-23 12q7-3 13-10M321 210q8-13 16-26m-4 22 15-21"/>
    </g>
    <path d="M381 44C335 73 312 70 267 70Q248 68 227 81L166 105Q155 109 143 125L102 175Q90 190 103 199C114 207 129 202 142 189Q161 175 180 150Q202 147 219 141Q264 160 299 170C333 184 379 164 405 150"/>
    <g fill="none" stroke-width="1.8">
      ${repeat(16,i=>`<path d="M${103+4*i} ${174-4.2*i}q15 0 ${20+1.2*i} ${20-i*.17}"/>`)}
      ${repeat(14,i=>`<path d="M${161+i*4.5} ${143-i*1.6}q4-13 ${16+i*.9} ${-18-i*.8}"/>`)}
      ${repeat(16,i=>`<path d="M${163+i*5} ${110-2*i}q${10-i*.4} ${1+i*.13} ${16-i*.65} ${14+i*.1}"/>`)}
      <path d="M111 176C125 161 139 138 155 129M147 142q14-15 28-11m-23 8q8-4 19-4m-17 7q10-4 20-2M178 144q16-14 42-18M171 146q26-20 48-24m4-37 14 6m-20-3q7 0 14 6"/>
    </g>
    <path fill="currentColor" stroke="none" d="M116 196Q167 134 194 132L229 121L221 149L151 205Z"/>
    <g transform="rotate(-17 154 214)">
      <path d="M19 169Q87 177 216 156L229 255Q116 276 10 269Z" fill="var(--gold)"/>
      <path d="M27 177Q103 182 209 164L221 248Q119 266 18 262Z" fill="none" stroke-width="1.9"/>
      <g stroke-width="1.2" fill="none">
        ${repeat(11,i=>`<path d="M${29+i*.9} ${180+i*7}Q76 ${180+4*i} 116 ${221+2*i}T209 ${202+4*i}"/>`)}
        ${repeat(18,i=>`<ellipse cx="82" cy="221" rx="14" ry="33" transform="rotate(${i*10} 82 221)"/>`)}
      </g>
      <circle cx="82" cy="221" r="18" fill="var(--gold)" stroke-width="2"/>
      <path d="M75 211v20m5-20h5q6 0 6 4H80Zm0 7h11q-2 4-6 4h-5Zm0 7h7q5 0 5 4H80Z" stroke-width="2"/>
      <path d="M127 231l45-5m-44 11 57-6" stroke-width="2"/>
      <path d="M142 174Q125 201 141 210Q159 220 190 212L218 206L215 164Z" fill="currentColor" opacity=".35" stroke="none"/>
    </g>
    <path d="M386 41Q352 62 325 67Q310 71 276 70Q253 69 244 77Q224 101 209 123Q198 136 168 153Q141 168 140 181Q136 202 165 207C185 211 214 199 238 183Q258 170 279 170C309 174 333 181 366 164Q392 150 416 147" stroke-width="3.8"/>
    <path fill="currentColor" stroke="none" d="M152 201Q175 208 195 197Q234 170 245 166Q264 157 295 161Q359 164 389 140L421 144L353 172Q329 185 285 170Q253 164 214 197Q178 219 152 201"/>
    <g fill="none" stroke-width="1.6">
      ${repeat(22,i=>`<path d="M${166+i*4} ${204-i*1.9}q${25-i*.9} -7 ${32-i*.8} ${-24-i*1.4}"/>`)}
      ${repeat(26,i=>`<path d="M${255+4*i} ${167+Math.sin(i*.17)*6}q${13+i*.4} ${-13+i*.4} ${18-i*.3} ${-38-14*Math.cos(.31*i)}"/>`)}
      ${repeat(14,i=>`<path d="M${285+4*i} ${159-i*.4}q26 ${-2-i*.35} 44 ${-19-i*.44}"/>`)}
      ${repeat(12,i=>`<path d="M${344+4*i} ${159-i*1.6}q8-9 11-${35+i*3}"/>`)}
      ${repeat(8,i=>`<path d="M${209+i*4.5} ${124-i*5.8}q7-3 ${21-i} ${3-i*.55}"/>`)}
      ${repeat(10,i=>`<path d="M${251+i*6} ${77-i*.38}q${9-i*.5} 3 ${17-i*.9} ${14-i*.5}"/>`)}
      <path d="M251 95q32 11 66-3m-49 7q18 6 37 1m-47 8q23 7 34 4m30-29q23 0 54-26M240 104q-3 11 7 22m-12-15q0 9 6 17m-33 7q17-1 21 20m-25-17q17 3 17 17m-21-13q11 1 13 11M187 152q2 11 9 14m-5-17q0 6 8 12m-4-14q6 0 9 10M159 194q18 5 32-7"/>
      <path d="M149 174q8-10 27-16 10-1 14 13-2 8-20 16-18 5-23-3-2-5 2-10Z" fill="var(--sheet)" stroke-width="2.2"/>
      <path d="M154 173q-5 10 6 13m-2-15q-4 4-1 9m24-16q7 2 5 8m-18 11 13-7m-1 6-13 7"/>
    </g>
    <path d="M362 47 409 23Q453 51 463 144L407 167Q400 94 362 47Z" fill="var(--sheet)"/>
    <path d="M369 50Q398 83 413 160m-44-116q37 39 50 115" fill="none" stroke-width="1.75"/>
    <g stroke-width="1.35">
      ${repeat(13,i=>`<path d="M${382+2.6*i} ${47+8.6*i}l${18+1.6*i}-${8+1.3*i}"/>`)}
    </g>
    <ellipse cx="423" cy="126" rx="6" ry="9" fill="currentColor" transform="rotate(-18 423 126)"/>
    <path d="M399 27 486 1 524 116 439 155Q430 67 399 27" fill="currentColor" stroke="none"/>
    <g stroke="var(--wash)" fill="none" stroke-width="1.7">
      ${repeat(21,i=>`<path d="M${404+i*1.7} ${29+5.7*i}l${68-i*1.1} -${23-i*.18}"/>`)}
      <path d="M410 28Q446 82 446 146" stroke-width="2"/>
    </g>
    <path stroke="none" fill="var(--wash)" d="M472 3l51-20 32 144-56 10Q482 50 472 3"/>
    <g stroke-width="2.6">${repeat(26,i=>`<path d="M${453+1.52*i} ${19+i*4.15}l${30+8*Math.sin(i*2.85)} -12"/>`)}</g>
  </g>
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
