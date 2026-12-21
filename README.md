# BlindFill

**Sealed quotes, public fills.** A merchant needs 100 EURC and asks three dealers for a USDC price. Each dealer quotes once, under encryption. The merchant's maximum price (the cap) is also encrypted. The contract picks the cheapest funded quote at or under the cap and settles both legs in one transaction. The only price-derived value ever decrypted in public is the winning slot number, or 0 for no fill. Addresses, timing and who bid stay public metadata.

Live on BSC testnet (chain 97) with [Zama FHEVM](https://docs.zama.ai/protocol).

**Test tokens on BSC testnet.** EURC and USDC in this README and the app are display labels for two demo tokens deployed by this project. They are not real Circle assets, are not issued or backed by Circle, and have no monetary value; anyone can claim them from a public faucet. The deployed contracts are unchanged: only the UI and documentation labels use these names.

**[Open the app](https://blindfill.vercel.app/)** · [Receipts](https://blindfill.vercel.app/#/receipts) · [Mirror on GitHub Pages](https://shijas786.github.io/blindfill/) · [Contract](src/BlindFill.sol) · [Tests](test/BlindFill.t.sol)

![BlindFill auction board](docs/screenshots/auction.png)

## Judge quickstart

1. [Open the app](https://blindfill.vercel.app/). In **Public**, press **Undercut 1¢** to set your price one cent under the best rival, then press **Submit public quote** and watch the last dealer win by one cent. The undercut button only fills in the amount; nothing is quoted until you submit.
2. Switch to **Sealed**. Every switch draws fresh hidden quotes and a fresh hidden cap, so the one-cent trick stops working.
3. Go to **Onchain receipts** and press **Verify against chain** on a record. No wallet is needed.
4. Optional: press **Connect wallet** in the header and use the **Live desk** with four separate test wallets (see [Live wallet walkthrough](#live-wallet-walkthrough)).

## Real fills on chain

All three records come from [web/evidence.json](web/evidence.json). Anyone can re-check them with `npm run verify` (read only, no keys).

| Order | Result | What happened | Settlement |
| --- | --- | --- | --- |
| 3 | **Filled, slot 2 · four separate wallets** | Run on the public Live desk with four separate MetaMask accounts: the merchant opened it, and each dealer encrypted and sent its own ask from its own wallet. Slot 2 had the lowest eligible ask and won. Slot 3 quoted above the cap, so it was ineligible and got its EURC back. | [settle tx](https://testnet.bscscan.com/tx/0x84ea7d561649eb6bf5b9aff2d9e3edaa65d8273d8b84c94ca1a4403b8ea2de3e) |
| 2 | **Filled, slot 2** | All three dealers quoted under the cap. Slots 2 and 3 tied at the lowest ask. The lower slot wins ties, so slot 2 sold the lot and slot 3 got its EURC back. | [settle tx](https://testnet.bscscan.com/tx/0x26d83cf1fe5337337f3a61617ba975b31155c3a7aaaf355bb1b3de8c71eefe4d) |
| 1 | **No fill, all refunded** | Slots 1 and 2 quoted above the cap. Dealer 3 never bid and timed out at the deadline. Nobody qualified, so the merchant's USDC and both dealers' EURC went back in full. | [settle tx](https://testnet.bscscan.com/tx/0xef4240f6b3190f8e44d5e99f2e6cbabd7d912c1e415b6a5dc79853a4650381cd) |

<details>
<summary>Full transaction trail</summary>

- Order 3 (filled, Live desk, four wallets): [open](https://testnet.bscscan.com/tx/0xe62a663f2d6ccc9a22e750028945e3825bb73eccd547c8e6174a3ecdc6474f23) · [bid 1](https://testnet.bscscan.com/tx/0x588c0f50cf5cb1e7376bb166bb9d72b243cccf73860ab4dc73cee7080b0eeadd) · [bid 2](https://testnet.bscscan.com/tx/0x4ebbb80d77edc0002681b68da755accb4e0c3f99af2fdb8775b99e5e5db57d14) · [bid 3](https://testnet.bscscan.com/tx/0xfeebf0927f87fd28272bbfca69046c63f3abd4262247536e8f1d95b95b911528) · [close](https://testnet.bscscan.com/tx/0x256a3bb0e7c513aacbc7bcd5de24a38c311ba5e8acaa39de625726a0c70ef271) · [settle](https://testnet.bscscan.com/tx/0x84ea7d561649eb6bf5b9aff2d9e3edaa65d8273d8b84c94ca1a4403b8ea2de3e)
- Order 2 (filled): [open](https://testnet.bscscan.com/tx/0xa2c1a56dadbf4b2a6355434fd0230660e603d083b139b35f05e2d76af264ca76) · [bid 1](https://testnet.bscscan.com/tx/0x304a35ac047390ca1205f144c275665d31d6521d9c392924fe6d7ec30bae6482) · [bid 2](https://testnet.bscscan.com/tx/0x6900d10d633d4868436bc95f6fe7dea2fe9fdacab179241124d7e8deb3bcdd7b) · [bid 3](https://testnet.bscscan.com/tx/0xc81e4a7e27510cab1efd5ca1a792aee719989e22fa3f9f5e6ccd64f546bc1c37) · [close](https://testnet.bscscan.com/tx/0x389d9f54666a8f57789e60001b410a0abaea56f6c81cc5515e2d9ffd961dc7a0) · [settle](https://testnet.bscscan.com/tx/0x26d83cf1fe5337337f3a61617ba975b31155c3a7aaaf355bb1b3de8c71eefe4d)
- Order 1 (refunded): [open](https://testnet.bscscan.com/tx/0xa73b8055ef4fb7961ecd538700c2ac886e6c9b3f91ef9ca6d46dfa8c13c7dbfc) · [bid 1](https://testnet.bscscan.com/tx/0xe5c698de28401935db7c51ec07ffad7f47f9b7fb9aeb61d1095b76ccb5efd558) · [bid 2](https://testnet.bscscan.com/tx/0x9736954dd32fb2cf47e12f499a075560f1e933f7dbb75766915b6daf31321b7c) · [close](https://testnet.bscscan.com/tx/0xd1d8f09fc7168d0d62f955e8ae44d1ef5f2d13a9669a8b986c0e9318c3b9200e) · [settle](https://testnet.bscscan.com/tx/0xef4240f6b3190f8e44d5e99f2e6cbabd7d912c1e415b6a5dc79853a4650381cd)

</details>

**What the public proof certifies, and what it does not.** The KMS proof certifies one thing: the encrypted comparison produced *this* winner slot for *this* order. It does not certify the scenario labels or the hidden numbers. "Tie between slots 2 and 3" and "order 1 quotes above the cap" describe the inputs the scenario script chose. On chain those inputs stay encrypted. You can check that slot 2 won and that slot 3 placed a bid. You cannot check from public data that slots 2 and 3 tied. Only parties with decryption rights can confirm their own values.

### Contracts

All three are exact matches on Sourcify.

| Contract | Address |
| --- | --- |
| BlindFill | [0x39d03eB641ff5a7Cf3DfA3613a946c891C58F1d7](https://repo.sourcify.dev/97/0x39d03eB641ff5a7Cf3DfA3613a946c891C58F1d7) |
| EURC (demo test token, not Circle) | [0xD0c350049a8764eA96B888FBC8CC29423f812C63](https://repo.sourcify.dev/97/0xD0c350049a8764eA96B888FBC8CC29423f812C63) |
| USDC (demo test token, not Circle) | [0x8fD19a7eE39a27F1dA3E71fB25A7190EFF2BB805](https://repo.sourcify.dev/97/0x8fD19a7eE39a27F1dA3E71fB25A7190EFF2BB805) |

Compiler: solc 0.8.28, cancun, optimizer 200. Runtime hash pinned in [web/evidence.json](web/evidence.json).

## The problem

In an open request for quotes, the first dealer to quote shows the price, and the others undercut it by a tick. A sealed auction run off chain needs someone trusted to hold every quote. A buyer also wants two more things: dealers should not learn how much it will pay, and neither side should be able to back out after winning.

BlindFill escrows both sides at the moment they commit:

- **Merchant:** locks an encrypted cap and escrows that much USDC.
- **Each dealer:** posts one encrypted ask and escrows the 100.00 EURC lot.
- **Settlement:** happens atomically. The winner gets its own ask, the merchant gets the EURC plus change in USDC (cap minus price), and losing dealers get their EURC back. If nobody qualifies, everyone is refunded.

Nobody can renege, because the funds are already in the contract.

## How it works

1. `open(dealers[3], deadline, maxPrice, proof)`: the merchant names three dealers. The window runs from 60 s to 7 days.
2. `bid(id, ask, proof)`: named dealers only, once each, before the deadline.
3. `close(id)`: anyone can call it once all three have bid or the deadline has passed. An FHE min/select over three fixed slots picks the winner. A strict `<` keeps the lower slot on ties. Only the winner slot (0 to 3, where 0 means no fill) is marked publicly decryptable.
4. `settle(id, winner, decryptionProof)`: anyone can call it. `FHE.checkSignatures` checks the Zama KMS proof against the stored result handle, then the contract moves the funds.
5. `expire(id)`: anyone can refund everyone once 24 hours have passed since close. `settle` has no deadline, so after 24 hours it is a race: whichever of `settle` or `expire` lands first wins, and the other then reverts.

A quote is eligible when `0 < ask <= cap`, the dealer's lot was fully funded, and the merchant was fully funded. Token transfers are all or nothing, so an underfunded party moves zero, never a partial amount. A no-fill means no quote was eligible, whether it was missing, zero, above the cap, or underfunded on either side.

## Privacy matrix

| Information | Merchant | Winning dealer | Losing dealer | Public |
| --- | --- | --- | --- | --- |
| Cap, budget | yes | no | no | no |
| Own ask, own funding, own refund | n/a | yes | yes | no |
| Losing asks | no | no | own only | no |
| Fill price | yes, after settle | yes | no | no |
| Change returned to merchant | yes | no | no | no |
| Winner slot (0 to 3) | yes | yes | yes | **yes** |
| Addresses, timing, who bid | yes | yes | yes | **yes** |

What people can still work out:

- **The outcome leaks a little.** The merchant learns the price it paid, and so learns that every other eligible ask was higher or equal. A losing dealer learns that some funded quote beat or tied its own, or that its own quote was ineligible. A no-fill tells everyone that no quote was eligible.
- **Metadata is public.** Party addresses, bid times, absent slots and the winning address all show up in events.
- **The faucets are public.** Mint amounts show up in events. The scenario script mints a fixed 500.00 USDC for every order, so the mint does not reveal the cap. Users who mint exactly their budget would reveal it.
- **Live desk references stay in the tab.** The **Your orders** list keeps only public references (order id, action, transaction hash) per account in this tab's session storage. Private balance checks and receipts are decrypted for the connected wallet only and are never saved.
- **These are not independent market participants.** Orders 1 and 2 were run by one local script that holds all four keys and knows every term. Order 3 went through the public Live desk with four separate wallets, so each cap and ask was encrypted in the browser by the wallet that sent it, but the same team operated all four wallets. Together they show the contract works end to end and across separate signers. They do not show how unrelated dealers would behave.

## Proof inspector

The [Receipts](https://blindfill.vercel.app/#/receipts) view and `npm run verify` run the same read-only check from [web/chain.js](web/chain.js) (`verifyEvidence`). No wallet or keys are needed. For each record it checks:

- RPC chain id is 97, and the contract runtime code hashes to the pinned value.
- The contract is bound to the published EURC and USDC demo tokens.
- The order's merchant, dealers, stage, winner, bid count and absent slots match the record.
- Each open, bid, close and settle transaction succeeded, came from the right sender, emitted the right event, and has a block and timestamp that match the record and fall in order.
- The settle calldata carries this order and winner, and a static call to the Zama KMS verifier confirms the signatures over that winner slot.

A record passes only if every check holds. [web/tests/proof.test.mjs](web/tests/proof.test.mjs) proves this offline. It mirrors each published record on a local mock RPC, confirms the untouched record verifies, then alters one field at a time: chain id, contract, order id, merchant, dealer order, winner (including the tied slot 3), outcome, winning dealer, absent slots, bid list, timestamps, blocks and transaction hashes. Every altered record comes back unverified and names the failing check. The test also covers a forged KMS answer and an RPC on the wrong chain.

## Edge cases covered on chain

The Foundry suite in [test/BlindFill.t.sol](test/BlindFill.t.sol) runs on the fhevm cleartext stack and covers:

- **Replay and stale proofs:** settling twice fails, because settlement changes the stage. A proof from another order fails, because it is bound to a different handle.
- **Deadlines:** late bids and bids after close revert. A missing dealer times out at the deadline. If no dealer shows up, the order is a no-fill. Expiry refunds everyone after the grace period.
- **Zero or underfunded bids:** a zero ask is never eligible. An ask equal to the cap is eligible. An underfunded dealer or merchant cannot fill.
- **Ties:** later-slot ties, first-versus-last ties and three-way ties all keep the lowest slot.
- **Permissions:** only allowed parties can read prices, the price stays private on a no-fill, unauthorized or repeat bidders are rejected, and foreign handles are refused.
- **HCU limits:** every transaction fits within Zama's homomorphic compute unit limits.

**Measured gas** (BSC testnet receipts for the published orders):

| Step | Order 2 (filled) | Order 1 (no fill) |
| --- | --- | --- |
| open | 895,949 | |
| bids (slots 1 / 2 / 3) | 857,950 / 843,175 / 845,424 | |
| close | 502,852 | |
| settle | 2,318,950 | 1,460,670 |

The scripts re-estimate every send and refuse to go over `BLINDFILL_MAX_GWEI` and `BLINDFILL_MAX_TBNB`.

## Practice mode vs the real path

The app opens on **Practice**, which needs no wallet. It is a local simulation of the same matching rules. Rival quotes and the cap live in the browser tab's memory, so nothing is encrypted and nothing touches a chain. The UI labels it that way.

The real path is [scripts/scenario.mjs](scripts/scenario.mjs) or the Live desk on the site. Both encrypt locally with the Zama SDK, send real transactions, fetch the KMS-signed result, and settle on chain.

### Live wallet walkthrough

You need four separate test accounts (one merchant, three dealers), each with a little tBNB for gas. Use **Onchain receipts > Live desk**.

1. **Connect** each account in turn with **Connect wallet**, either in the header (on every page) or on the Live desk. Both open the same Reown (WalletConnect) modal: scan the QR code with a mobile wallet, follow a mobile wallet link, or pick a browser wallet. The only network offered is BSC testnet (chain 97). Once connected, the header shows the short address; click it to jump to the Live desk, where **Disconnect** ends the session. With a WalletConnect session, switching accounts in the wallet rebinds the desk to the new account without another prompt; with an injected browser wallet, press **Connect wallet** again after switching. An action still in progress when the account changes stops with "Try again" and its result is not shown to the new account, so retry it from the new account.
2. **Claim test funds** from the public faucet: dealers claim 100.00 EURC, the merchant claims 110.00 USDC. Claims and amounts are public.
3. **Authorize**: dealers authorize EURC, the merchant authorizes USDC. This makes BlindFill a token operator for one day.
4. **Open** (merchant): enter the three dealer addresses and a cap of at most 110.00. The desk first checks your USDC balance privately, which asks for a decryption signature (not a transaction, no tBNB); a short balance stops before anything is sent. The cap is encrypted in the browser. A confirmed open means the order was submitted, not that the cap is funded.
5. **Note the order id** and share it with the dealers. It also appears under **Your orders · this wallet, this tab**: public references (order id, opened or bid, transaction link) kept per account for this browser tab only. It is not live history and holds no decrypted values.
6. **Bid** (each dealer): look up the order id and place an ask. The desk first checks your EURC balance privately the same way. The ask is encrypted in the browser. A confirmed bid means submitted, not funded: press **Check my escrow privately** to see whether your escrow covers the lot. The order view updates on its own while it is open or closed, so stage, bids and deadlines stay current without another lookup.
7. **Close** (anyone): after all three bids or once the deadline passes.
8. **Settle** (anyone): press **Publish winner & settle** to fetch the KMS-signed winner slot and move the funds.
9. **Decrypt** (each party): before settlement the button is **Check my escrow privately**; after it, **Decrypt my private receipt**. Together with **Decrypt my balances**, it shows only what that wallet may read.
10. **Revoke** EURC or USDC to end the operator approval now instead of waiting a day.

## Run it

Requires Node 22.12 or later. Foundry comes in through npm.

```sh
npm ci
npm run build                     # compile, ABI drift check, build web/ into dist/ (run before the tests)
npm test                          # Foundry tests on the fhevm cleartext stack
node --test web/tests/*.test.mjs  # UI logic and proof regression tests (needs out/ from the build)
npm run verify                    # read-only re-check of the published records
npm run dev                       # local app
```

Deploying and running scenarios are **dry runs by default**. Without the confirm flag they only print a gas quote:

```sh
BLINDFILL_REDEPLOY=yes npm run deploy               # quote only
npm run scenario:fill                               # quote only
BLINDFILL_CONFIRM=yes npm run scenario:nofill       # sends transactions
```

**Wallet connection config.** The site reads one build-time variable, `VITE_REOWN_PROJECT_ID`, a public Reown project id (from [dashboard.reown.com](https://dashboard.reown.com), with both `https://blindfill.vercel.app` and `https://shijas786.github.io` on its allowed domains). CI and Pages pass it from the GitHub Actions repository variable `vars.VITE_REOWN_PROJECT_ID`; it is never committed. The wallet metadata URL and icon come from the page the app is loaded from (without query or hash), so the site root on Vercel and `/blindfill/` on Pages each report their own address. For a local build, export it before `npm run dev` or `npm run build`. Without it, **Connect wallet** falls back to an injected browser wallet (such as a browser extension) and the WalletConnect QR and mobile options are unavailable. The Reown modules load only when someone presses **Connect wallet**, so Practice, order lookup and receipt verification never load them and never prompt a wallet.

**Fresh deploys need `BLINDFILL_REDEPLOY=yes`, even for a dry quote.** The published deployment is checked in through `web/evidence.json`, so without the flag `npm run deploy` stops at "Already deployed". A confirmed redeploy rewrites that evidence, so do it in a disposable checkout with no `*.local.json` files left from earlier runs.

Environment, read from the process only and never written or printed:

| Variable | Purpose |
| --- | --- |
| `BLINDFILL_DEPLOYER_KEY`, `BLINDFILL_MERCHANT_KEY`, `BLINDFILL_DEALER1_KEY` … `DEALER3_KEY` | Dedicated testnet accounts |
| `BLINDFILL_CONFIRM=yes` | Actually send (default is dry run) |
| `BLINDFILL_SPONSOR=yes` | Deployer tops up role accounts with tBNB, quoted first |
| `BLINDFILL_MAX_TBNB` (default 0.05), `BLINDFILL_MAX_GWEI` (default 5) | Spend and gas price ceilings. Scenario spend counts role gas, the tBNB value of sponsor top-ups and their gas, and what earlier runs already spent |
| `BSC_TESTNET_RPC` | Override the public RPC |
| `BLINDFILL_REDEPLOY=yes` | Replace the published deployment (required for any fresh deploy) |

Scripts resume from gitignored `*.local.json` state files, so you can rerun a step that was cut off. A scenario state file is bound to the merchant and dealer wallets (in slot order) it started with; a rerun with other keys stops before sending anything. If a role's operator approval expired before its open or bid was sent, the rerun sends a renewal first. The scenario state file (`scenario-<name>.local.json`) is the only place the demo cap and asks exist in clear. Keep it private. Only whitelisted public fields reach `web/evidence.json`, so it never holds handles, proofs, prices or keys. CI runs the Foundry tests, the build and the Node tests on every push.

**Hosting.** The primary site is [blindfill.vercel.app](https://blindfill.vercel.app/). Vercel serves the built `dist/` folder as static files only: the Vercel project has no Git integration and runs no build, so nothing deploys on push. Deploy it by hand from a clean build that has the Reown project id set. Set `REOWN_PROJECT_ID` in your shell to the public Reown project id first (for example `export REOWN_PROJECT_ID=...`):

```sh
npm ci
VITE_REOWN_PROJECT_ID="$REOWN_PROJECT_ID" npm run build
vercel deploy dist --project blindfill --prod
```

The [GitHub Pages mirror](https://shijas786.github.io/blindfill/) updates automatically: the Pages workflow builds and deploys `dist/` on every push to `main`. The build uses relative asset URLs, so the same `dist/` works at the Vercel root and under `/blindfill/`.

## Limits and the road to mainnet

- **Test value only.** `DemoConfidentialToken` is a test ledger with a public faucet. The EURC and USDC names are UI labels for its two deployments, not real Circle assets, and carry no monetary value. It uses ERC-7984-style names but is not an audited ERC-7984 token.
- **Fixed shape.** The contract supports one 100.00 EURC lot, exactly three named dealers, and integer cents.
- **Settlement depends on liveness.** Someone has to fetch the KMS result and call `settle`. After 24 hours anyone can `expire` instead, and the first of the two to land wins.
- **Verification depends on a public RPC.** If BSC testnet cannot be read, a receipt shows **Not confirmed**, which is not a mismatch; retry later. **Failed** means a check disagreed with chain state.
- **Metadata is not hidden**, as described above.
- **Not audited.**

Moving to mainnet would mean swapping the mock ledgers for wrapped confidential tokens (ERC-7984 over real stablecoins), letting the order size and the dealer set vary, adding a relayer or keeper for settlement, getting an audit, and deploying on a chain with a production Zama coprocessor and KMS. See [Zama's protocol docs](https://docs.zama.ai/protocol) for the supported networks.

## License

MIT © Shijas T. See [LICENSE](LICENSE).
