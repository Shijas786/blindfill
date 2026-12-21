import { $, $$ } from './dom.js';
import { MARK, tierArt } from './art.js';
import { sound } from './sound.js';
import { initPractice } from './practice.js';
import { initReceipts } from './receipts.js';

for (const slot of $$('[data-mark]')) slot.innerHTML = MARK;
for (const slot of $$('[data-tier-art]')) slot.innerHTML = tierArt(slot.dataset.tierArt);

initPractice();
const receipts = initReceipts();

const TITLES = {
  practice: 'BlindFill \u2014 Can you beat a price you can\u2019t see?',
  receipts: 'Onchain receipts \u2014 BlindFill',
};
let current = null;

function resolveRoute() {
  const hash = location.hash;
  if (hash.startsWith('#/receipts')) return 'receipts';
  if (hash === '' || hash === '#' || hash.startsWith('#/')) return 'practice';
  return current ?? 'practice';
}

function route({ focus = false } = {}) {
  const name = resolveRoute();
  if (name === current) return;
  current = name;
  for (const v of $$('.view')) v.hidden = v.dataset.view !== name;
  for (const a of $$('[data-route]')) {
    if (a.dataset.route === name) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  document.title = TITLES[name];
  document.body.dataset.view = name;
  if (name === 'receipts') receipts.show();
  if (focus) {
    window.scrollTo(0, 0);
    $(`#view-${name} [data-focus]`)?.focus({ preventScroll: true });
  }
}

window.addEventListener('hashchange', () => route({ focus: true }));
route();

const toggle = $('#sound-toggle');
const stateLabel = $('#sound-state');
if (!sound.supported()) {
  toggle.disabled = true;
  stateLabel.textContent = 'n/a';
  toggle.title = 'This browser does not support Web Audio';
} else {
  toggle.addEventListener('click', () => {
    sound.setEnabled(!sound.enabled);
    toggle.setAttribute('aria-pressed', String(sound.enabled));
    stateLabel.textContent = sound.enabled ? 'On' : 'Off';
  });
}

for (const b of $$('[data-scroll]')) {
  b.addEventListener('click', () => {
    const target = document.getElementById(b.dataset.scroll);
    if (!target) return;
    const reduce = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    target.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    target.querySelector('[data-focus]')?.focus({ preventScroll: true });
  });
}
