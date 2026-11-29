/**
 * Browser checks of what happens when the wallet fails or declines a Send, using the read-only wallet stand-in
 * (it records every transaction request and answers with the error under test; nothing is ever signed or sent).
 * Proves: the wallet is asked with an exact approval and an explicit gas limit, each failure gets a specific message,
 * a double tap sends one request, and a payment that may already be pending cannot be repeated by accident.
 * Run after `bunx vite preview --port 4173`.
 */
import { chromium, type Page } from 'playwright-core'
import { installReadOnlyWallet } from './wallet-shim'

const BASE = process.argv[2] ?? 'http://127.0.0.1:4173'
const ADDRESS = process.env.AUDIT_ADDRESS ?? '0x26eff17acb6932f197adbc1aa493b9bf64c04968'
const RECIPIENT = '0x5baCB7e04A2b3B5Ae45be89d6A932D4cF7DAE1bA'
const ROUTER = '0x1593C6fdEAB15228c90da354913a919fDA08b7E4'
const USDC = '0x3600000000000000000000000000000000000000'

let passed = 0
const failed: string[] = []
const check = (ok: boolean, s: string) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${s}`); if (ok) passed++; else failed.push(s) }

const browser = await chromium.launch({ args: ['--disable-gpu'] })

async function open(sendError?: { code?: number; message: string }, seed?: () => void) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'light' })
  await ctx.addInitScript(() => sessionStorage.setItem('quickpay.splash.v1', '1'))
  await installReadOnlyWallet(ctx, ADDRESS, 'https://rpc.mainnet.arc.io/', { sendError })
  if (seed) await ctx.addInitScript(seed)
  const page = await ctx.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle' })
  await page.getByRole('button', { name: /connect wallet/i }).first().click()
  await page.getByText('Browser Wallet', { exact: true }).first().click()
  await page.waitForSelector('.ln', { state: 'detached', timeout: 15000 }).catch(() => undefined)
  await page.waitForFunction(() => /0x26.{1,4}4968/i.test(document.body.innerText), undefined, { timeout: 15000 }).catch(() => undefined)
  await page.goto(`${BASE}/send`, { waitUntil: 'networkidle' })
  return { ctx, page, errors }
}

async function review(page: Page, amount = '0.005') {
  await page.locator('input.mono').first().fill(RECIPIENT)
  await page.locator('input[aria-label="Amount"]').fill(amount)
  await page.getByRole('button', { name: 'Review payment' }).click()
  await page.waitForSelector('[role="dialog"]')
  await page.waitForFunction(() => /Network fee\s*≈/.test(document.querySelector('[role="dialog"]')?.textContent ?? ''), undefined, { timeout: 20000 }).catch(() => undefined)
}
const sent = (page: Page) => page.evaluate(() => ((window as unknown as { __sent?: { params: Record<string, string>[] }[] }).__sent ?? []).map((r) => r.params[0]))
const dialogText = (page: Page) => page.locator('[role="dialog"]').innerText()
const confirm = async (page: Page) => { await page.getByRole('button', { name: /Confirm and send|Try again/ }).click() }
const settle = (page: Page) => page.waitForFunction(() => /Technical details|You cancelled|Switch|Reconnect|connection was lost|not sent|check your wallet/i.test(document.querySelector('[role="dialog"]')?.textContent ?? ''), undefined, { timeout: 25000 }).catch(() => undefined)

// ---- 1. an internal wallet error: the request is exact, the message is specific, retry sends exactly one more request ---------------
{
  const { ctx, page, errors } = await open({ code: -32603, message: 'Internal JSON-RPC error.' })
  await review(page)
  await confirm(page)
  await settle(page)
  const first = await sent(page)
  check(first.length === 1, `the wallet is asked once (${first.length} request)`)
  const req = first[0]
  check(req?.to?.toLowerCase() === USDC.toLowerCase(), 'the first request is the USDC approval')
  const approveData = (req?.data ?? '').toLowerCase()
  check(approveData.startsWith('0x095ea7b3') && approveData.includes(ROUTER.slice(2).toLowerCase()) && approveData.endsWith((5000).toString(16).padStart(64, '0')), 'it approves the Quick Pay router for exactly 0.005 USDC, never an unlimited amount')
  check(Number(BigInt(req?.gas ?? '0x0')) >= 50_000, `an explicit gas limit is passed to the wallet (${BigInt(req?.gas ?? '0x0')})`)
  check(BigInt(req?.maxFeePerGas ?? '0x0') >= 20_000_000_000n, `the fee is at least Arc's 20 gwei floor (${BigInt(req?.maxFeePerGas ?? '0x0') / 1_000_000_000n} gwei)`)
  const text = await dialogText(page)
  check(/wallet could not prepare this transaction/i.test(text) && /Reconnect your wallet/.test(text), 'the failure is explained as a wallet problem with advice, not "Something went wrong"')
  check(!/Something went wrong/.test(text), 'the generic message is gone')
  check((await page.locator('details summary', { hasText: 'Technical details' }).count()) === 1, 'technical details are available for support')
  const detail = ((await page.locator('details').first().textContent().catch(() => '')) ?? '').toLowerCase()
  check(detail.includes('internal') && !/https?:|_rpc_token/.test(detail), 'the technical line has no links or tokens')
  check(!/Confirmed|Paid|success/i.test(text), 'nothing is shown as sent or successful')
  check((await page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('quickpay.txledger.v1') ?? '{}')).length)) === 0, 'no pending payment is recorded in History for a transaction that was never signed')
  check(await page.getByRole('button', { name: 'Try again' }).isVisible(), 'a safe "Try again" is offered')
  // Retry: one more request, never two, even on a double tap.
  await page.getByRole('button', { name: 'Try again' }).dblclick()
  await settle(page)
  await page.waitForTimeout(800)
  check((await sent(page)).length === 2, `a retry (even a double tap) sends exactly one more request (${(await sent(page)).length} in total)`)
  check(errors.length === 0, `no page errors (${errors.length})`)
  await ctx.close()
}

// ---- 2. a declined prompt is only a cancellation ---------------------------------------------------------------------------------
{
  const { ctx, page } = await open()
  await review(page)
  await confirm(page)
  await settle(page)
  const text = await dialogText(page)
  check(/You cancelled the request in your wallet/.test(text), 'declining in the wallet is reported as a cancellation')
  check((await page.locator('details summary', { hasText: 'Technical details' }).count()) === 0, 'no technical noise for a plain cancellation')
  await ctx.close()
}

// ---- 3. a lost WalletConnect session and an unrecognised error ----------------------------------------------------------------
{
  const { ctx, page } = await open({ message: "No matching key. session topic doesn't exist: 9f3a" })
  await review(page)
  await confirm(page)
  await settle(page)
  check(/wallet connection was lost/i.test(await dialogText(page)), 'a lost wallet session says to reconnect the wallet')
  await ctx.close()
}
{
  const { ctx, page } = await open({ message: 'Foo exploded in the wallet' })
  await review(page)
  await confirm(page)
  await settle(page)
  const text = await dialogText(page)
  check(/check your wallet activity/i.test(text) && !/Something went wrong/.test(text), 'an unrecognised error says what is known and what to do')
  check(/Foo exploded/.test((await page.locator('details').first().textContent().catch(() => '')) ?? ''), 'and keeps the original wording in the technical details')
  await ctx.close()
}

// ---- 4. a payment that may already be pending is not repeated by accident -------------------------------------------------------
{
  const now = Date.now()
  const { ctx, page } = await open(undefined, () => {
    const entry = { hash: '0x' + 'ab'.repeat(32), wallet: '0x26eff17acb6932f197adbc1aa493b9bf64c04968', kind: 'send', to: '0x5bacb7e04a2b3b5ae45be89d6a932d4cf7dae1ba', token: '0x3600000000000000000000000000000000000000', amount: '5000', symbol: 'USDC', decimals: 6, submittedAt: Date.now() - 20_000, status: 'pending' }
    localStorage.setItem('quickpay.txledger.v1', JSON.stringify({ '0x26eff17acb6932f197adbc1aa493b9bf64c04968': [entry] }))
  })
  void now
  await review(page)
  const text = await dialogText(page)
  check(/already sent this exact payment/i.test(text), 'an identical payment still pending is called out before anything is signed')
  check(await page.getByRole('button', { name: 'Confirm and send' }).isDisabled(), 'Confirm is disabled until the person chooses to send again')
  check((await page.locator('[role="dialog"] a[href*="/tx/"]').count()) >= 1, 'it links to the earlier transaction so it can be checked')
  await page.getByRole('button', { name: /send it again/i }).click()
  check(await page.getByRole('button', { name: 'Confirm and send' }).isEnabled(), 'after a deliberate choice, sending again is possible')
  check((await sent(page)).length === 0, 'nothing was requested from the wallet by the warning itself')
  await ctx.close()
}

await browser.close()
console.log(`\n${passed} passed, ${failed.length} failed`)
process.exit(failed.length ? 1 : 0)
