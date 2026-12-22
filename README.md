# BlindFill

**Get paid before your customer pays you.** Invite three lenders to quote a fee on an unpaid invoice. The cheapest funded offer within your limit wins. Other lenders can't fund that invoice again through BlindFill while the pledge is open.

[Run the demo](https://blindfill-invoices.vercel.app/) · [Check the receipts](https://blindfill-invoices.vercel.app/#/receipts) · [Use a wallet](https://blindfill-invoices.vercel.app/#/live) · [Pages mirror](https://shijas786.github.io/blindfill/)

[![BlindFill: recorded invoice, sealed lender bids and supplier payout](web/public/share.png)](https://blindfill-invoices.vercel.app/)

Built with Zama FHE on BNB Smart Chain testnet (97). All amounts use Zama's six-decimal **cUSDCMock**. Test tokens have **no monetary value**. Use fictitious invoices only.

## Try the same invoice three ways

Choose **Run live**. A server wallet submits 13 transactions. No wallet, deposit or signature is needed from you. If someone has already started a run, you join it. **Replay recorded** plays the published transactions without sending new ones.

| Case | What happened in the recorded run | BscScan |
| --- | --- | --- |
| Matching books | Brightside Furniture submitted 22,093. Lender 1 won with a fee of 300.367172. The supplier received 21,792.632828. | [Settlement](https://testnet.bscscan.com/tx/0xf36b95b2d40a5aef66f2bdaedf0fd5651a74aed7543e18a929585e61042d6af5) |
| Tenfold claim | The supplier claimed 220,930 against the same 22,093 in the customer's books. Refused. | [Decision](https://testnet.bscscan.com/tx/0xa573c3e8b1e8715418dc7acb338cb4563aefb7f315ebaa06114685eb32de637b) |
| Second pledge | The original amount matched, but the invoice was still pledged. A different panel of three lenders couldn't fund it. | [Decision](https://testnet.bscscan.com/tx/0x4bb1b75191ba72dbd7ded6ccab96912fbd10da914106f2200fb1c4f97c2a5447) |

Only **after** both refusals did the customer repay the winning lender. [Proof of repayment released the pledge](https://testnet.bscscan.com/tx/0x6b94154984d1af275dcbbd9df56d3753a82b2a985af5ca5c9a837fda31eeb19e).

The demo customer and lenders are [contracts](src/DemoDesk.sol), not independent businesses. The supplier controls the demo customer's inputs. The demo lenders wrap a fixed public amount of test tokens and compute fees using encrypted random rates. The demo deliberately publishes its invented inputs and the supplier's decrypted results. **Verify on BSC** checks the deployment, parties, ordered receipts, events and Zama KMS signatures for public outcomes. It cannot independently certify those private figures or the reasons for refusal.

## Why encrypt the registry?

A public invoice hash is a lookup key. Someone who knows the customer, supplier name and reference can compute it and look for a match. BlindFill encrypts the fingerprint **before** submission and uses FHE equality on ciphertexts. It never publishes a deterministic fingerprint for outsiders to search.

1. **Confirm.** In independent-wallet mode the supplier and customer each derive a 128-bit fingerprint from the customer address, normalized supplier name and invoice reference. The supplier also encrypts the amount and maximum fee. The customer separately encrypts its own fingerprint and amount from its books. Without confirmation there is no funding.
2. **Reserve.** [BlindFill](src/BlindFill.sol) compares both copies and checks every open pledge for that customer in the same transaction. It reserves the fingerprint on a match with no duplicate, otherwise an encrypted zero. A signed refusal frees the slot. An acceptance lets the invited lenders read the amount.
3. **Fund.** Each lender submits one encrypted fee and authorizes a confidential transfer of the full face value. An underfunded or over-limit quote cannot win. After all three quote or the deadline passes, the contract selects the lowest eligible fee with FHE; ties favor the lower slot. A signed winning slot settles the supplier's advance, returns the fee to the winner and refunds losing lenders atomically. No winner means refunds and release. A funded winner can't back out.
4. **Repay.** The customer pays the face value to the winner. A signed clearance result releases the pledge; a shortfall leaves it open. The winning lender may instead explicitly waive repayment. Anyone can expire a stalled confirmation or closed quote round after 24 hours and refund escrow. That timeout never frees a funded loan.

| Viewer | What they can read |
| --- | --- |
| Public | Addresses, timing, number of comparisons, quote participation, decisions, winning slot, repayment status and auditor grants |
| Supplier | Own inputs, reason for refusal, winning fee and advance |
| Customer | Own books and reason for refusal |
| Invited lender | Accepted amount, own fee, escrow and refund; the winner also sees the advance |
| Auditor | After a permanent supplier grant on one funded invoice: amount, winning fee and advance only |

Losing fees are never published. Wallet addresses are **not anonymous**. Metadata and outcomes can still reveal relationships or bounds on fees.

See the [auditor grant for invoice 1](https://testnet.bscscan.com/tx/0x304ff6d6703c2040e6aebe26ec97e2bba02fbdb546756a2decce82274cd7e25b). The auditor can read the selected fee, not the three underlying quotes.

## Verify or build locally

Use Node 22.12+ and Git. Foundry is pinned through npm. The first build needs network access to download the Solidity compiler.

```sh
npm ci
npm test                         # Foundry with Zama's local cleartext stack
npm run build                    # contracts, ABI comparison, Vite
node --test web/tests/*.test.mjs # wallet, proofs, demo, HTTP and UI
npm run verify                   # real BSC testnet reads, no wallet
npm run dev
```

[BlindFill on Sourcify](https://repo.sourcify.dev/97/0xE503eE5706e19095FaA03E713637Aa7F701760eA/) · [DemoDesk](https://repo.sourcify.dev/97/0x138645EF4E898A3894115a4feA47cE079D4608Ca/) · [Official cUSDCMock](https://testnet.bscscan.com/address/0xbD875FBC6048461f703691793049Da082CeF9e78) · [Deployment and all receipts](web/evidence.json)

See the [web guide](web/README.md) for one-wallet and independent-wallet instructions. Public reads use multiple RPC endpoints. Override the command-line RPC with `BSC_TESTNET_RPC`.

### Reproduce on testnet

Inject dedicated low-balance test keys from a secret manager, never in a browser build. The following scripts default to no sends; set `BLINDFILL_CONFIRM=yes` **only for the command you intend to send**.

| Command | Purpose |
| --- | --- |
| `npm run deploy` | Deploy with `BLINDFILL_DEPLOYER_KEY`. Replacing the published deployment also requires `BLINDFILL_REDEPLOY=yes`. Start in a clean checkout; `deploy.local.json` resumes a prior deployment. |
| `npm run demo` | Use `BLINDFILL_DEMO_WALLET_KEY` to create and verify three fictitious invoices, replacing the replay. Don't share an active server signer. |
| `npm run demo:audit` | Use the replay supplier key and `BLINDFILL_AUDITOR_KEY` to test a permanent auditor grant and check that the limit stays private. |
| `npm run export` | Recheck all records before writing the allowlisted evidence fields. |

`npm run serve:demo` is different: it **sends transactions** when visitors request a run. Use one replica behind a trusted proxy that overwrites `X-Real-IP`. Supply `BLINDFILL_DEMO_WALLET_KEY` at runtime, set `DEMO_ORIGINS` to the comma-separated permitted site origins, and use `server/Dockerfile` with repository root as build context. The server exposes `GET /status`, `POST /runs` and `GET /runs/:id?after=<cursor>`. It keeps the latest 20 runs in memory, allows 3 starts per IP per hour, 8 per day and 60 globally per day. Limits reset on restart. Below 0.0025 tBNB it offers replay instead; replenish the wallet with [test BNB](https://www.bnbchain.org/en/testnet-faucet).

## Limits and mainnet path

This is an unaudited testnet prototype, not a credit guarantee. It trusts the customer to use consistent records, authenticate the supplier and repay. Collusion, a different customer account, inconsistent references or financing outside this registry can bypass the duplicate check. A released invoice is not permanently blacklisted.

Each customer has 64 slots including pending checks. A local isolated confirmation against 63 existing pledges used 9,917,162 FHE cost units and about 3.77 million EVM gas. Those are local measurements, not testnet fees. The comparison tree limits sequential depth, but total work still grows with the number of pledges.

Before BNB Smart Chain mainnet: remove the demo counterparties, bind customer identities to verified accounting systems, add credit underwriting and default handling, audit the contracts and use a reviewed confidential settlement asset. Variable invoice amounts already work. Larger panels need bounded quote batches; larger registries need multi-transaction checks with reservations that prevent concurrent duplicate funding.
