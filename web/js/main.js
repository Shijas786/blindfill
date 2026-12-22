import { $, $$ } from './dom.js';
import { MARK, STEP_ART, icon, ENGRAVING, HANDOFF, ARCHIVE } from './art.js';
import { initDemo } from './demo.js';
import { initDashboard } from './dashboard.js';
import { initReceipts } from './receipts.js';
import evidence from '../evidence.json' with { type: 'json' };
import { explorerAddressUrl, loadAdapter } from './evidence.js';
import { createWallet, mountWalletButton } from './wallet.js';
import geistLicense from '../fonts/OFL.txt?url';
import frauncesLicense from '../fonts/Fraunces-OFL.txt?url';

$('#geist-license').href = geistLicense;
$('#fraunces-license').href = frauncesLicense;
const contractHref = explorerAddressUrl(evidence.deployment?.blindFill);
for (const link of [$('#header-contract-link'), $('#footer-contract-link')]) {
  if (contractHref) link.href = contractHref;
  else link.hidden = true;
}
for (const slot of $$('[data-mark]')) slot.innerHTML = MARK;
for (const slot of $$('[data-courier]')) slot.innerHTML = HANDOFF;
for (const slot of $$('[data-step-art]')) slot.innerHTML = STEP_ART[slot.dataset.stepArt];

for (const slot of $$('[data-icon]')) slot.innerHTML = icon(slot.dataset.icon);
$('#engraving').innerHTML = ENGRAVING;
$('#archive-art').innerHTML = ARCHIVE;

const wallet = createWallet({
  projectId: import.meta.env.VITE_REOWN_PROJECT_ID ?? '',
  loadChain: loadAdapter,
  loadModal: () => import('../reown.js'),
});
const receipts = initReceipts(wallet);
initDemo({ onRecords: (records) => receipts.setRecords(records) });
const dashboard = initDashboard(wallet);
mountWalletButton(wallet, {
  button: $('#wallet-btn'),
  label: $('#wallet-label'),
  message: $('#wallet-msg'),
  onReveal: () => {
    if (!location.hash.startsWith('#/live')) location.hash = '#/live';
    receipts.revealLive?.();
  },
});

wallet.restore();

const TITLES = {
  demo: 'BlindFill: early cash for invoices, at the lowest sealed fee',
  dashboard: 'BlindFill dashboard',
  receipts: 'Receipts | BlindFill',
  live: 'Live desk | BlindFill',
};
let current = null;

function resolveRoute() {
  const { hash } = location;
  if (/^#\/dashboard(?:\/|$)/.test(hash)) return 'dashboard';
  if (/^#\/(?:receipts|verify)(?:\/|$)/.test(hash)) return 'receipts';
  if (/^#\/live(?:\/|$)/.test(hash)) return 'live';
  if (hash === '' || hash === '#' || hash.startsWith('#/')) return 'demo';
  return current ?? 'demo';
}

const resolveLiveId = () => /^#\/live\/(\d{1,18})$/.exec(location.hash)?.[1] ?? null;

function route({ focus = false } = {}) {
  const name = resolveRoute();
  if (name === current) {
    if (name === 'live' && location.hash.startsWith('#/live')) receipts.showLive(resolveLiveId());
    return;
  }
  if (current === 'live') receipts.hideLive();
  current = name;
  for (const v of $$('.view')) v.hidden = v.dataset.view !== name;
  for (const a of $$('[data-route]')) {
    if (a.dataset.route === name) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  document.title = TITLES[name];
  document.body.dataset.view = name;
  if (name === 'dashboard') dashboard?.show();
  if (name === 'receipts') receipts.show();
  if (name === 'live') receipts.showLive(resolveLiveId());
  if (focus) {
    window.scrollTo(0, 0);
    $(`#view-${name} [data-focus]`)?.focus({ preventScroll: true });
  }
}

if (!location.hash) history.replaceState(null, '', '#/demo');
window.addEventListener('hashchange', () => {
  wallet.closeModal?.();
  route({ focus: true });
});
route();
