# Quick Pay

Quick Pay is a USDC payment and finance app for Arc Mainnet. Send, receive and scan to pay, create shareable payment requests, split bills, swap tokens through Uniswap, bridge with Across or LI.FI, and keep a searchable history of your wallet activity.

Built with [Arc Studio](https://studio.arc.io)

> Arc Mainnet moves real funds and transactions cannot be reversed. Review everything on testnet first, get an independent security review, and only then use real money. Nothing in this repository has had an independent audit.

## Features

- A landing page at the home address while no wallet is connected: what Quick Pay does, how it works, what it can and cannot guarantee, and a Connect wallet button that opens the normal wallet picker and then the dashboard. Every other address (including shared payment links) opens the app directly

- Wallet connection with wrong-network guidance for Arc Mainnet (chain ID 5042)
- Send USDC or EURC with a preview and explicit confirmation before every payment. USDC goes through the Quick Pay contract when it is verified; EURC is a direct token transfer. Gas on Arc is always paid in USDC and is shown before you confirm
- Receive with a QR code, and scan a QR code or paste a code to fill in payment details (scanning never sends anything)
- Payment links: requests in USDC or EURC with an optional reference, a shareable link and QR, and a Paid status that appears only after the payment is proven on Arc
- Batch payouts: paste or enter up to 50 recipients, review the total, and pay them one by one (each approved in your wallet) or, when your wallet reports it can, with a single approval. Every row shows Waiting, Pending, Confirmed, Failed or Unverified from Arc's receipt, a paused batch can be resumed without sending anything twice, and saved lists stay on your device
- Split payments built on payment requests
- Swap on Arc with Circle's App Kit (the default tab) or Uniswap. Circle swaps USDC, EURC and cirBTC with live quotes from Circle, the estimated output, the minimum received, Circle's fee lines, a slippage choice, and a wallet-signed swap whose result is read back from Arc's receipt before it is called a success. Uniswap keeps its own live quotes, route, price impact, exact approvals and quote expiry
- Bridge between Arc and other networks with Across, LI.FI or Circle's official USDC bridge (you pick the provider), using only routes the provider reports as available, with live fee estimates, arrival times and a progress tracker that shows Complete only after delivery is read back from the destination chain. A Circle transfer that stops part-way can be resumed from Bridge progress without burning twice. Without a Quick Pay backend, Across and LI.FI are reached directly from the browser
- Transaction history with Sent, Received, Pending and Failed tabs, search, filters, CSV export and verified Swap and Bridge categories
- Navigation grouped as Instant Pay, Payment Links, Payroll, Swap & Bridge and Activity; a dark theme with glass panels and glowing edges, a flat white light theme, an animated splash, animated transaction states and bridge progress, and reduced-motion support
- Analytics from your indexed history, with clear notes when history is still being backfilled
- A payment request and receipt contract (not deployed by default; the Smart Contracts page shows "Not Deployed" until you configure a real deployment)

## Appearance

Dark (navy) and Light (white), with one restrained blue accent, solid surfaces and hairline borders. The theme follows your device by default; choose System, Dark or Light from the top bar or Settings and the choice is remembered.

## Tech stack

React, Vite, TypeScript, Tailwind CSS, wagmi and viem, a Bun backend with PostgreSQL, Solidity with Foundry.

## Development

Prerequisites: [Bun](https://bun.sh), [Foundry](https://getfoundry.sh) (only for the contract), and a PostgreSQL database.

```bash
bun install
cp .env.example .env      # then fill in the values you need
bun run server            # backend on port 3001
bun run dev               # frontend on port 5173, proxies /api to the backend
```

### Environment variables

Server only (never exposed to the browser):

- `DATABASE_URL` PostgreSQL connection string for history, payment requests and verified swap/bridge activity. Without it the backend answers "The history database is not configured on this server." Tables are created on first start; see `docs/history-deployment.md` for a local Docker database and for production hosting
- `UNISWAP_API_KEY` Uniswap Trading API key. Optional: without it, Swap quotes and executes against Uniswap's pools directly on-chain and says so on screen
- `ACROSS_API_KEY`, `ACROSS_INTEGRATOR_ID` Optional Across credentials for production usage
- `LIFI_API_KEY`, `LIFI_INTEGRATOR` Optional LI.FI API key and integrator name (default `quickpay`). LI.FI works without a key at lower rate limits
- `ARC_RPC_URL` Optional Arc RPC override
- `RPC_PROXY_BASE_URL`, `RPC_PROXY_TOKEN`, `RPC_PROXY_CHAINS` Optional, provisioned by Arc Studio; outside Arc Studio the public Arc RPC is used
- `PORT` Backend port (default 3001)
- The backend also reads the public `VITE_QUICKPAY_REGISTRY_ADDRESS`, `VITE_QUICKPAY_ROUTER_ADDRESS` and `VITE_QUICKPAY_REGISTRY_FROM_BLOCK` (below) to index Router and Registry events
- `INDEXER_RANGE`, `INDEXER_RANGE_CEILING`, `INDEXER_MIN_INTERVAL_MS`, `INDEXER_MAX_PENDING_WALLETS` Optional history indexer tuning

Public (shipped to the browser, so never put secrets here):

- `VITE_GITHUB_URL`, `VITE_SOCIAL_X_URL`, `VITE_SOCIAL_DISCORD_URL`, `VITE_SOCIAL_TELEGRAM_URL` Optional https links shown in the landing page footer. A link appears only if its variable is set to a valid https URL. The GitHub link defaults to this project's repository and the X link defaults to https://x.com/quickpayxyz
- `VITE_EURC_ADDRESS` Optional override for the EURC address (Swap, Send, payment links and the backend's payment checks). By default Swap lists USDC, EURC, cirBTC and WETH using Circle's published Arc Mainnet addresses, each checked against its own contract
- `VITE_QUICKPAY_REGISTRY_ADDRESS` Address of your deployed QuickPayRegistry. Leave unset until a real deployment exists
- `VITE_QUICKPAY_ROUTER_ADDRESS` Address of your deployed QuickPayRouter. When set and confirmed on Arc, sends go through it (the explorer shows the Quick Pay contract); otherwise sends are plain USDC transfers
- `VITE_WALLETCONNECT_PROJECT_ID` Optional, enables WalletConnect

### Scripts

- `bun run dev` start the frontend
- `bun run server` start the backend
- `bun run check` lint and typecheck
- `bun run typecheck:server` typecheck the backend
- `bun run test` unit tests
- `bun run test:render` renders every screen in a DOM
- `bun run perf:report [dir]` prints first-visit download size of a production build (run `bunx vite build` first)
- `bun run test:smoke` live checks against a running backend (uses the real Arc RPC and Across API)
- `bun run test:history-live` live checks of history speed, cursor pagination, pending reconciliation and duplicates against a running backend and database
- `bun run test:swap-live` asks Circle's service for real USDC/EURC/cirBTC quotes on Arc and checks the receipt reading on a real Arc transaction (read-only, nothing is signed)
- `bun run test:payments-live` checks USDC and EURC payment requests against the running backend and settles one from a real EURC transfer on Arc, and proves the batch-payout receipt matching on a real Arc receipt (read-only)
- `bun run test:browser` drives the production build in a real Chromium on a phone and a desktop viewport, in light and dark: console errors, layout shift, tap sizes, text contrast, animation frame pacing, and a connected-wallet walk-through with a read-only wallet stand-in that rejects every signature. Needs `bunx vite preview --port 4173`, the backend on :3001 for the connected run, and Playwright's Chromium (`bunx playwright install chromium`)
- `bun run test:bridge-live` read-only live checks of Across, LI.FI and Circle against Arc Mainnet (sends nothing, needs no wallet)
- `bun run backend:url https://your-backend` points the production `/api/*` at your hosted backend (see `docs/history-deployment.md`)
- `bun run contracts:build`, `bun run contracts:test` build and test the contract
- `bun run contracts:abi` export the contract ABI to the frontend

### Build

```bash
bunx vite build
```

Serve `dist/` with a host that rewrites unknown paths to `index.html`, and run the backend separately with the same `/api` path routed to it.

## Hosting the backend (permanent history)

Without a backend, History, Activity and the totals are read straight from Arc by the browser: newest first, with a local cache on that device. The public Arc RPC rate-limits, so scanning back through the whole chain from a browser takes hours, and each new device repeats it. A backend with a persistent PostgreSQL database stores the history once for every device and is much faster. On Vercel, the build also deploys a small history relay (`api/arc-logs`) that serves a wallet's older USDC transfers from a shared cache, which makes a new device's first History load much faster without a backend. A `Dockerfile` for the backend is included. Setup steps, environment variables and checks are in `docs/history-deployment.md`.

## Contract deployment

`contracts/QuickPayRegistry.sol` is a non-custodial payment request registry. Deploy it yourself from a keystore or hardware wallet (never a raw private key):

```bash
export USDC=<official USDC address on Arc>
export REGISTRY_OWNER=<pause-rights address, ideally a multisig>
forge script contracts/script/DeployQuickPayRegistry.s.sol --rpc-url <Arc RPC> --account <keystore> --sender <deployer> --broadcast
```

To route ordinary sends through the Quick Pay contract, deploy `contracts/QuickPayRouter.sol` the same way with `contracts/script/DeployQuickPayRouter.s.sol` (set `USDC` and `ROUTER_OWNER`), then set `VITE_QUICKPAY_ROUTER_ADDRESS`.

Then set `VITE_QUICKPAY_REGISTRY_ADDRESS` and restart the frontend. The Smart Contracts page marks it deployed only after reading it from the chain and checking it uses the official USDC.
