import { h } from './dom.js';
import { explorerAddressUrl, explorerTxUrl, shortHex } from './evidence.js';

function link(url, value, label, head, tail) {
  if (!url) return h('span', { class: 'unlinked', text: value ? 'Unvalidated, not linked' : '\u2014' });
  return h('a', { class: 'hash', href: url, target: '_blank', rel: 'noopener noreferrer', 'aria-label': `${label} ${value} on BscScan testnet (opens in a new tab)` },
    h('span', { text: shortHex(value, head, tail) }), h('span', { class: 'ext', 'aria-hidden': 'true', text: '\u2197' }));
}

export const txLink = (hash, label = 'Transaction') => link(explorerTxUrl(hash), hash, label, 6, 4);
export const addrLink = (address, label = 'Address') => link(explorerAddressUrl(address), address, label, 6, 4);
export const fact = (k, v) => h('div', { class: 'ev-fact' }, h('dt', { text: k }), h('dd', {}, v));

export function contractEventsLink(address) {
  const url = explorerAddressUrl(address);
  return url ? h('a', {
    class: 'desk-btn', href: `${url}#events`, target: '_blank', rel: 'noopener noreferrer',
    text: 'BlindFill events on BscScan ↗',
  }) : null;
}
