# BlindFill

**Get paid before your customer pays you.** Invite three lenders to quote a fee on an unpaid invoice. The cheapest funded offer within your limit wins. Other lenders can't fund that invoice again through BlindFill while the pledge is open.

[Open app](https://blindfill-invoices.vercel.app/) · [Dashboard](https://blindfill-invoices.vercel.app/#/dashboard) · [Live desk](https://blindfill-invoices.vercel.app/#/live) · [Docs](https://blindfill-invoices.vercel.app/#/docs) · [Pages mirror](https://shijas786.github.io/blindfill/)

Built with Zama FHE on BNB Smart Chain testnet (97). All amounts use Zama's six-decimal **cUSDCMock**. Use fictitious invoices only.

## Check two real invoices, no wallet needed

Both ran on BSC testnet with a separate wallet for the customer. Open one and press **Verify this invoice**. The page finds each step onchain and rechecks the Zama KMS signatures on every published result.

![Invoice 35 verified against BSC testnet](docs/screenshots/invoice-35.png)

| Invoice | What happened | Receipts |
| --- | --- | --- |
| [35: funded and repaid](https://blindfill-invoices.vercel.app/#/live/35) | The two copies matched. Lender 2 won and paid the supplier, then the customer repaid and the pledge was released. | [accepted](https://testnet.bscscan.com/tx/0x5f8eb91a73dc9c2b2bc7823b527bf3597dc1e58934f798f9e10d622f8344f48a) · [settled](https://testnet.bscscan.com/tx/0xfa45e4b29458bd1462e64bf719ac853451b2fff29d07267ef1fbd5e9a42693f0) · [repaid](https://testnet.bscscan.com/tx/0x8d757c8909294a714c9e0f68a62423656cddff77596aafac2eac4a6b2d4f7adb) · [released](https://testnet.bscscan.com/tx/0x2955f7a5294ea472194fe32200de60f2f3ede4702195fa7cb3f74084607d4212) |
| [36: refused](https://blindfill-invoices.vercel.app/#/live/36) | It was compared with one open pledge and refused before any lender could quote. The public sees only the refusal; the supplier and customer can decrypt the reason. | [compared](https://testnet.bscscan.com/tx/0x914f0c716ae381ecd00ffcfea2082943555a6aa7edafcde88987e53f59d25ae8) · [refused](https://testnet.bscscan.com/tx/0xdb1ef14b1acbe93f4f5743ac3f8193512ea4f310d78971d33d7505e0a192460b) |

The state comes from the contract, not from a saved session, so the links work in any browser.

## Use BlindFill on BSC testnet

1. Connect separate wallets for the supplier, customer and three lenders. Each transacting wallet needs [tBNB for gas](https://www.bnbchain.org/en/testnet-faucet). The customer and lenders claim cUSDCMock and authorize BlindFill in Dashboard before repaying or quoting.
2. In the Live desk, the supplier submits the invoice and shares its onchain ID with the customer and lenders. The customer opens that ID and confirms from their own books. Publish the signed decision to open quotes if the invoice is accepted.
3. Each invited lender submits one sealed fee. Close quotes once all three arrive or the deadline passes, then publish the signed winning result to settle.
4. The customer sends repayment. A mined transaction alone does not release the pledge: publish the signed repayment result, and the pledge is released only if payment cleared.

The supplier may grant a separate auditor wallet access to limited fields. You can look up any existing invoice by ID without connecting. See the [wallet guide](web/README.md) for details.

## Why encrypt the registry?

A public invoice hash is a lookup key. Someone who knows the customer, supplier name and reference can compute it and look for a match. BlindFill encrypts the fingerprint **before** submission and uses FHE equality on ciphertexts. It never publishes a deterministic fingerprint for outsiders to search.

1. **Confirm.** The supplier and customer each derive a 128-bit fingerprint from the customer address, normalized supplier name and invoice reference. The supplier also encrypts the amount and maximum fee. The customer separately encrypts its own fingerprint and amount from its books. Without confirmation there is no funding.
2. **Reserve.** [BlindFill](src/BlindFill.sol) compares both copies and checks every open pledge for that customer in the same transaction. It reserves the fingerprint on a match with no duplicate, otherwise an encrypted zero. A signed refusal frees the slot. An acceptance lets the invited lenders read the amount.
3. **Fund.** Each lender submits one encrypted fee and authorizes a confidential transfer of the full face value. An underfunded or over-limit quote cannot win. After all three quote or the deadline passes, the contract selects the lowest eligible fee with FHE; ties favor the lower slot. A signed winning slot settles the supplier's advance, returns the fee to the winner and refunds losing lenders atomically. No winner means refunds and release. A funded winner can't back out.
4. **Repay.** The customer pays the face value to the winner. A signed clearance result releases the pledge; a shortfall leaves it open. The winning lender may instead explicitly waive repayment. Anyone can expire a stalled confirmation or closed quote round after 24 hours and refund escrow. That timeout never frees a funded loan.

| Viewer | What they can read |
| --- | --- |
| Public | Addresses, timing, number of comparisons, quote participation, decisions, winning slot, repayment status and auditor grants |
| Supplier | Own inputs, reason for refusal, winning fee and advance |
| Customer | Own books and reason for refusal |
| Invited lender | Accepted amount, own fee, escrow and refund; the winner also sees the advance. No invoice number or fingerprint. |
| Auditor | After a permanent supplier grant on one funded invoice: amount, winning fee and advance only. No invoice number or fingerprint. |

Losing fees are never published. Wallet addresses are **not anonymous**. Metadata and outcomes can still reveal relationships or bounds on fees.

See the [auditor grant for invoice 1](https://testnet.bscscan.com/tx/0x304ff6d6703c2040e6aebe26ec97e2bba02fbdb546756a2decce82274cd7e25b). The auditor can read the selected fee, not the three underlying quotes.

## Architecture

```mermaid
sequenceDiagram
    participant S as Supplier
    participant C as Customer
    participant B as BlindFill
    participant K as Zama KMS
    participant L as Lenders x3
    S->>B: submit(enc fingerprint, enc amount, enc max fee)
    C->>B: confirm(enc fingerprint, enc amount)
    Note over B: FHE.eq on both copies,<br/>OR-tree over the customer's open pledges
    B->>K: makePubliclyDecryptable(accepted)
    K-->>B: signed yes or no
    L->>B: quote(enc fee) + full face value in cUSDCMock
    Note over B: FHE.le against limit, FHE.lt for the lowest eligible fee
    B->>K: makePubliclyDecryptable(winning slot)
    K-->>B: signed winning slot
    B->>S: advance = amount - fee
    B->>L: refunds to losing lenders
    C->>B: repay(face value to winner)
    K-->>B: signed "cleared", pledge released
```

Decisions that move money are decrypted by the Zama KMS and checked onchain with `FHE.checkSignatures` before the contract acts on them. Nobody can settle with a made-up winner or a made-up refusal.

### Zama FHE in the contract

| Where | FHE operations | Why |
| --- | --- | --- |
| Invoice match | `FHE.eq`, `FHE.and`, `FHE.gt`, `FHE.ne` | Supplier and customer copies must agree, with a non-zero amount and fingerprint |
| Duplicate check | `FHE.eq` per open pledge, folded with `FHE.or` as a tree, then `FHE.select` | Depth grows with log₂ of the pledges; a refused invoice reserves an encrypted zero, so the registry never shows which check failed |
| Fee limit | `FHE.min` | The supplier's cap can never exceed the invoice amount |
| Sealed quotes | `FHE.le`, `FHE.eq`, `FHE.lt`, `FHE.select` | A quote counts only if it is under the limit and fully funded; the lowest one wins without revealing the others |
| Settlement | `FHE.sub`, `confidentialTransfer` / `confidentialTransferFrom` | Advance, refunds and repayment move as encrypted cUSDCMock |
| Public results | `FHE.makePubliclyDecryptable`, `FHE.checkSignatures` | Only yes/no, the winning slot and "cleared" ever become public |
| Access control | `FHE.allow`, `FHE.allowThis`, `FHE.allowTransient` | Each party, and an optional auditor, can decrypt only its own fields |
| Test lenders | `FHE.randEuint64`, `FHE.mul`, `FHE.shr` | Encrypted random fee rates, so even the test bids are sealed |

### Why FHE and not ZK

A zero-knowledge proof can show that one invoice is well formed, but the duplicate check has to compare a new invoice with secrets from other suppliers that nobody holds together. FHE lets the contract compare encrypted fingerprints from different parties, pick the lowest of three sealed fees and pay out encrypted amounts, with no trusted matcher holding the plaintext.

### How it compares

These projects work on the same problems. The notes come from their public code and READMEs.

| Project | What it does | What BlindFill does differently |
| --- | --- | --- |
| [Cifra](https://github.com/Jhaycrypt001/cifra) | Invoice factoring with Zama FHE. One pool advances 85% of an encrypted amount for a 2% fee. | Three lenders compete on a sealed fee. The customer must confirm the invoice, and it is checked against that customer's open pledges. |
| [Facture](https://github.com/jagnani73/facture) | Invoices as bonds, with a registry that permanently binds each one to a public hash of debtor, reference and face value. | The fingerprint is encrypted, so an outsider cannot test guesses against it. The pledge ends on repayment, so it is not a permanent blacklist. |
| [Ghost Finance](https://github.com/snehendu098/ghost) | Sealed-bid lending. Rates are decrypted inside a Chainlink enclave to match them. | Fees are compared as ciphertext in the contract. Losing fees are never decrypted for matching. |
| [ConfidentialAuction](https://github.com/RegisGraptin/ConfidentialAuction) | Sealed-bid token auction on Zama fhEVM. Bids are decrypted after the auction to rank them. | Only the winning slot is made public. The winning fee stays between the supplier, the winner and any auditor the supplier adds. |

## Deployed contracts (BSC testnet, chain 97)

| Contract | Address | Role |
| --- | --- | --- |
| BlindFill | [`0xE503…60eA`](https://testnet.bscscan.com/address/0xE503eE5706e19095FaA03E713637Aa7F701760eA) · [Sourcify](https://repo.sourcify.dev/97/0xE503eE5706e19095FaA03E713637Aa7F701760eA/) | Registry, sealed quotes, settlement, repayment, auditor grants |
| Token claim contract | [`0x02B7…d73b`](https://testnet.bscscan.com/address/0x02B79a93345A3d46e5d931501b9EAb97CfF8d73b) · [Sourcify](https://repo.sourcify.dev/97/0x02B79a93345A3d46e5d931501b9EAb97CfF8d73b/) | Wraps and delivers cUSDCMock for wallet claims |
| cUSDCMock | [`0xbD87…9e78`](https://testnet.bscscan.com/address/0xbD875FBC6048461f703691793049Da082CeF9e78) | Zama's official confidential test USDC, six decimals |

## Verify or build locally

Use Node 22.12+ and Git. Foundry is pinned through npm. The first build needs network access to download the Solidity compiler.

```sh
npm ci
npm test                         # 32 Foundry tests with Zama's local cleartext stack
npm run build                    # contracts, ABI comparison, Vite
node --test web/tests/*.test.mjs # 166 wallet, proof, HTTP and UI tests
npm run verify                   # real BSC testnet reads, no wallet
npm run dev
```

The tests cover [inflated, invented and repeated invoices, racing confirmations, short repayments and forged proofs](test/BlindFill.t.sol). `npm run verify` checks the earlier runs recorded in [web/evidence.json](web/evidence.json).

The app reads from public BSC testnet RPC endpoints. Override the command-line RPC with `BSC_TESTNET_RPC`. Browser wallet actions go directly to the deployed contracts.

## Tech stack

| Layer | Tools |
| --- | --- |
| Contracts | Solidity 0.8.28, `@fhevm/solidity` 0.14.9 with `ZamaBscConfig`, Foundry with `@fhevm/forge` |
| Encryption in the browser | `@zama-fhe/sdk` 3.10.0 for encrypted inputs, user decryption and public decryption proofs |
| Wallet | Reown AppKit 1.8.24 (WalletConnect, injected wallets) with ethers 6 |
| Frontend | Vite 7, plain ES modules, no framework |
| Hosting | Vercel and GitHub Pages |

## Project layout

```text
src/        BlindFill.sol (registry, quotes, settlement), TestCounterparties.sol (test customer and lenders)
test/       Foundry tests with Zama's cleartext FHE stack
scripts/    deployment and onchain verification tooling
legacy/     the earlier single-wallet runner, kept for history; not part of the browser app
web/        Dashboard, Live desk (Supplier/Customer/Lender/Auditor), Docs, chain adapter and Node tests
```

## Limits and mainnet path

This is an unaudited testnet prototype, not a credit guarantee. It trusts the customer to use consistent records, authenticate the supplier and repay. Collusion, a different customer account, inconsistent references or financing outside this registry can bypass the duplicate check. A released invoice is not permanently blacklisted. Invoices have no enforceable due date, and there is no timeout once a repayment is sent: if its proof can never be published, the pledge stays locked.

Each customer has 64 slots including pending checks. A local isolated confirmation against 63 existing pledges used 9,917,162 FHE cost units and about 3.77 million EVM gas. Those are local measurements, not testnet fees. The comparison tree limits sequential depth, but total work still grows with the number of pledges.

Before BNB Smart Chain mainnet: remove the test counterparties, bind customer identities to verified accounting systems, add credit underwriting and default handling, audit the contracts and use a reviewed confidential settlement asset. Variable invoice amounts already work. Larger panels need bounded quote batches; larger registries need multi-transaction checks with reservations that prevent concurrent duplicate funding.

## License

MIT. See [LICENSE](LICENSE). Fonts: Geist and Fraunces under the SIL Open Font License.
