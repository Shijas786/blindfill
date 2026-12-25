import { $, $$, h } from './dom.js';
import { MARK, icon, HANDOFF } from './art.js';
import { initDashboard } from './dashboard.js';
import { initDesk } from './desk.js';
import evidence from '../evidence.json' with { type: 'json' };
import { explorerAddressUrl, loadAdapter, shortHex } from './evidence.js';
import { addrLink } from './links.js';
import { createWallet, mountWalletButton } from './wallet.js';
import geistLicense from '../fonts/OFL.txt?url';
import frauncesLicense from '../fonts/Fraunces-OFL.txt?url';

$('#geist-license').href = geistLicense;
$('#fraunces-license').href = frauncesLicense;
const contractHref = explorerAddressUrl(evidence.deployment?.blindFill);
for (const link of [$('#header-contract-link'), $('#sidebar-contract-link'), $('#footer-contract-link')]) {
  if (contractHref) link.href = contractHref;
  else link.hidden = true;
}
const deploy = evidence.deployment ?? {};
const contractRows = [
  ['BlindFill', 'Encrypted invoice matching, duplicate-pledge guard & sealed-bid settlement', deploy.blindFill],
  ['cUSDCMock', 'Zama confidential test token on BSC testnet (no monetary value)', deploy.usd],
  ['Token claim contract', 'Wraps and sends cUSDCMock to your wallet when you claim test tokens', deploy.testDesk],
];
$('#docs-contracts')?.replaceChildren(
  ...contractRows.map(([name, desc, addr]) => h('article', { class: 'docs-card' },
    h('h3', { text: name }),
    h('p', { text: desc }),
    addrLink(addr, name))),
  h('article', { class: 'docs-card' },
    h('h3', { text: 'Runtime bytecode hash' }),
    h('p', { text: 'Pinned keccak256 hash for the deployed BlindFill contract.' }),
    h('code', { class: 'docs-code', title: deploy.runtimeHash, text: deploy.runtimeHash ? shortHex(deploy.runtimeHash, 14, 10) : '—' })),
);
for (const slot of $$('[data-mark]')) slot.innerHTML = MARK;
for (const slot of $$('[data-courier]')) slot.innerHTML = HANDOFF;

for (const slot of $$('[data-icon]')) slot.innerHTML = icon(slot.dataset.icon);

const wallet = createWallet({
  projectId: import.meta.env.VITE_REOWN_PROJECT_ID ?? '',
  loadChain: loadAdapter,
  loadModal: () => import('../reown.js'),
});
const desk = initDesk($('#live-root'), wallet);
const dashboard = initDashboard(wallet);
mountWalletButton(wallet, {
  button: $('#wallet-btn'),
  label: $('#wallet-label'),
  message: $('#wallet-msg'),
  onReveal: () => {
    if (resolveRoute() !== 'live') location.hash = '#/live';
    else desk.revealLive();
  },
});

wallet.restore();

const TITLES = {
  dashboard: 'Dashboard | BlindFill',
  docs: 'Docs | BlindFill',
  live: 'Live desk | BlindFill',
};
let current = null;

function resolveRoute() {
  const { hash } = location;
  if (/^#\/dashboard(?:\/|$)/.test(hash)) return 'dashboard';
  if (/^#\/docs(?:\/|$)/.test(hash)) return 'docs';
  if (/^#\/(?:receipts|verify)(?:\/|$)/.test(hash)) return 'docs';
  if (/^#\/live(?:\/|$)/.test(hash)) return 'live';
  if (hash === '' || hash === '#' || hash.startsWith('#/')) return 'dashboard';
  return current ?? 'dashboard';
}

const LIVE_ROLES = new Set(['supplier', 'customer', 'lender', 'auditor']);
const resolveLiveId = () => /^#\/live\/(\d{1,18})$/.exec(location.hash)?.[1] ?? null;
const resolveLiveRole = () => {
  const match = /^#\/live\/([a-z]+)$/.exec(location.hash)?.[1];
  return match && LIVE_ROLES.has(match) ? match : null;
};

function route({ focus = false } = {}) {
  const name = resolveRoute();
  if (name === current) {
    if (name === 'live' && location.hash.startsWith('#/live')) desk.showLive(resolveLiveId(), { role: resolveLiveRole() });
    return;
  }
  if (current === 'live') desk.hideLive();
  current = name;
  for (const v of $$('.view')) v.hidden = v.dataset.view !== name;
  for (const a of $$('[data-route]')) {
    if (a.dataset.route === name) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  document.title = TITLES[name];
  document.body.dataset.view = name;
  if (name === 'dashboard') dashboard?.show();
  if (name === 'live') desk.showLive(resolveLiveId(), { role: resolveLiveRole() });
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
