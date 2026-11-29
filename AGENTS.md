# Quick Pay

> Built with Arc Studio

Project memory for future agents and developers.

## What this app does

Quick Pay is a USDC payment and finance app for Arc Mainnet (chain 5042): send, receive, scan to pay, payment requests, split payments, swap (Uniswap), bridge (Across), history, analytics, and a payment request registry contract.

## Tech stack

- Frontend: React 18, Vite, TypeScript, Tailwind, wagmi v2, viem, ConnectKit
- Backend: Bun server in `server/` (Vite proxies `/api/*` to it, prefix stripped), PostgreSQL via `DATABASE_URL`
- Contracts: Solidity 0.8.28 + Foundry, `contracts/QuickPayRegistry.sol`, tests in `contracts/test/`
- Chain facts come from `src/onchain-facts.ts`, money math from `src/onchain-money.ts`. Never edit those generated files.

## Key rules

- Never fake quotes, balances, routes, history or success states. A swap is "success" only after its receipt; a bridge is "Complete" only after the destination fill transaction was read back as successful.
- No automatic transactions. Every financial action goes through a confirmation sheet.
- API keys (Uniswap, Across) live only in server env. The browser calls `/api/uniswap/*` and `/api/across/*`.
- Approvals are exact-amount, built by Quick Pay, never taken from API calldata.
- The preview proxy drops custom `x-*` headers: auth uses the `Authorization` header.

## Where things are

- Swap: `src/pages/Swap.tsx`, `src/hooks/useSwapQuote.ts`, `src/hooks/useSwapExecution.ts`, `src/lib/uniswap/` (`api.ts`, `apiValidate.ts`, `executeApi.ts` for the Trading API engine; `arc.ts`, `execute.ts` for direct on-chain Uniswap), `server/uniswap.ts`
- Bridge: `src/pages/Bridge.tsx`, `src/components/BridgeTracker.tsx`, `src/lib/across.ts`, `server/across.ts`
- Verified Swap/Bridge activity: `server/activity.ts` (table `defi_activity`), `src/lib/activity.ts`, `src/components/ActivityList.tsx`. History labels (`server/protocols.ts`) prefer these verified records over address heuristics.
- History indexer: `server/indexer.ts` (USDC Transfer logs, backfill toward block 0)
- Payment requests: `server/requests.ts`; sign-in: `shared/session.ts`

## Notes for testing

- `bun run test` (unit), `bun run test:smoke` (live backend), `bun run test:render` (DOM render of every screen).
- Arc native USDC emits mirror Transfer logs from a system address; receipt parsing must ignore it (see `server/activity.ts`).
- The public Arc RPC rate-limits; the indexer and verification calls back off and retry.

## Deployed contracts

- QuickPayRegistry on Arc Mainnet (5042): `0x3920870225841408E5bfcADA83d1b50F5fcCa58b` (deployed by the owner from their own wallet; also listed in `deployments/arc-mainnet.json`). Read from the chain: uses USDC `0x3600000000000000000000000000000000000000`, owner `0x26Eff17ACB6932F197ADbc1aA493b9BF64C04968`, not paused, 0 requests at last check.
- The app uses it through `VITE_QUICKPAY_REGISTRY_ADDRESS` in the local, gitignored `.env`. Not independently audited.

- QuickPayRouter (`contracts/QuickPayRouter.sol`, `payTo(recipient, amount, reference)`): written and tested. The owner's own deployment on Arc Mainnet (5042) is `0x1593C6fdEAB15228c90da354913a919fDA08b7E4` (read from the chain: uses official USDC `0x3600...0000`, not paused; wired via `VITE_QUICKPAY_ROUTER_ADDRESS` in the gitignored `.env`; not independently audited). When `VITE_QUICKPAY_ROUTER_ADDRESS` is set and `src/hooks/useRouter.ts` confirms it on Arc (code, official USDC, not paused), Send/Pay use approve (exact amount) + `payTo` instead of a direct USDC transfer, so the explorer shows the router as the destination. Unset means plain transfers.

## Transaction confirmation rules

- Never call `waitForTransactionReceipt` directly for a money flow. Use `confirmTx` (`src/lib/confirmTx.ts`): it rejects cancelled or replaced transactions, follows speed-ups and keeps the hash when the outcome is unknown. Audit notes are in `docs/transaction-audit.md`.
- A broadcast transaction whose outcome is unknown must never offer a blind retry (it could pay, swap or bridge twice).

## Arc RPC rules (history)

- Browser log reads go through `arcLogsLane` / `arcReadLane` in `src/lib/arcRpc.ts`; never call `eth_getLogs` against the Arc RPC outside them. The node limits log ranges and request rate (measurements and root cause in `docs/rpc-reliability.md`).

## Contract wiring in this sandbox

`.env` (gitignored) sets `VITE_QUICKPAY_ROUTER_ADDRESS` and `VITE_QUICKPAY_REGISTRY_ADDRESS` to the owner's deployments listed above, so the production build routes payments through the router. Vite bakes them in at build time: a build made without `.env` sends plain USDC transfers. Restart the dev server after changing `.env`.

## History reads Arc's system Transfer log

Plain native sends of USDC (a wallet's "send" with a value) emit only a Transfer from the system address `0xfff…fffe` in the 18-decimal native view, with no log from the USDC contract. ERC-20 transfers emit both. History therefore reads the system log and converts the amount to 6 decimals (`src/lib/chainHistory/native.ts`), which also removes double counting. The relay uses it with `v=2` (older app versions without `v` still get the USDC contract log). The history cache is version 2 so every device rescans once. The optional Postgres indexer in `server/` still reads the USDC contract log only.

## Pending and failed transactions

`src/lib/txLedger.ts` is a device-local record of what this wallet signed (Send, Pay request, Swap, bridge deposit on Arc). A failed transaction writes no logs and a pending one has none yet, so only this record can show them. History lists them with a Pending or Failed badge (`local: true`), leaves them out of every total, and replaces them with the scanned row once the chain scan lists the same hash. `ChainHistory.reconcileLedger` reads their receipts; a signed transaction the node no longer knows after 10 minutes becomes Failed. It is not shown in server mode (Postgres indexer).

## Instant history for in-app transactions

After Send, Pay request, Split, Registry actions, Swap and a bridge deposit on Arc are confirmed, `recordConfirmedTx` (`src/lib/chainHistory/record.ts`) reads the receipt and lists its USDC transfers, swap or bridge immediately (`ChainHistory.ingestConfirmed`). A bridge delivered to Arc is marked as a bridge fill from `BridgeTracker`. Swaps and bridges in another token get one History row with their own token (`symbol`, `decimals`) that is left out of the USDC totals. In tests call `ingestConfirmed`, never `trackConfirmed`: it starts the background scan.

## History relay (Vercel)

- `public/api/arc-logs.js` is a Vercel serverless function (copied into `dist/api/` by the build). It returns one wallet's USDC transfer logs for a fixed 10,000-block window, cached for a year once the window is finished. `src/lib/chainHistory/edge.ts` reads it first and falls back to the RPC when it is missing (local preview, other hosts) or busy. Do not add a `functions` block to `public/vercel.json`: it stopped the function from being detected on the last deploy. Details in `docs/rpc-reliability.md`.

## Performance notes

- The wallet picker (ConnectKit) is NOT in the first download: `src/components/WalletButton.tsx` is a plain button, `WalletModalMount` loads `WalletModalHost` on idle/first touch/tap. Do not import `connectkit` anywhere else.
- Screens load through `src/routes.ts` (also prefetched when a nav link is pointed at). Keep new heavy libraries behind dynamic `import()`.
- Measure with `bunx vite build` then `bun run perf:report`. Results: `docs/performance-report.md`.

## To run

```bash
bun install
bun run server
bun run dev
```

## Deployments

- QuickPayRouter (Arc Mainnet, chain 5042): 0x1593C6fdEAB15228c90da354913a919fDA08b7E4. Set via VITE_QUICKPAY_ROUTER_ADDRESS in .env. Provided by the owner; not deployed or verified by Arc Studio. The app only routes sends through it after live checks on Arc.

## Neon Glass UI and history status tabs

- Design tokens live in `src/index.css` (dark default, light available). Fonts: Sora (display) and Manrope (body). Dashboard pieces are in `src/components/dashboard.tsx`.
- History tabs All / Sent / Received / Pending / Failed / Swap / Bridge are in `src/components/TransferExplorer.tsx`. `status` is a history filter; Pending and Failed come only from the device ledger (`src/lib/txLedger.ts`), also when a history server is in use (`useHistory`).
- Sandbox: Postgres runs in Docker (`postgres` container, volume `pgdata`), `DATABASE_URL` is in the gitignored `.env`. The backend is started with `ARC_RPC_URL=https://rpc.mainnet.arc.io bun run server` because the Studio RPC proxy refused the backend.
- `.env` also sets VITE_QUICKPAY_REGISTRY_ADDRESS to the registry above.

## Explorer links

All transaction and address links use Arc's official explorer (`https://explorer.arc.io/tx/{hash}`, `/address/{address}`, Blockscout), taken from `src/onchain-facts.ts` through `ARC_EXPLORER` in `src/lib/arc.ts`, and open in a new tab. (They briefly pointed at arc.etherscan.io; the owner switched back.)

## Bridge providers (Across, LI.FI, Circle)
- `0x1593C6fdEAB15228c90da354913a919fDA08b7E4` is the QuickPayRouter (set as `VITE_QUICKPAY_ROUTER_ADDRESS`), NOT the registry. The registry is `0x3920870225841408E5bfcADA83d1b50F5fcCa58b` (created at block 28830240, `VITE_QUICKPAY_REGISTRY_FROM_BLOCK`).
- Circle's USDC bridge uses CCTP V2 through the App Kit SDK, loaded on demand (`src/lib/circle.ts`, UI in `src/components/CircleBridge.tsx`). Chains come from the SDK registry, fees from `estimateBridge`. Status (`src/lib/circleStatus.ts`) is Complete only when the destination mint receipt is read from the destination chain. A stopped transfer is stored on the device and resumed with the SDK's retry, never re-burned.
- Across and LI.FI go through `/api/across/*` and `/api/lifi/*`; if no backend answers, `src/lib/across.ts` and `src/lib/lifi.ts` call the providers' public APIs directly from the browser. LI.FI route discovery is shared in `shared/lifiRoutes.ts`.
- `bun run test:bridge-live` runs read-only live checks against Arc Mainnet.

## Design system (Midnight Glass)
- Tokens live in `src/index.css` (`--bg`, `--accent`, `--grad`, `--grad-btn`, dark and light). Do not hardcode palette colours in components.
- Motion kit at the end of `src/index.css` uses transform and opacity only; the reduced-motion rule turns it all off. New motion must follow that.
- `Logo.tsx` is the Q mark (rings, arch, tail); `Splash.tsx` shows once per session; `StatusRing.tsx` renders wallet, pending, success and failed states from real wallet and receipt state only; `BridgeProgress.tsx` has `BridgeFlow` (source to destination).

## History backend (indexer, cursors, pending)
- Reads are database-only with keyset cursors (`server/history.ts`, `nextCursor`); the tip sync is background. Router/Registry events: `server/events.ts`. Pending records and receipt reconciliation: `server/pending.ts`, saved from the app by `src/lib/pendingSync.ts` when `ledgerAdd` records a new submission.
- Local database: Docker container `quickpay-db` (named volume `quickpay_pgdata`), `DATABASE_URL` in `.env`. Restart the backend after changing `.env`.
- `bun run test:history-live` verifies speed, pagination, dedupe and pending reconciliation against the running backend.

## Instant History (client)
- `src/hooks/useHistory.ts`: `historyQueryOptions` is the single read definition. The last confirmed first page per wallet and view is kept in localStorage (`quickpay.history.v1:<wallet>`, 12 views max, never pending rows) and shown while the live read runs. Switching tabs shows the matching rows of the previous view (`narrowRows`) instead of a blank list.
- `TransferExplorer` prefetches the next page and the other tabs; `AppShell` prefetches History, Sent and Received when a wallet connects. Search applies itself after a 300 ms pause.
- Server: `getHead` falls back to the newest indexed block when Arc is unreachable, so History keeps answering from the database. `server/rpc.ts` re-reads a quoted `.env` correctly after a 401.

## Visual design
- Institutional look (Stripe and Circle in spirit): navy dark, white light, one blue accent (`--accent`, `--accent-btn` for button fills), Inter for text and JetBrains Mono for addresses. No gradients, glass, blur or glow: surfaces are solid with 1px borders, motion is quiet (fades under 300 ms, bars growing in).
- All colours are tokens at the top of `src/index.css` (`:root` and `[data-theme='light']`); old names such as `--cyan` and `--glow` map to the accent or a quiet tint. `tests/theme.test.ts` checks contrast in both themes and that buttons and accents stay solid.
- History uses `TxTable` on wide screens and `TxRow` list on phones (same data).

## Circle App Kit swap
- Swap page has two tabs: Circle App Kit (default, `src/components/CircleSwap.tsx`, `src/lib/circleSwap.ts`) and the original Uniswap swap (`UniswapSwap` in `src/pages/Swap.tsx`, unchanged). The tab choice is kept in localStorage.
- Circle swaps run keyless in the browser: no API key, secret or env var is needed or used. On Arc the SDK accepts only USDC, EURC and cirBTC. A swap starts only from the click on the Swap button after a live quote is shown; success needs Arc's receipt to show the output token reaching the wallet.
- Swaps are recorded in History through the device ledger and the receipt (the server's swap recorder only knows Uniswap's router).
