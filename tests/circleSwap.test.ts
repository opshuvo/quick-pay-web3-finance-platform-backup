import { describe, expect, test } from 'bun:test'
import { encodeAbiParameters, encodeEventTopics, erc20Abi, type Log } from 'viem'
import { checkSwapInput, circleSwapAlias, describeSwapError, normalizeFees, receivedFromLogs, SLIPPAGE_DEFAULT_BPS, SLIPPAGE_MAX_BPS } from '../src/lib/circleSwap'

const W = '0x26eff17acb6932f197adbc1aa493b9bf64c04968'
const OTHER = '0x5bacb7e04a2b3b5ae45be89d6a932d4cf7dae1ba'
const EURC = '0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1'
const USDC = '0x3600000000000000000000000000000000000000'
const transfer = (token: string, from: string, to: string, value: bigint): Log =>
  ({ address: token, topics: encodeEventTopics({ abi: erc20Abi, eventName: 'Transfer', args: { from: from as `0x${string}`, to: to as `0x${string}` } }), data: encodeAbiParameters([{ type: 'uint256' }], [value]), blockNumber: 1n, logIndex: 0, transactionHash: '0x' + '11'.repeat(32), transactionIndex: 0, blockHash: '0x' + '22'.repeat(32), removed: false }) as Log

describe('which tokens Circle swaps on Arc', () => {
  test('only USDC, EURC and cirBTC, whatever the capitalisation', () => {
    expect(circleSwapAlias('USDC')).toBe('USDC')
    expect(circleSwapAlias('eurc')).toBe('EURC')
    expect(circleSwapAlias('cirBTC')).toBe('CIRBTC')
    for (const s of ['WETH', 'USDT', 'DAI', 'NATIVE', '', undefined, null]) expect(circleSwapAlias(s as string)).toBeUndefined()
  })
})

describe('swap input checks run before any quote is requested', () => {
  const ok = { tokenIn: 'USDC', tokenOut: 'EURC', amountText: '1.5', slippageBps: SLIPPAGE_DEFAULT_BPS }
  test('a valid request passes', () => expect(checkSwapInput(ok)).toBeNull())
  test('the same token on both sides is refused, so a USDC to USDC no-op is never routed', () => expect(checkSwapInput({ ...ok, tokenOut: 'USDC' })?.problem).toBe('same-token'))
  test('a token Circle does not swap on Arc is refused', () => {
    expect(checkSwapInput({ ...ok, tokenOut: 'WETH' })?.problem).toBe('unsupported')
    expect(checkSwapInput({ ...ok, tokenIn: undefined })?.problem).toBe('unsupported')
  })
  test('amounts must be plain positive decimals', () => {
    for (const bad of ['', '0', '0.0', '-1', '1e3', 'abc', '1,5', '.5', '1.']) expect(checkSwapInput({ ...ok, amountText: bad })?.problem).toBe('amount')
    expect(checkSwapInput({ ...ok, amountText: '0.000001' })).toBeNull()
  })
  test('slippage stays within sane limits', () => {
    expect(checkSwapInput({ ...ok, slippageBps: 0 })?.problem).toBe('slippage')
    expect(checkSwapInput({ ...ok, slippageBps: SLIPPAGE_MAX_BPS + 1 })?.problem).toBe('slippage')
    expect(checkSwapInput({ ...ok, slippageBps: 12.5 })?.problem).toBe('slippage')
    expect(checkSwapInput({ ...ok, slippageBps: SLIPPAGE_MAX_BPS })).toBeNull()
  })
})

describe('fees are shown exactly as Circle reports them', () => {
  test('provider and gas fees are labelled, zero and empty ones dropped', () => {
    const fees = normalizeFees([
      { type: 'provider', token: 'USDC', amount: '0.0002' },
      { type: 'gas', token: 'USDC', amount: '0.0236' },
      { type: 'provider', token: 'USDC', amount: '0' },
      { type: 'swap', token: 'EURC', amount: '' },
      { type: 'other', token: 'EURC', amount: '0.01' },
    ] as never)
    expect(fees.map((f) => `${f.kind}:${f.amount}${f.token}`)).toEqual(['provider:0.0002USDC', 'gas:0.0236USDC', 'other:0.01EURC'])
    expect(fees[0].label).toBe('Swap provider fee')
    expect(fees[1].label).toBe('Network fee (gas)')
  })
  test('no fees at all is an empty list, not an invented zero', () => {
    expect(normalizeFees(undefined)).toEqual([])
    expect(normalizeFees([])).toEqual([])
  })
})

describe('what the wallet received is read from the receipt, never taken from the quote', () => {
  test('only transfers of the output token to the wallet count, and they add up', () => {
    const logs = [transfer(EURC, OTHER, W, 400_000n), transfer(EURC, OTHER, W, 600_000n), transfer(EURC, W, OTHER, 5_000_000n), transfer(EURC, OTHER, OTHER, 9_000_000n), transfer(USDC, OTHER, W, 7_000_000n)]
    expect(receivedFromLogs(logs, EURC, W as `0x${string}`)).toBe(1_000_000n)
    expect(receivedFromLogs(logs, USDC, W as `0x${string}`)).toBe(7_000_000n)
  })
  test('a swap that paid nothing to the wallet reads as zero', () => {
    expect(receivedFromLogs([transfer(EURC, W, OTHER, 1n)], EURC, W as `0x${string}`)).toBe(0n)
    expect(receivedFromLogs([], EURC, W as `0x${string}`)).toBe(0n)
  })
})

describe('failures are explained in words', () => {
  test('declining in the wallet is a cancellation, not an error', () => {
    const e = describeSwapError(Object.assign(new Error('User rejected the request.'), { code: 4001 }))
    expect(e.cancelled).toBe(true)
    expect(e.message).toContain('cancelled')
  })
  test('no route, slippage and rate limits each get their own message', () => {
    expect(describeSwapError(new Error('WETH is not supported on Arc by SDK')).message).toContain('no route')
    expect(describeSwapError(new Error('Swap reverted: slippage exceeded')).message).toContain('slippage limit')
    expect(describeSwapError(new Error('HTTP 429 too many requests')).message).toContain('rate limiting')
  })
  test('an unrecognised failure never claims success and never says only "Something went wrong"', () => {
    const e = describeSwapError(new Error('Foo exploded'))
    expect(e.cancelled).toBe(false)
    expect(e.message).not.toBe('Something went wrong. Please try again.')
    expect(e.detail).toContain('Foo exploded')
  })
})
