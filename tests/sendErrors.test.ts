import { beforeEach, describe, expect, test } from 'bun:test'
import { BaseError, ContractFunctionExecutionError, erc20Abi, HttpRequestError, InternalRpcError, UnknownRpcError, MethodNotSupportedRpcError, UserRejectedRequestError, WaitForTransactionReceiptTimeoutError, type Address } from 'viem'
import { parseTxError, sanitizeDetail } from '../src/lib/errors'
import { runUsdcSend, SingleFlight, type SendState } from '../src/lib/sendFlow'
import { preflightGas, waitForAllowance, withGasMargin } from '../src/lib/sendPreflight'
import { TxFlowError } from '../src/lib/confirmTx'
import { findPendingDuplicate, ledgerAdd, ledgerSetStatus, resetLedger } from '../src/lib/txLedger'

const W = '0x26eff17acb6932f197adbc1aa493b9bf64c04968'
const TO = '0x5bacb7e04a2b3b5ae45be89d6a932d4cf7dae1ba'
const USDC = '0x3600000000000000000000000000000000000000'
const h = (n: number) => ('0x' + n.toString(16).padStart(64, '0')) as `0x${string}`

describe('payment errors are specific, never a generic "Something went wrong"', () => {
  test('a declined wallet prompt is a cancellation, nothing more', () => {
    const e = parseTxError(new UserRejectedRequestError(new Error('User rejected the request.')))
    expect(e.kind).toBe('rejected')
    expect(e.message).toContain('Nothing was sent')
  })

  test('a missing approval is not reported as a low balance', () => {
    const allowance = parseTxError(new Error('execution reverted: ERC20: transfer amount exceeds allowance'))
    expect(allowance.kind).toBe('allowance')
    expect(allowance.message).toContain('approval')
    const balance = parseTxError(new Error('execution reverted: ERC20: transfer amount exceeds balance'))
    expect(balance.kind).toBe('funds')
    expect(balance.message).toContain('Not enough USDC')
  })

  test('the contract being paused, a blocked address and the router rules each get their own message', () => {
    expect(parseTxError(new Error('The contract function "payTo" reverted. Error: EnforcedPause()')).kind).toBe('paused')
    expect(parseTxError(new Error('execution reverted: Blacklistable: account is blacklisted')).message).toContain('compliance block list')
    expect(parseTxError(new Error('reverted with custom error SelfPayment()')).message).toContain('own address')
    expect(parseTxError(new Error('reverted with custom error ZeroAmount()')).message).toContain('greater than zero')
    expect(parseTxError(new Error('reverted with custom error InvalidRecipient(0x00)')).message).toContain("can't receive")
  })

  test('a wallet that answers with an internal error is named as the wallet, with advice', () => {
    const e = parseTxError(new InternalRpcError(new Error('Internal JSON-RPC error.')))
    expect(e.kind).toBe('wallet')
    expect(e.message).toContain('Reconnect your wallet')
    expect(e.message).not.toBe('Something went wrong. Please try again.')
  })

  test('a lost WalletConnect session and an unsupported method are explained', () => {
    expect(parseTxError(new Error("No matching key. session topic doesn't exist: 4f2c")).message).toContain('connection was lost')
    expect(parseTxError(new MethodNotSupportedRpcError(new Error('method not supported'))).message).toContain("doesn't support")
  })

  test('RPC outages and timeouts are told apart from a failed payment', () => {
    expect(parseTxError(new HttpRequestError({ url: 'https://rpc.example/?_rpc_token=SECRET', status: 429 })).kind).toBe('network')
    const timeout = parseTxError(new WaitForTransactionReceiptTimeoutError({ hash: h(1) }))
    expect(timeout.kind).toBe('network')
    expect(timeout.message).toContain('Nothing was sent')
  })

  test('gas problems are named', () => {
    expect(parseTxError(new Error('intrinsic gas too low')).kind).toBe('gas')
    expect(parseTxError(new Error('max fee per gas less than block base fee')).kind).toBe('gas')
  })

  test("the router's own errors are understood even when they arrive as bare bytes", () => {
    expect(parseTxError(new Error('The contract function "payTo" reverted with the following signature:\n0x82987a24')).message).toContain('own address')
    expect(parseTxError(new Error('reverted with the following signature:\n0x1f2a2005')).message).toContain('greater than zero')
    expect(parseTxError(new Error('reverted with the following signature:\n0xd93c0665')).kind).toBe('paused')
  })

  test('the request viem prints inside an error (fee caps, gas, addresses) is never mistaken for the cause', () => {
    const noisy = new BaseError('Something broke in the wallet.', { metaMessages: ['Request Arguments:', '  from: 0x26Eff…4968', '  gas: 73098', '  maxFeePerGas: 29 gwei', '  maxPriorityFeePerGas: 5 gwei'] })
    const parsed = parseTxError(noisy)
    expect(parsed.kind).not.toBe('gas')
    expect(parsed.kind).toBe('unknown')
  })

  test('a wallet error that wagmi wraps as "contract function reverted" is still named as the wallet', () => {
    const wrapped = (cause: Error) =>
      new ContractFunctionExecutionError(cause as never, { abi: erc20Abi, functionName: 'approve', args: [TO as Address, 5000n], sender: W as Address, contractAddress: USDC as Address })
    const internal = parseTxError(wrapped(new InternalRpcError(new Error('Internal JSON-RPC error.'))))
    expect(internal.kind).toBe('wallet')
    expect(internal.message).toContain('Reconnect your wallet')
    expect(internal.message).toContain('could not prepare this transaction')
    expect(internal.message).not.toContain('reverted')
    expect(internal.detail).toContain('Internal JSON-RPC error')
    expect(internal.detail).not.toContain('reverted with the following reason')
    const odd = parseTxError(wrapped(new UnknownRpcError(new Error('Foo exploded in the wallet'))))
    expect(odd.kind).toBe('unknown')
    expect(odd.message).not.toContain('would fail on Arc')
    expect(odd.detail).toContain('Foo exploded in the wallet')
    const lost = parseTxError(wrapped(new UnknownRpcError(new Error("No matching key. session topic doesn't exist: 9f3a"))))
    expect(lost.message).toContain('connection was lost')
    const cancelled = parseTxError(wrapped(new UserRejectedRequestError(new Error('User rejected the request.'))))
    expect(cancelled.kind).toBe('rejected')
  })

  test('a revert viem has already decoded is read from its own fields, not only from the text', () => {
    const decoded = { name: 'ContractFunctionRevertedError', shortMessage: 'The contract function "payTo" reverted.', data: { errorName: 'SelfPayment' } }
    expect(parseTxError(decoded).message).toContain('own address')
    expect(parseTxError({ name: 'ContractFunctionRevertedError', shortMessage: 'reverted', reason: 'ERC20: transfer amount exceeds allowance' }).kind).toBe('allowance')
  })

  test('an error nothing recognises says so and keeps a sanitised technical line', () => {
    const e = parseTxError(new Error('Foo exploded at https://rpc.example/path?_rpc_token=SECRET&x=1 with 0x' + 'ab'.repeat(80)))
    expect(e.kind).toBe('unknown')
    expect(e.message).toContain('check your wallet activity')
    expect(e.message).not.toBe('Something went wrong. Please try again.')
    expect(e.detail).toBeDefined()
    expect(e.detail).not.toContain('SECRET')
    expect(e.detail).not.toContain('rpc.example')
    expect(e.detail).not.toContain('abababab')
    expect(e.detail!.length).toBeLessThanOrEqual(240)
  })

  test('sanitising removes links and tokens and handles odd input', () => {
    expect(sanitizeDetail('see https://a.b/c?token=zzz for more')).toBe('see [link] for more')
    expect(sanitizeDetail(undefined)).toBeUndefined()
    expect(sanitizeDetail('')).toBeUndefined()
  })
})

describe('the payment lifecycle reports each step and never fakes success', () => {
  const run = async (deps: Parameters<typeof runUsdcSend>[0]) => {
    const states: SendState[] = []
    const result = await runUsdcSend({ ...deps, onState: (s) => states.push(s) })
    return { result, states, last: states[states.length - 1] }
  }

  test('an approval then a payment is shown as two steps, with the approval hash kept', async () => {
    const { result, states } = await run({
      submit: async (progress) => {
        progress({ step: 'approve', twoStep: true })
        progress({ step: 'approve', approvalHash: h(10), twoStep: true })
        progress({ step: 'pay' })
        return h(11)
      },
      waitForReceipt: async () => ({ status: 'success', verified: true }),
      onState: () => undefined,
    })
    expect(result).toBe(h(11))
    expect(states.map((s) => `${s.stage}:${s.step ?? ''}`)).toEqual(['wallet:', 'wallet:approve', 'wallet:approve', 'wallet:pay', 'confirming:pay', 'success:pay'])
    expect(states.at(-1)?.approvalHash).toBe(h(10))
  })

  test('if the payment step fails after the approval, the approval hash is still shown and nothing is called a success', async () => {
    const { result, last } = await run({
      submit: async (progress) => {
        progress({ step: 'approve', approvalHash: h(10), twoStep: true })
        progress({ step: 'pay' })
        throw new InternalRpcError(new Error('Internal JSON-RPC error.'))
      },
      waitForReceipt: async () => ({ status: 'success', verified: true }),
      onState: () => undefined,
    })
    expect(result).toBeNull()
    expect(last.stage).toBe('error')
    expect(last.approvalHash).toBe(h(10))
    expect(last.hash).toBeUndefined()
    expect(last.error).toContain('wallet')
    expect(last.detail?.toLowerCase()).toContain('internal')
    expect(last.cancelled).toBeFalsy()
  })

  test('a declined payment prompt is a cancellation and carries no technical noise', async () => {
    const { last } = await run({
      submit: async () => { throw new UserRejectedRequestError(new Error('User rejected the request.')) },
      waitForReceipt: async () => ({ status: 'success', verified: true }),
      onState: () => undefined,
    })
    expect(last.cancelled).toBe(true)
    expect(last.detail).toBeUndefined()
  })

  test('a mined receipt without the expected transfer is never reported as success', async () => {
    const { result, last } = await run({ submit: async () => h(5), waitForReceipt: async () => ({ status: 'success', verified: false }), onState: () => undefined })
    expect(result).toBeNull()
    expect(last.stage).toBe('error')
    expect(last.hash).toBe(h(5))
  })

  test('a broadcast payment whose receipt cannot be read keeps its hash and warns before any resend', async () => {
    const { last } = await run({ submit: async () => h(6), waitForReceipt: async () => { throw new Error('rpc down') }, onState: () => undefined })
    expect(last.stage).toBe('error')
    expect(last.hash).toBe(h(6))
    expect(last.error).toContain('before sending again')
  })

  test('a double tap cannot start two payments', async () => {
    const flight = new SingleFlight()
    let started = 0
    const job = () => new Promise<number>((resolve) => { started++; setTimeout(() => resolve(started), 10) })
    const [a, b] = await Promise.all([flight.run(job), flight.run(job)])
    expect(started).toBe(1)
    expect([a, b].filter((x) => x === undefined)).toHaveLength(1)
  })
})

describe('pre-flight on Arc before the wallet is asked', () => {
  const client = (impl: () => Promise<bigint>) => ({ estimateContractGas: impl }) as never
  const call = { account: W as Address, address: USDC as Address, abi: [] as never, functionName: 'approve', args: [] as unknown[] }

  test('the gas limit handed to the wallet is the estimate plus a 30% margin', async () => {
    expect(withGasMargin(100_000n)).toBe(130_000n)
    expect(await preflightGas(client(async () => 55_000n), call)).toBe(71_500n)
  })

  test('a call that would revert is stopped with its reason, and the wallet is never opened', async () => {
    await expect(preflightGas(client(async () => { throw new Error('execution reverted: ERC20: transfer amount exceeds allowance') }), call)).rejects.toThrow('approval')
    await expect(preflightGas(client(async () => { throw new Error('execution reverted: ERC20: transfer amount exceeds balance') }), call)).rejects.toThrow('Not enough USDC')
    await expect(preflightGas(client(async () => { throw new Error('EnforcedPause()') }), call)).rejects.toThrow('paused')
  })

  test('an unreachable Arc node is reported as such, not as a payment failure', async () => {
    const error = preflightGas(client(async () => { throw new HttpRequestError({ url: 'https://rpc.example', status: 503 }) }), call)
    await expect(error).rejects.toThrow('Arc could not be reached')
    await expect(error).rejects.toBeInstanceOf(TxFlowError)
  })

  test('the payment waits until the approval is visible, then goes ahead', async () => {
    let reads = 0
    const ok = await waitForAllowance({} as never, W as Address, TO as Address, 5_000n, { sleep: async () => undefined, read: async () => (++reads < 4 ? 0n : 5_000n) })
    expect(ok).toBe(true)
    expect(reads).toBe(4)
  })

  test('an approval that never shows up stops the payment instead of sending it blind', async () => {
    const ok = await waitForAllowance({} as never, W as Address, TO as Address, 5_000n, { attempts: 3, sleep: async () => undefined, read: async () => 0n })
    expect(ok).toBe(false)
  })

  test('a failing read counts as "not yet", not as a crash', async () => {
    let reads = 0
    const ok = await waitForAllowance({} as never, W as Address, TO as Address, 5_000n, { sleep: async () => undefined, read: async () => { if (++reads < 3) throw new Error('rpc'); return 9_000n } })
    expect(ok).toBe(true)
  })
})

describe('a retry cannot pay twice', () => {
  beforeEach(() => resetLedger())
  const add = (n: number, extra: Partial<Parameters<typeof ledgerAdd>[0]> = {}) => ledgerAdd({ hash: h(n), wallet: W, kind: 'send', to: TO, token: USDC, amount: '5000', symbol: 'USDC', decimals: 6, ...extra })

  test('the same payment still pending is found, in any letter case', () => {
    add(1)
    expect(findPendingDuplicate(W, TO.toUpperCase().replace('0X', '0x'), USDC, '5000')?.hash).toBe(h(1))
  })

  test('another amount, another recipient or another token is a different payment', () => {
    add(1)
    expect(findPendingDuplicate(W, TO, USDC, '5001')).toBeUndefined()
    expect(findPendingDuplicate(W, '0x1111111111111111111111111111111111111111', USDC, '5000')).toBeUndefined()
    expect(findPendingDuplicate(W, TO, '0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1', '5000')).toBeUndefined()
  })

  test('once Arc settles it, sending the same payment again is allowed', () => {
    add(1)
    ledgerSetStatus(W, h(1), 'confirmed')
    expect(findPendingDuplicate(W, TO, USDC, '5000')).toBeUndefined()
    add(2)
    ledgerSetStatus(W, h(2), 'failed')
    expect(findPendingDuplicate(W, TO, USDC, '5000')).toBeUndefined()
  })

  test('an old pending record no longer blocks a new payment', () => {
    add(1)
    expect(findPendingDuplicate(W, TO, USDC, '5000', Date.now() + 31 * 60 * 1000)).toBeUndefined()
  })
})
