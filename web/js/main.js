import { $, $$ } from './dom.js';
import { MARK, tierArt } from './art.js';
import { initPractice } from './practice.js';
import { initReceipts } from './receipts.js';
import { loadAdapter } from './evidence.js';
import { createWallet, mountWalletButton } from './wallet.js';

for (const slot of $$('[data-mark]')) slot.innerHTML = MARK;
for (const slot of $$('[data-tier-art]')) slot.innerHTML = tierArt(slot.dataset.tierArt);

initPractice();
const wallet = createWallet({
  projectId: import.meta.env.VITE_REOWN_PROJECT_ID ?? '',
  loadChain: loadAdapter,
  loadModal: () => import('../reown.js'),
});
const receipts = initReceipts(wallet);
mountWalletButton(wallet, {
  button: $('#wallet-btn'),
  label: $('#wallet-label'),
  message: $('#wallet-msg'),
  onReveal: () => {
    if (!location.hash.startsWith('#/live')) location.hash = '#/live';
    receipts.revealLive();
  },
});

const TITLES = {
  practice: 'BlindFill \u2014 Can you beat a price you can\u2019t see?',
  receipts: 'Onchain receipts \u2014 BlindFill',
  live: 'Live desk \u2014 BlindFill',
};
let current = null;

function resolveRoute() {
  const hash = location.hash;
  if (hash.startsWith('#/receipts')) return 'receipts';
  if (hash.startsWith('#/live')) return 'live';
  if (hash === '' || hash === '#' || hash.startsWith('#/')) return 'practice';
  return current ?? 'practice';
}

function resolveLiveOrder() {
  return /^#\/live\/(\d{1,18})$/.exec(location.hash)?.[1] ?? null;
}

function route({ focus = false } = {}) {
  const name = resolveRoute();
  const liveOrder = name === 'live' ? resolveLiveOrder() : null;
  if (name === current) {
    if (liveOrder) receipts.showLive(liveOrder);
    return;
  }
  current = name;
  for (const v of $$('.view')) v.hidden = v.dataset.view !== name;
  for (const a of $$('[data-route]')) {
    if (a.dataset.route === name) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  document.title = TITLES[name];
  document.body.dataset.view = name;
  if (name === 'receipts') receipts.show();
  if (name === 'live') receipts.showLive(liveOrder);
  if (focus) {
    window.scrollTo(0, 0);
    $(`#view-${name} [data-focus]`)?.focus({ preventScroll: true });
  }
}

window.addEventListener('hashchange', () => {
  wallet.closeModal?.();
  route({ focus: true });
});
route();

for (const b of $$('[data-scroll]')) {
  b.addEventListener('click', () => {
    const target = document.getElementById(b.dataset.scroll);
    if (!target) return;
    const reduce = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    target.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    target.querySelector('[data-focus]')?.focus({ preventScroll: true });
  });
}
