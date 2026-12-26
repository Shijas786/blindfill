# BlindFill web

Vite serves this directory. Run `npm ci` and `npm run dev` from the repository root. `npm run build` emits `dist/` with relative asset URLs for both the site root and GitHub Pages. Use only fictitious invoices and BSC testnet (97).

## Connect and find an invoice

- Dashboard (`#/` or `#/dashboard`) shows the newest invoices and lets you connect your wallet, claim tokens, or authorize BlindFill.
- Live desk (`#/live`) lets you submit an invoice or look up an existing onchain ID. Public stages and parties are visible without a wallet. Open the invoice with the wallet for your role to see its actions.
- Connect an injected wallet such as MetaMask, or use WalletConnect when available. Each wallet that sends a transaction needs tBNB for gas.

## Fund and repay with separate wallets

Use distinct supplier, customer and three lender addresses. Share the onchain ID, not wallet keys. The customer enters the details from its own books. Both sides must agree on the legal name and reference: the client normalizes Unicode, case and punctuation before deriving the fingerprint. Never confirm an unsupported claim.

1. The supplier uses **Encrypt & submit**, then shares the onchain invoice ID. The customer opens that ID and uses **Encrypt customer copy**. Any connected wallet can **Publish signed decision** to open quotes if accepted.
2. In Dashboard, lenders and the customer use **Claim 1M test tokens** and **Authorize BlindFill for 24h**. Authorization gives BlindFill operator access to that wallet's cUSDCMock, not just one invoice. **Revoke** in the Live desk ends it early.
3. Invited lenders use **Decrypt my fields** to read the accepted amount. Each needs that full amount for escrow and can submit one sealed fee. Refresh to see other wallets' transactions. Anyone can close after all quotes arrive or the 15-minute window ends, then **Verify winner & settle**.
4. The customer needs the full face value and valid operator authorization to **Send repayment**. Once that transaction is mined, use **Publish signed repayment result**. The pledge remains active until the signed result confirms that payment cleared.

The supplier can grant a separate auditor wallet permanent access to a funded invoice's amount, winning fee and advance. This does not include the invoice number, fingerprint, fee limit or losing offers. The supplier and customer can both decrypt the refusal reason for a refused invoice. Only the winning lender can use **Waive repayment & release**. It frees the pledge and ends repayment through BlindFill, and cannot be undone. It doesn't prove payment, and doesn't by itself show that the debt was forgiven.

## Deadlines, ties and refunds

- A quote over the supplier's limit, or without the full invoice amount in escrow, cannot win. If two eligible fees are equal, the lower lender slot wins.
- If no quote is eligible, every lender is refunded and the invoice's reservation is freed.
- If a signed decision or winning result isn't published within 24 hours, anyone can **Expire & refund**. This never frees a funded loan.
- A repayment shortfall moves nothing and leaves the pledge open.

## Development

Set a Reown project ID as `VITE_REOWN_PROJECT_ID` at build time for WalletConnect. **Never put wallet keys in `VITE_` variables**; they ship to browsers.

`js/stats.js` reads public invoice data and `js/desk.js` handles wallet actions. `chain.js` checks the wallet session and view, encrypts inputs, checks proofs and talks directly to the contracts. `reown.js` loads AppKit on demand. See the [root guide](../README.md) for tests and the limits of the registry.
