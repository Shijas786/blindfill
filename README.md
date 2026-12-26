# BlindFill

**Get paid before your customer pays you.** A supplier invites three lenders to quote on an unpaid invoice. The cheapest funded offer within the supplier's limit wins, and the invoice stays pledged in BlindFill until repayment is proven or the winning lender releases it.

[Open app](https://blindfill-invoices.vercel.app/) · [Dashboard](https://blindfill-invoices.vercel.app/#/dashboard) · [Live desk](https://blindfill-invoices.vercel.app/#/live) · [Docs](https://blindfill-invoices.vercel.app/#/docs) · [Pages mirror](https://shijas786.github.io/blindfill/)

Runs on BNB Smart Chain testnet (97) with Zama FHE and Zama's six-decimal test token, **cUSDCMock**. Use fictitious invoices only.

## The problem

Suppliers often wait weeks to be paid, so they borrow against the invoice. The same invoice can be pledged to two lenders, and neither would know. A shared public registry would catch that, but it would also expose invoice amounts and what a supplier pays to borrow, and let outsiders test guesses about specific invoices.

BlindFill checks for the duplicate and picks the cheapest lender while the fingerprint, amount and fees stay encrypted. It does not hide who is involved: the supplier, customer and lender wallets on each invoice are public.

## Check it in two minutes, no wallet needed

1. Open [invoice 35](https://blindfill-invoices.vercel.app/#/live/35) and press **Verify this invoice**. Within about 15 seconds you should see five verified steps, from submission to repayment.
2. Open [invoice 36](https://blindfill-invoices.vercel.app/#/live/36) and press the same button. You should see a signed refusal, and that no lender funded it.

| Invoice 35: repaid | Invoice 36: refused, never funded |
| --- | --- |
| ![Invoice 35 verified on BSC testnet: accepted, funded by lender 2 and repaid](docs/screenshots/invoice-35.png) | ![Invoice 36 verified on BSC testnet: refused, with no funding or repayment, and the reason private](docs/screenshots/invoice-36.png) |

| Invoice | What the chain shows | Receipts |
| --- | --- | --- |
| 35: repaid | Accepted, funded by lender 2, repaid by the customer, pledge released | [accepted](https://testnet.bscscan.com/tx/0x5f8eb91a73dc9c2b2bc7823b527bf3597dc1e58934f798f9e10d622f8344f48a) · [settled](https://testnet.bscscan.com/tx/0xfa45e4b29458bd1462e64bf719ac853451b2fff29d07267ef1fbd5e9a42693f0) · [repaid](https://testnet.bscscan.com/tx/0x8d757c8909294a714c9e0f68a62423656cddff77596aafac2eac4a6b2d4f7adb) · [released](https://testnet.bscscan.com/tx/0x2955f7a5294ea472194fe32200de60f2f3ede4702195fa7cb3f74084607d4212) |
| 36: refused | Compared with one open pledge, then refused before any lender could quote | [compared](https://testnet.bscscan.com/tx/0x914f0c716ae381ecd00ffcfea2082943555a6aa7edafcde88987e53f59d25ae8) · [refused](https://testnet.bscscan.com/tx/0xdb1ef14b1acbe93f4f5743ac3f8193512ea4f310d78971d33d7505e0a192460b) |

The page reads the contract and rechecks the Zama KMS signature on each published result. It cannot tell you **why** invoice 36 was refused or what the losing lenders bid on invoice 35. Those stay encrypted: only the supplier and customer can decrypt a refusal reason, and only the lender who made a losing bid can decrypt it.

## How it works

1. **Confirm.** The supplier submits an encrypted invoice fingerprint, amount and maximum fee. The customer submits its own encrypted copy from its books. Without that second copy there is no funding.
2. **Reserve.** The contract compares both copies and checks every open pledge for that customer in one transaction. A new, matching invoice is reserved and opens for quotes. Anything else is refused.
3. **Fund.** Each lender sends one sealed fee and escrows the full invoice amount. The lowest eligible fee wins. The supplier is paid the amount less the fee, and losing lenders are refunded in the same transaction.
4. **Repay.** The customer pays the full amount to the winning lender. A signed result showing the payment cleared marks the invoice **Repaid** and releases the pledge.

The winning lender can also release a funded pledge itself, for example after being paid outside BlindFill. That marks the invoice **Released**, not Repaid. It proves no payment and says nothing about whether the debt was settled or forgiven. The customer can no longer repay that invoice through BlindFill.

Deadlines, ties and refunds are covered in the [wallet guide](web/README.md#deadlines-ties-and-refunds).

## What stays private

| Encrypted | Public |
| --- | --- |
| Invoice fingerprint and amount | Supplier, customer and lender wallets, and timing |
| Supplier's maximum fee | Accepted or refused |
| Every lender's fee | Which lenders quoted and which one won |
| Advance, refunds and repayment amounts | Whether repayment cleared, or the lender released the pledge |
| Reason for a refusal | Auditor grants and the number of pledges compared |

| Role | What it can decrypt |
| --- | --- |
| Supplier | Its own inputs, the refusal reason, the winning fee and the advance |
| Customer | The refusal reason; it already has its own books |
| Invited lender | The accepted amount and its own fee, escrow and refund; the winner also sees the advance |
| Auditor | Amount, winning fee and advance on one funded invoice, after a permanent grant from the supplier ([example](https://testnet.bscscan.com/tx/0x304ff6d6703c2040e6aebe26ec97e2bba02fbdb546756a2decce82274cd7e25b)) |

Wallets are **not anonymous**. Anyone can see which supplier, customer and lender wallets share an invoice, and public outcomes can hint at bounds on fees.

## Why it needs FHE

A public invoice hash would catch duplicates, but anyone who can guess the customer, supplier and reference could compute it and look for a match. The fees are harder still: they come from three competing lenders, and none of them should have to show a bid to the others or to an auctioneer.

With FHE the contract compares the encrypted fingerprints directly:

```solidity
hits[compared++] = FHE.eq(_pledges[customer][i], fingerprint); // one per open pledge
hits[i] = FHE.or(hits[2 * i], hits[2 * i + 1]);                 // folded as a tree
```

A refused invoice reserves an encrypted zero, so the registry never shows which check failed.

| Step | FHE operations | Code |
| --- | --- | --- |
| Match both copies | `eq`, `and`, `gt`, `ne` | [confirm](https://github.com/Shijas786/blindfill/blob/23c214a7c97ca69fad20674d504768816e24ccbd/src/BlindFill.sol#L192-L197) |
| Find duplicates | `eq`, `or` | [_alreadyPledged](https://github.com/Shijas786/blindfill/blob/23c214a7c97ca69fad20674d504768816e24ccbd/src/BlindFill.sol#L390-L406) |
| Reserve or refuse | `select` | [confirm](https://github.com/Shijas786/blindfill/blob/23c214a7c97ca69fad20674d504768816e24ccbd/src/BlindFill.sol#L199-L206) |
| Check the fee limit and escrow | `min`, `le`, `eq` | [submit](https://github.com/Shijas786/blindfill/blob/23c214a7c97ca69fad20674d504768816e24ccbd/src/BlindFill.sol#L175), [quote](https://github.com/Shijas786/blindfill/blob/23c214a7c97ca69fad20674d504768816e24ccbd/src/BlindFill.sol#L253-L256) |
| Pick the lowest fee | `lt`, `select` | [close](https://github.com/Shijas786/blindfill/blob/23c214a7c97ca69fad20674d504768816e24ccbd/src/BlindFill.sol#L267-L277) |
| Pay the supplier | `sub`, confidential transfer | [settle](https://github.com/Shijas786/blindfill/blob/23c214a7c97ca69fad20674d504768816e24ccbd/src/BlindFill.sol#L309) |
| Accept only signed results | `makePubliclyDecryptable`, `checkSignatures` | [_checkPublic](https://github.com/Shijas786/blindfill/blob/23c214a7c97ca69fad20674d504768816e24ccbd/src/BlindFill.sol#L421-L426) |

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

The contract checks a Zama KMS signature before it acts on a decision, a winner or a repayment. Nobody can settle with a made-up result.

## Claims you can check

| Claim | Proof |
| --- | --- |
| An accepted invoice was funded, repaid and released | [Invoice 35](https://blindfill-invoices.vercel.app/#/live/35) on BSC testnet |
| A refused invoice was never funded | [Invoice 36](https://blindfill-invoices.vercel.app/#/live/36) on BSC testnet |
| The same invoice can't be pledged twice at once | `testSameInvoiceToOtherLendersIsRefused`, `testRacingConfirmationsAcceptOnlyOne` |
| The lowest eligible fee wins | `testCheapestLenderPaysTheSupplier`, `testUnderfundedLenderCannotWin` |
| Forged or reused results are rejected | `testForgedAndStaleProofsAreRejected` |
| Only the published results are public | `testOnlyResultsArePublic`, `testOnlyNamedPartiesReadFees` |

The tests are in [test/BlindFill.t.sol](test/BlindFill.t.sol).

## Deployed contracts (BSC testnet, chain 97)

| Contract | Address | Role |
| --- | --- | --- |
| BlindFill | [`0xE503…60eA`](https://testnet.bscscan.com/address/0xE503eE5706e19095FaA03E713637Aa7F701760eA) · [Sourcify](https://repo.sourcify.dev/97/0xE503eE5706e19095FaA03E713637Aa7F701760eA/) | Registry, sealed quotes, settlement, repayment, auditor grants |
| Token claim contract | [`0x02B7…d73b`](https://testnet.bscscan.com/address/0x02B79a93345A3d46e5d931501b9EAb97CfF8d73b) · [Sourcify](https://repo.sourcify.dev/97/0x02B79a93345A3d46e5d931501b9EAb97CfF8d73b/) | Wraps and delivers cUSDCMock for wallet claims |
| cUSDCMock | [`0xbD87…9e78`](https://testnet.bscscan.com/address/0xbD875FBC6048461f703691793049Da082CeF9e78) | Zama's official confidential test USDC, six decimals |

## Run an invoice with your own wallets

You need five wallets: a supplier, a customer and three lenders. Each needs [tBNB for gas](https://www.bnbchain.org/en/testnet-faucet).

1. **Lenders and customer:** in Dashboard, press **Claim 1M test tokens**, then **Authorize BlindFill for 24h**.
2. **Supplier:** in the Live desk, press **Encrypt & submit** and share the invoice ID.
3. **Customer:** open the ID and press **Encrypt customer copy**. Any wallet can then press **Publish signed decision**.
4. **Lenders:** press **Encrypt fee & prefund**. Once all three have quoted, or the 15-minute window ends, any wallet can press **Close quotes**, then **Verify winner & settle**.
5. **Customer:** press **Send repayment**. Any wallet can then press **Publish signed repayment result**, which releases the pledge if the payment cleared.

## Run and test locally

Use Node 22.12+ and Git. Foundry is pinned through npm. The first build downloads the Solidity compiler.

```sh
npm ci
npm test                         # 32 contract tests with Zama's local cleartext stack
npm run build                    # contracts, ABI comparison, web app
node --test web/tests/*.test.mjs # 166 wallet, proof, HTTP and UI tests
npm run verify                   # rechecks the runs in web/evidence.json on BSC testnet
npm run dev
```

Set `BSC_TESTNET_RPC` to use another RPC for the command-line tools.

Built with Solidity 0.8.28, `@fhevm/solidity`, Foundry, `@zama-fhe/sdk`, Reown AppKit, ethers 6 and Vite. Contracts are in `src/`, the app is in `web/`, and `legacy/` holds the earlier single-wallet runner, which the app doesn't use.

## Limits

This is an unaudited testnet prototype, not a credit guarantee.

- **It trusts the customer** to keep consistent records, know the supplier and repay.
- **The duplicate check covers this registry only.** Collusion, a second customer wallet, a different reference or financing elsewhere can bypass it.
- **Once a pledge ends, the same invoice can be pledged again.** There is no permanent blacklist.
- **Invoices have no enforceable due date.** If a repayment is sent but its proof can never be published, the pledge stays locked.
- **Each customer has 64 pledge slots,** including pending checks. Checking against 63 pledges took 9,917,162 FHE cost units and about 3.77 million gas in a local test, not on testnet.

## Path to mainnet

- Bind customer wallets to verified businesses and their accounting systems.
- Add credit underwriting and default handling.
- Audit the contracts and remove the test counterparties.
- Settle in a reviewed confidential asset.
- Support more lenders with batched quotes, and larger registries with multi-transaction checks that still block concurrent duplicates.

## License

MIT. See [LICENSE](LICENSE). Fonts: Geist and Fraunces under the SIL Open Font License.
