# BlindFill web

Vite serves this directory. Run `npm ci` and `npm run dev` from the repository root. `npm run build` emits `dist/` with relative asset URLs for both the site root and GitHub Pages. Use only fictitious invoices and BSC testnet (97). **cUSDCMock has no monetary value.**

## Try it

- `#/demo` — run three testnet cases without a wallet or replay the published evidence. The live service signs only its own scripted examples. The displayed amounts and refusal reasons are deliberate demo disclosures, not public chain fields.
- `#/receipts` — inspect every transaction and choose **Verify on BSC** for one invoice or **Verify all** for both runs. Public checks use the pinned contract runtime and signed outcomes, not the demo's private numbers. A failed RPC read is not evidence of a mismatch.
- `#/live` — connect an injected wallet or use WalletConnect. Supply a Reown project ID as `VITE_REOWN_PROJECT_ID` at build time for AppKit. Use tBNB for gas. You can open `#/live/1` without connecting to inspect a public invoice.

### With one wallet

1. Choose a demo panel. Note the supplier name, reference and amount before **Encrypt & submit**. The suggested maximum fee covers the demo lenders' random fee range for the default invoice.
2. Review those three values as the demo customer. The form is prefilled in memory for this tab only, not stored or shared with other wallets. **Encrypt customer copy** sends a separate encrypted input. This models both sides; it does not independently authenticate an invoice.
3. **Publish signed decision**, then **Request three demo quotes & close**. If a signed result isn't ready, wait briefly and retry. **Verify winner & settle** pays the supplier.
4. To test duplicate funding, keep that invoice open and submit the same details to the other panel. Confirm and publish the second decision. Return to the first invoice by ID, **Repay with demo customer**, then **Verify repayment**.

### With independent wallets

Use distinct supplier, customer and three lender addresses. Share the onchain ID, not wallet keys. The customer enters the details from its own books. Both sides must agree on the legal name and reference: the client normalizes Unicode, case and punctuation before deriving the fingerprint. Never confirm an unsupported claim.

Invited lenders can **Decrypt my fields** once the invoice is accepted. Each lender needs the full amount and the customer needs it at repayment. **Claim 1M test tokens** wraps test USDC. **Authorize for 24h** gives BlindFill operator access to that wallet's cUSDCMock, not just one invoice. **Revoke** ends access early. Each lender submits a sealed fee once. Refresh to see other wallets' transactions. Anyone can close after all quotes arrive or the 15-minute window ends.

The supplier can grant a separate auditor wallet permanent access to a funded invoice's amount, winning fee and advance. This does not include the maximum fee, fingerprint or losing offers. Only the winning lender can waive repayment; waiver releases the pledge without proving payment and cannot be undone.

## Development

`js/demo-state.js` drives the live and replay paths with the same events. `js/demo-api.js` polls the server. Override `VITE_DEMO_API` at build time to use another instance. For a local runner, set it to `http://localhost:8787` and allow the exact Vite origin via `DEMO_ORIGINS` on the server. Without a local runner use replay. **Never put keys in `VITE_` variables**; they ship to browsers.

`js/receipts.js` renders records through `js/evidence.js` and validated testnet links. `js/desk.js` handles wallet actions. `chain.js` checks wallet session and view changes, encrypts inputs, checks proofs and talks to the contracts. `reown.js` loads AppKit on demand. See the [root guide](../README.md) for tests, deployment and the limits of the registry.
