/**
 * Circle App Kit swaps on Arc Mainnet. The swap itself runs in Circle's SDK and is signed in the person's own wallet;
 * this module only validates inputs, asks for a live quote, runs the swap when the person clicks Swap, and reads the
 * result back from Arc. Nothing here is estimated locally and nothing is simulated.
 */
import { erc20Abi, isAddressEqual, parseEventLogs, type Address, type EIP1193Provider, type Log } from 'viem'
import type { AppKit, SwapEstimate } from '@circle-fin/app-kit'
import { parseTxError } from '@/lib/errors'
import { buildCircleAdapter, loadCircleChains } from '@/lib/circle'

/** The chain name App Kit uses for Arc Mainnet. */
export const SWAP_CHAIN = 'Arc' as const

/** Circle documents that on Arc, App Kit swaps accept only these three tokens. */
export type SwapAlias = 'USDC' | 'EURC' | 'CIRBTC'
const ALIASES: Record<string, SwapAlias> = { usdc: 'USDC', eurc: 'EURC', cirbtc: 'CIRBTC' }

/** The App Kit alias for a token symbol, or undefined when Circle does not swap it on Arc. */
export function circleSwapAlias(symbol: string | undefined | null): SwapAlias | undefined {
  return symbol ? ALIASES[symbol.toLowerCase()] : undefined
}

export const SLIPPAGE_PRESETS_BPS = [50, 100, 300] as const
export const SLIPPAGE_DEFAULT_BPS = 100
export const SLIPPAGE_MAX_BPS = 1_000
/** Above this many units of a stablecoin the person is warned that a mainnet swap moves real funds. */
export const LARGE_AMOUNT = 100

export type SwapInputProblem = 'same-token' | 'unsupported' | 'amount' | 'slippage'

/** Cheap checks that never need the network: the pair, the amount text and the slippage. Returns a plain-words problem or null. */
export function checkSwapInput(i: { tokenIn?: string; tokenOut?: string; amountText: string; slippageBps: number }): { problem: SwapInputProblem; message: string } | null {
  const a = circleSwapAlias(i.tokenIn)
  const b = circleSwapAlias(i.tokenOut)
  if (!a || !b) return { problem: 'unsupported', message: 'Circle swaps USDC, EURC and cirBTC on Arc. Pick one of those.' }
  // On Arc, USDC is both the gas asset and the ERC-20: swapping it with itself is a no-op and is never routed.
  if (a === b) return { problem: 'same-token', message: 'Choose two different tokens.' }
  if (!/^\d+(\.\d+)?$/.test(i.amountText.trim()) || Number(i.amountText) <= 0) return { problem: 'amount', message: 'Enter an amount greater than zero.' }
  if (!Number.isInteger(i.slippageBps) || i.slippageBps < 1 || i.slippageBps > SLIPPAGE_MAX_BPS) return { problem: 'slippage', message: `Slippage must be between 0.01% and ${SLIPPAGE_MAX_BPS / 100}%.` }
  return null
}

export interface FeeLine {
  kind: 'provider' | 'gas' | 'other'
  token: string
  amount: string
  label: string
}

/** Fee lines exactly as Circle reports them, labelled for display. Zero and missing amounts are dropped. */
export function normalizeFees(fees: SwapEstimate['fees'] | undefined): FeeLine[] {
  const out: FeeLine[] = []
  for (const f of fees ?? []) {
    if (!f.amount || Number(f.amount) <= 0) continue
    const kind = f.type === 'provider' ? 'provider' : f.type === 'gas' ? 'gas' : 'other'
    out.push({ kind, token: f.token, amount: f.amount, label: kind === 'provider' ? 'Swap provider fee' : kind === 'gas' ? 'Network fee (gas)' : 'Fee' })
  }
  return out
}

export interface CircleSwapQuote {
  tokenIn: SwapAlias
  tokenOut: SwapAlias
  amountIn: string
  slippageBps: number
  /** What Circle expects to deliver, and the least it will accept (the swap fails below this). */
  estimatedOutput: string
  minimumOutput: string
  fees: FeeLine[]
  fetchedAt: number
}

let kitPromise: Promise<AppKit> | undefined
/** App Kit is large, so it loads only when the Circle tab is used. */
export function getSwapKit(): Promise<AppKit> {
  kitPromise ??= import('@circle-fin/app-kit').then(({ AppKit }) => new AppKit())
  return kitPromise
}

/** The adapter App Kit signs with: the connected wallet's own provider, never a key held by the app. */
export async function swapAdapter(provider: EIP1193Provider) {
  return buildCircleAdapter(provider, await loadCircleChains())
}
export type SwapAdapter = Awaited<ReturnType<typeof swapAdapter>>

export interface SwapRequest {
  tokenIn: SwapAlias
  tokenOut: SwapAlias
  amountIn: string
  slippageBps: number
}

/** A live quote from Circle for the Arc pair. Keyless: no API key is ever sent from the browser. */
export async function quoteCircleSwap(adapter: SwapAdapter, r: SwapRequest): Promise<CircleSwapQuote> {
  const kit = await getSwapKit()
  const e = await kit.estimateSwap({ from: { adapter, chain: SWAP_CHAIN }, tokenIn: r.tokenIn, tokenOut: r.tokenOut, amountIn: r.amountIn, config: { slippageBps: r.slippageBps } })
  return { ...r, estimatedOutput: e.estimatedOutput.amount, minimumOutput: e.stopLimit.amount, fees: normalizeFees(e.fees), fetchedAt: Date.now() }
}

export interface CircleSwapOutcome {
  txHash: `0x${string}`
  /** What Circle reported; the amount actually received is read from the receipt, not from this. */
  reportedOut?: string
}

/** Runs the swap. Call ONLY from the click on the Swap button, after the quote was shown. The wallet asks for each signature. */
export async function runCircleSwap(adapter: SwapAdapter, r: SwapRequest): Promise<CircleSwapOutcome> {
  const kit = await getSwapKit()
  // Circle applies this slippage limit to the swap, so a price that moves past it makes the swap fail instead of filling badly.
  const result = await kit.swap({ from: { adapter, chain: SWAP_CHAIN }, tokenIn: r.tokenIn, tokenOut: r.tokenOut, amountIn: r.amountIn, config: { slippageBps: r.slippageBps } })
  if (!/^0x[0-9a-fA-F]{64}$/.test(result.txHash)) throw new Error('Circle did not return a transaction hash for this swap.')
  return { txHash: result.txHash as `0x${string}`, reportedOut: result.amountOut }
}

/** Total of `token` that the wallet received in this receipt. This, not Circle's report, is what proves a swap paid out. */
export function receivedFromLogs(logs: readonly Log[], token: Address, wallet: Address): bigint {
  const own = logs.filter((l) => l.address.toLowerCase() === token.toLowerCase())
  return parseEventLogs({ abi: erc20Abi, eventName: 'Transfer', logs: own, strict: false })
    .filter((l) => l.args.to && isAddressEqual(l.args.to, wallet))
    .reduce((sum, l) => sum + (l.args.value ?? 0n), 0n)
}

/** Plain-words explanation of a failed quote or swap, with the wallet's or SDK's own line kept for support. */
export function describeSwapError(error: unknown): { message: string; detail?: string; cancelled: boolean } {
  const parsed = parseTxError(error)
  const text = `${(error as { shortMessage?: string; message?: string } | null)?.shortMessage ?? ''} ${(error as Error | null)?.message ?? ''}`.toLowerCase()
  if (parsed.kind === 'rejected') return { message: parsed.message, cancelled: true }
  if (/not supported|unsupported|no route|route not found|no liquidity/.test(text)) {
    return { message: 'Circle has no route for this pair or amount on Arc right now. Nothing was sent. Try a smaller amount, another pair, or the Uniswap tab.', detail: parsed.detail, cancelled: false }
  }
  if (/slippage|min(imum)? (amount|output)|price (moved|changed)|stop.?limit|too little received/.test(text)) {
    return { message: 'The price moved past your slippage limit, so the swap did not go through. Get a fresh quote and try again.', detail: parsed.detail, cancelled: false }
  }
  if (/rate limit|429|too many requests/.test(text)) {
    return { message: 'Circle is rate limiting quotes from this browser. Wait a few seconds and try again.', detail: parsed.detail, cancelled: false }
  }
  return { message: parsed.message, detail: parsed.detail, cancelled: false }
}
