import type { Abi, Address, PublicClient } from 'viem'
import { TxFlowError } from '@/lib/confirmTx'
import { parseTxError } from '@/lib/errors'
import { routerAllowance } from '@/lib/routerSend'

/** Extra gas on top of Arc's own estimate, so a wallet never has to guess and a small state change can't run the call out of gas. */
export function withGasMargin(estimate: bigint): bigint {
  return (estimate * 130n + 99n) / 100n
}

interface Call {
  account: Address
  address: Address
  abi: Abi
  functionName: string
  args: readonly unknown[]
}

/**
 * Simulates the exact call on Arc BEFORE the wallet is asked to sign, and returns the gas limit to hand to the wallet.
 * A call that would revert is stopped here with the reason in plain words (paused contract, missing approval, low balance,
 * blocked address, ...), so the person never meets a generic wallet error and never signs a transaction that cannot succeed.
 * The wallet still shows its own confirmation: this adds a check, it removes none.
 */
export async function preflightGas(client: Pick<PublicClient, 'estimateContractGas'>, call: Call): Promise<bigint> {
  try {
    const estimate = await client.estimateContractGas(call)
    return withGasMargin(estimate)
  } catch (error) {
    const parsed = parseTxError(error)
    if (parsed.kind === 'network') {
      throw new TxFlowError('Arc could not be reached to check this payment first, so it was not sent. Try again in a moment.')
    }
    throw new TxFlowError(parsed.kind === 'unknown' ? `Arc could not simulate this transaction, so it was not sent.${parsed.detail ? ` (${parsed.detail})` : ''}` : parsed.message)
  }
}

interface WaitOptions {
  attempts?: number
  intervalMs?: number
  sleep?: (ms: number) => Promise<void>
  read?: (client: PublicClient, owner: Address, router: Address) => Promise<bigint>
}

/**
 * After an approval is mined, waits until Arc's nodes report the allowance. A wallet that talks to a node a block behind would
 * otherwise simulate the payment without the approval and fail with a generic error.
 */
export async function waitForAllowance(client: PublicClient, owner: Address, router: Address, amount: bigint, options: WaitOptions = {}): Promise<boolean> {
  const attempts = options.attempts ?? 20
  const interval = options.intervalMs ?? 750
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const read = options.read ?? routerAllowance
  for (let i = 0; i < attempts; i++) {
    try {
      if ((await read(client, owner, router)) >= amount) return true
    } catch {
      // A read that fails is just "not yet": try again.
    }
    if (i < attempts - 1) await sleep(interval)
  }
  return false
}
