# BlindFill web

The user-facing app: a sealed RFQ practice board plus real onchain receipts for BSC testnet (chain 97).
Vite root is this folder (`vite.config.js` at the repo root). Plain ES modules, CSS and inline SVG, no UI framework.

```
index.html          markup for both views (hash routes #/practice and #/receipts)
styles/main.css     all styles; respects prefers-reduced-motion and forced colors
js/main.js          router, mark and illustration mounting, header wallet button
js/wallet.js        wallet connection controller (Reown modal or injected fallback) and the header button (tested)
js/practice.js      the practice board (local simulation, never touches a chain)
js/auction.js       pure matching, settlement, ledger, permitted views (tested)
js/money.js         integer-cent parsing and formatting (tested)
js/evidence.js      validation and normalization of chain evidence (tested); lazy-imports ../chain.js
js/receipts.js      Onchain receipts view and the live wallet desk
js/art.js           envelope, mark, barcode and tier illustrations
chain.js            chain adapter: evidence, verification, wallet session and transactions
reown.js            Reown AppKit setup (EthersAdapter, BSC testnet only), lazy-loaded on Connect wallet
evidence.json       published deployment and settlement records (written by npm run export)
public/icon.svg     app icon served next to index.html (/icon.svg on Vercel, /blindfill/icon.svg on Pages) for wallet metadata
fonts/              Geist and Geist Mono variable fonts (Vercel, SIL OFL 1.1, see fonts/OFL.txt)
public/fonts/OFL.txt  the same license, copied as-is into the build for the footer link
tests/              node:test suites for logic, markup ids and the published evidence
```

## Token names

EURC and USDC are UI display labels for the two demo tokens this project deployed on BSC testnet. They are test tokens
from a public faucet, not real Circle assets, and have no monetary value. The deployed contracts, ABIs, addresses and
evidence are unchanged; internal field and function names (for example `meurCents`, `formatMeur`) keep their old names.
Both routes show a "Test tokens on BSC testnet" label above the fold, and every receipt repeats the no-value note.

## Practice rules

Requester buys exactly 100.00 EURC and pays USDC. Three dealer slots; you are slot 03.
The lowest funded quote above $0.00 and at or under the cap (inclusive) fills. Equal prices go to the earlier slot.
No qualifying quote means no fill and every escrow is refunded. The winner delivers 100.00 EURC and receives its price;
the requester gets cap minus price back. Each order id settles once in the practice ledger; replays never spend again.

Public mode uses fictional fixtures (fixed, tie, no-fill). Switching to Sealed always draws fresh hidden quotes and a
fresh hidden cap; sealed rival prices, funding and the cap are never rendered, and the tests check that no sealed
caption, receipt line or role view contains them. Practice is labelled a simulation everywhere: the hidden numbers live
in the tab's memory and nothing is encrypted.

## Wallet connection

The header **Connect wallet** button (every route) and the Live desk **Connect wallet** button share one controller
(`js/wallet.js`). Nothing connects on page load: the controller loads `reown.js` and `chain.js` only on the first click.

- With `VITE_REOWN_PROJECT_ID` set at build time (`import.meta.env`; CI and Pages pass `vars.VITE_REOWN_PROJECT_ID`),
  a click creates the Reown AppKit modal once: WalletConnect QR, mobile wallet links and injected/EIP-6963 wallets,
  BSC testnet (97) only, light theme with the cobalt accent. Swaps, onramp, email and social login, embedded mode and
  analytics are off. A saved Reown session is restored on that click without reopening the modal. The metadata URL and
  icon are derived from the current page URL without query or hash, resolved to its directory, so the Vercel root and
  the `/blindfill/` Pages mirror each report their own address.
- The connected account is bound to `chain.js` with `connectWallet(provider, { requestAccounts: false })`, which reads
  `eth_accounts` instead of `eth_requestAccounts`, so an approved WalletConnect session never prompts twice.
- Closing the modal without connecting leaves the button ready to retry. Reown account changes rebind without a prompt; an
  injected-wallet account change needs Connect wallet again; a network change away from 97 asks the user to press Connect
  wallet again, which switches back. An action in flight during a wallet change stops ("Try again") and its result is not
  shown to the new account; the user retries it.
- Once connected, the header shows the short address. Clicking it opens Onchain receipts and focuses the Live desk,
  whose **Disconnect** button ends both the Reown session and the adapter session.
- Without a project id (a local checkout), Connect wallet uses the injected browser wallet with `eth_requestAccounts`,
  as before. With neither, it explains that no wallet is available.

## Chain adapter contract

`js/evidence.js` loads `../chain.js` with a dynamic import, so Practice never downloads ethers or the FHE SDK.
The receipts view uses these exports and degrades gracefully when one is missing or throws:

- `getEvidence(): Promise<Record[]>` (required). `[]` before deployment.
  Record: `{ scenario, chainId, contract, orderId, merchant, dealers[3], winner (0 = no fill), winningDealer, outcome,
  absentSlots, openedAt, bidDeadline, settledAt (unix seconds), settledBlock, txs: { open, bids: [{ slot, tx }], close, settle } }`
- `verifyEvidence(record): Promise<{ ok, checks: [{ label, ok }], error?, block? }>`, read-only, never throws.
- `getDeployment(): { blindFill, eur, usd, deployer, block, runtimeHash, compiler, txs } | null`
- Live desk (shown only when a deployment exists and the function is exported): `connectWallet(provider?, { requestAccounts? })`, `disconnectWallet`,
  `connectedAddress`, `hasInjectedWallet`, `onWalletChange`, `claimTestFunds`, `authorize`, `revoke`, `readOrder`,
  `placeBid`, `closeOrder`, `settleOrder`, `expireOrder`, `openOrder`, `readMyReceipt`, `readMyBalances`, `errorMessage`.
  Find an order (`readOrder`) is public and also shown without a wallet or before connecting; every write and
  decrypt action stays hidden and guarded until a wallet is connected.
- Live desk behavior: open and bid first check the needed USDC or EURC balance privately with `readMyBalances` (a
  decryption signature, not a transaction) and send nothing if it is short. A confirmed open or bid is reported as
  submitted, not funded; **Check my escrow privately** (`readMyReceipt` before settlement) shows whether the escrow
  covers the cap or lot. **Your orders · this wallet, this tab** keeps public references (order id, kind, tx hash) per
  account in `sessionStorage`, not live history and never decrypted values. A looked-up order re-reads itself while
  Open or Closed and on tab focus.
- Receipt verification shows **Not confirmed** when the RPC cannot be read (`unavailable: true`), distinct from
  **Failed** for a real mismatch.
- Transactions wait through `send()`: a wallet speed-up (ethers `TRANSACTION_REPLACED`, reason `repriced`) is accepted
  only when the replacement is the same call from the same sender and nonce and its receipt succeeded.

Explorer links are built only by `js/evidence.js`, only for strictly validated 32-byte tx hashes and 20-byte addresses,
and only to `https://testnet.bscscan.com`.

## Checks

```
npm run build                     # produces out/, which the tests need
node --test web/tests/*.test.mjs
```
