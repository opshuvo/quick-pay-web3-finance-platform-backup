/**
 * Live, read-only checks of Circle's App Kit swap on Arc Mainnet: real quotes from Circle's service and the receipt logic
 * against a real Arc receipt. No wallet signs anything and no funds can move (a throwaway adapter with no balance is used,
 * and only estimateSwap is called). Run: bun tests/circleSwap.live.ts
 */
import { createViemAdapterFromPrivateKey } from '@circle-fin/adapter-viem-v2'
import { createPublicClient, http, type Address, type Hash } from 'viem'
import { generatePrivateKey } from 'viem/accounts'
import { quoteCircleSwap, receivedFromLogs, type SwapAdapter } from '../src/lib/circleSwap'

let passed = 0
const failed: string[] = []
const check = (ok: boolean, s: string) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${s}`); if (ok) passed++; else failed.push(s) }

const adapter = createViemAdapterFromPrivateKey({ privateKey: generatePrivateKey() }) as unknown as SwapAdapter

for (const [tokenIn, tokenOut] of [['USDC', 'EURC'], ['EURC', 'USDC'], ['USDC', 'CIRBTC']] as const) {
  const q = await quoteCircleSwap(adapter, { tokenIn, tokenOut, amountIn: '1.00', slippageBps: 100 }).catch((e: Error) => e)
  if (q instanceof Error) { check(false, `${tokenIn} to ${tokenOut} quote: ${q.message.split('\n')[0]}`); continue }
  check(Number(q.estimatedOutput) > 0, `${tokenIn} to ${tokenOut}: Circle quotes ${q.estimatedOutput} ${tokenOut}`)
  check(Number(q.minimumOutput) > 0 && Number(q.minimumOutput) < Number(q.estimatedOutput), `${tokenIn} to ${tokenOut}: the minimum received (${q.minimumOutput}) is below the estimate, as slippage requires`)
  check(q.fees.some((f) => f.kind === 'provider') && q.fees.some((f) => f.kind === 'gas'), `${tokenIn} to ${tokenOut}: fees reported (${q.fees.map((f) => `${f.kind} ${f.amount} ${f.token}`).join(', ')})`)
}

// Tighter slippage must raise the guaranteed minimum.
const loose = await quoteCircleSwap(adapter, { tokenIn: 'USDC', tokenOut: 'EURC', amountIn: '1.00', slippageBps: 300 })
const tight = await quoteCircleSwap(adapter, { tokenIn: 'USDC', tokenOut: 'EURC', amountIn: '1.00', slippageBps: 50 })
check(Number(tight.minimumOutput) > Number(loose.minimumOutput), `0.5% slippage guarantees more (${tight.minimumOutput}) than 3% (${loose.minimumOutput})`)

// A token Circle does not swap on Arc by symbol is refused by the SDK itself (our own checks stop it earlier).
const { getSwapKit } = await import('../src/lib/circleSwap')
const kit = await getSwapKit()
const weth = await kit.estimateSwap({ from: { adapter: adapter as never, chain: 'Arc' }, tokenIn: 'USDC', tokenOut: 'WETH', amountIn: '1.00' } as never).then(() => 'quoted', (e: Error) => e.message)
check(/not supported/i.test(weth), `WETH is not swappable on Arc through Circle ("${String(weth).split('\n')[0].slice(0, 70)}")`)

// The receipt logic on a real Arc transaction: wallet 0x6f57… really received 138.678960 EURC and 2100.531406 USDC in it.
const TX = '0xc85bd5606a24a587aa2b4658ffeae2305a49025529ce4a7530db1dfd1535dedc' as Hash
const TO = '0x6f57b4c22155cef09f17184c954f227ff0493742' as Address
const client = createPublicClient({ transport: http('https://rpc.mainnet.arc.io/') })
const receipt = await client.getTransactionReceipt({ hash: TX })
check(receivedFromLogs(receipt.logs, '0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1', TO) === 138_678_960n, 'a real receipt: the EURC the wallet received is read exactly (138.678960)')
check(receivedFromLogs(receipt.logs, '0x3600000000000000000000000000000000000000', TO) === 2_100_531_406n, 'a real receipt: the USDC the wallet received is read exactly (2100.531406)')
check(receivedFromLogs(receipt.logs, '0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1', '0x1111111111111111111111111111111111111111') === 0n, 'a wallet that received nothing reads as zero')

console.log(`\n${passed} passed, ${failed.length} failed`)
process.exit(failed.length ? 1 : 0)
