# Legacy single-wallet tooling

Before BlindFill used a separate wallet for each role, one wallet ran whole invoices against the test customer and test lenders in `src/TestCounterparties.sol`. This folder keeps that runner so the earlier testnet history can be traced and reproduced. The browser app does not import it.

- `server/`: HTTP service that ran three invoices per request. `railpack.json` and `server/Dockerfile` still start it (`npm run serve:demo`).
- `demo.mjs`: runs the same invoices from the command line (`npm run demo`).
- `audit.mjs`: checks what an auditor wallet can read on the published funded invoice (`npm run demo:audit`).

The test contracts stay in `src/` because they are deployed on BSC testnet: the app's test-token claim uses them, and older invoices that name them can still be opened and finished in the Live desk.
