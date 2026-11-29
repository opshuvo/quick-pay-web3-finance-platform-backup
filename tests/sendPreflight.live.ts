/**
 * Read-only checks of the send pre-flight against REAL Arc Mainnet state: the live router, the live USDC, your real address.
 * Nothing is signed or sent. Run: bun tests/sendPreflight.live.ts
 */
import { createPublicClient, erc20Abi, http, zeroHash, type Address, type Hash } from 'viem'
import { quickPayRouterAbi } from '../src/contracts/quickPayRouterAbi'
import { receiptHasRouterPayment, receiptHasTransfer, TxFlowError } from '../src/lib/confirmTx'
import { preflightGas } from '../src/lib/sendPreflight'
import { estimateRouterSendGas } from '../src/lib/routerSend'

const OWNER = (process.env.AUDIT_ADDRESS ?? '0x26Eff17ACB6932F197ADbc1aA493b9BF64C04968') as Address
const ROUTER = '0x1593C6fdEAB15228c90da354913a919fDA08b7E4' as Address
const USDC = '0x3600000000000000000000000000000000000000' as Address
const RECIPIENT = '0x5baCB7e04A2b3B5Ae45be89d6A932D4cF7DAE1bA' as Address
const REAL_PAYMENT = '0xb4c4b6bf3017e5f674d2a138a79f5b2b7fa06d20c3826308ab848881cd446f3a' as Hash // a real 0.003 USDC payment through the router

let passed = 0
const failed: string[] = []
const check = (ok: boolean, s: string) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${s}`); if (ok) passed++; else failed.push(s) }
const message = async (p: Promise<unknown>) => p.then(() => 'NO ERROR', (e: unknown) => (e instanceof TxFlowError ? e.message : `NOT A TxFlowError: ${(e as Error).message}`))

const client = createPublicClient({ transport: http('https://rpc.mainnet.arc.io/') })
const allowance = await client.readContract({ address: USDC, abi: erc20Abi, functionName: 'allowance', args: [OWNER, ROUTER] })
const balance = await client.readContract({ address: USDC, abi: erc20Abi, functionName: 'balanceOf', args: [OWNER] })
console.log(`  (your real state: balance ${balance}, router allowance ${allowance})`)

// 1. The approval step is simulated and gets a gas limit.
const approveGas = await preflightGas(client, { account: OWNER, address: USDC, abi: erc20Abi, functionName: 'approve', args: [ROUTER, 5000n] })
check(approveGas > 50_000n && approveGas < 200_000n, `the approval is simulated on Arc and gets a gas limit (${approveGas})`)

// 2. Paying before the approval is active is stopped, with the RIGHT reason (not "not enough USDC").
if (allowance < 5000n) {
  const m = await message(preflightGas(client, { account: OWNER, address: ROUTER, abi: quickPayRouterAbi, functionName: 'payTo', args: [RECIPIENT, 5000n, zeroHash] }))
  check(m.includes('approval') && !m.includes('Not enough USDC'), `payment before the approval is stopped as a missing approval: "${m.slice(0, 90)}…"`)
} else console.log('SKIP  an allowance is already in place, so the missing-approval case cannot be reproduced right now')

// 3. The router's own rules are explained in words.
const self = await message(preflightGas(client, { account: OWNER, address: ROUTER, abi: quickPayRouterAbi, functionName: 'payTo', args: [OWNER, 5000n, zeroHash] }))
check(self.includes('own address'), `paying your own address is stopped before the wallet opens: "${self.slice(0, 80)}"`)
const zero = await message(preflightGas(client, { account: OWNER, address: ROUTER, abi: quickPayRouterAbi, functionName: 'payTo', args: [RECIPIENT, 0n, zeroHash] }))
check(zero.includes('greater than zero'), `a zero amount is stopped before the wallet opens: "${zero.slice(0, 80)}"`)

// 4. A transfer larger than the balance is a low-balance message.
const tooMuch = await message(preflightGas(client, { account: OWNER, address: USDC, abi: erc20Abi, functionName: 'transfer', args: [RECIPIENT, balance + 1_000_000n] }))
check(tooMuch.includes('Not enough USDC'), `a transfer above the balance is a low-balance message: "${tooMuch.slice(0, 70)}"`)

// 5. Success is read from a real receipt: the token transfer AND the router's own event.
const receipt = await client.getTransactionReceipt({ hash: REAL_PAYMENT })
const payer = OWNER
check(receipt.status === 'success', 'the real payment succeeded on Arc')
check(receiptHasTransfer(receipt.logs, USDC, payer, RECIPIENT, 3000n), 'its exact USDC transfer is found in the receipt')
check(receiptHasRouterPayment(receipt.logs, ROUTER, payer, RECIPIENT, 3000n), "its PaymentSent event from the Quick Pay router is found")
check(!receiptHasRouterPayment(receipt.logs, ROUTER, payer, RECIPIENT, 3001n), 'a different amount is not accepted')
check(!receiptHasRouterPayment(receipt.logs, ROUTER, payer, '0x1111111111111111111111111111111111111111', 3000n), 'a different recipient is not accepted')
check(!receiptHasRouterPayment(receipt.logs, '0x2222222222222222222222222222222222222222', payer, RECIPIENT, 3000n), 'an event from another contract is not accepted')

// 6. The fee estimate is an honest upper bound of what the real approval + payment cost.
const approveTx = '0x7ec8b1f050' // prefix only; the real hash is looked up from the approval log below
void approveTx
const logs = await client.getLogs({ address: USDC, event: { type: 'event', name: 'Approval', inputs: [{ name: 'owner', type: 'address', indexed: true }, { name: 'spender', type: 'address', indexed: true }, { name: 'value', type: 'uint256' }] }, args: { owner: OWNER, spender: ROUTER }, fromBlock: receipt.blockNumber - 4000n, toBlock: receipt.blockNumber })
const approval = logs.at(-1)
if (approval) {
  const ar = await client.getTransactionReceipt({ hash: approval.transactionHash })
  const realGas = ar.gasUsed + receipt.gasUsed
  const estimate = await estimateRouterSendGas(client, OWNER, ROUTER, RECIPIENT, 5000n)
  const ratio = Number(estimate) / Number(realGas)
  check(ratio >= 1 && ratio <= 1.5, `the fee estimate covers a real approve + pay (${estimate} gas estimated vs ${realGas} used, ${(ratio * 100 - 100).toFixed(0)}% headroom)`)
} else console.log('SKIP  no approval found next to the real payment')

console.log(`\n${passed} passed, ${failed.length} failed`)
process.exit(failed.length ? 1 : 0)
