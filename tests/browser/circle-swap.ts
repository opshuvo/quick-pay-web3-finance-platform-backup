/**
 * Browser checks of the Circle App Kit swap on Arc Mainnet, with the read-only wallet stand-in (it records every transaction
 * and signature request and REJECTS it, so nothing is ever signed or sent). Quotes are real, fetched from Circle's service by
 * the browser. Run after `bunx vite preview --port 4173` with the backend on :3001.
 */
import { chromium, type Request } from 'playwright-core'
import { installReadOnlyWallet } from './wallet-shim'

const BASE = process.argv[2] ?? 'http://127.0.0.1:4173'
const ADDRESS = process.env.AUDIT_ADDRESS ?? '0x26eff17acb6932f197adbc1aa493b9bf64c04968'
let passed = 0
const failed: string[] = []
const check = (ok: boolean, s: string) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${s}`); if (ok) passed++; else failed.push(s) }
const browser = await chromium.launch({ args: ['--disable-gpu'] })

for (const [label, viewport, mobile] of [['desktop', { width: 1280, height: 800 }, false], ['phone', { width: 390, height: 844 }, true]] as const) {
  const ctx = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile, colorScheme: 'light' })
  await ctx.addInitScript(() => sessionStorage.setItem('quickpay.splash.v1', '1'))
  await installReadOnlyWallet(ctx, ADDRESS)
  const page = await ctx.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const external: Request[] = []
  page.on('request', (r) => { const u = new URL(r.url()); if (!/127\.0\.0\.1|localhost/.test(u.host) && !/arc\.io$/.test(u.host)) external.push(r) })
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle' })
  await page.getByRole('button', { name: /connect wallet/i }).first().click()
  await page.getByText('Browser Wallet', { exact: true }).first().click()
  await page.waitForSelector('.ln', { state: 'detached', timeout: 15000 }).catch(() => undefined)
  await page.waitForFunction(() => /0x26.{1,4}4968/i.test(document.body.innerText), undefined, { timeout: 15000 }).catch(() => undefined)
  await page.goto(`${BASE}/swap`, { waitUntil: 'networkidle' })
  await page.waitForSelector('[role="radiogroup"][aria-label="Token to pay with"]', { timeout: 20000 }).catch(() => undefined)
  const tag = label

  // ---- the page, the provider switch, the verified tokens ----------------------------------------------------------------------
  check((await page.locator('[role="tab"][aria-selected="true"]').first().innerText()).includes('Circle App Kit'), `${tag}: Circle App Kit is the default swap provider`)
  check((await page.locator('[role="tab"] img[src="/brand/circle.svg"]').count()) === 1, `${tag}: the Circle tab carries the Circle logo`)
  const payTokens = (await page.locator('[role="radiogroup"][aria-label="Token to pay with"] [role="radio"]').allInnerTexts()).map((t) => t.trim().split(/\s+/).pop() ?? '')
  check(payTokens.map((t) => t.trim().toLowerCase()).join(',') === 'usdc,eurc,cirbtc', `${tag}: only USDC, EURC and cirBTC are offered, each verified on Arc (${payTokens.map((t) => t.trim()).join(',')})`)
  check(/Arc Mainnet · 5042/.test(await page.locator('main').innerText()), `${tag}: the page says Arc Mainnet`)

  // ---- over-balance and bad input never reach Circle ---------------------------------------------------------------------------
  const before = external.length
  await page.locator('input[aria-label="Amount"]').fill('5000')
  await page.waitForTimeout(900)
  check((await page.locator('text=more than your USDC balance').count()) === 1, `${tag}: an amount above the real balance is refused`)
  check(await page.getByRole('button', { name: /^(Enter an amount|Swap \d)/ }).first().isDisabled(), `${tag}: Swap stays disabled`)
  check(external.length === before, `${tag}: no quote request is sent for an amount that cannot be paid`)

  // ---- a live quote -------------------------------------------------------------------------------------------------------------
  await page.locator('input[aria-label="Amount"]').fill('0.5')
  await page.waitForFunction(() => /Minimum received/.test(document.body.innerText), undefined, { timeout: 30000 }).catch(() => undefined)
  const main = await page.locator('main').innerText()
  const est = main.match(/Estimated output\s*([\d.,]+)\s*EURC/)?.[1]
  const min = main.match(/Minimum received[^\n]*\n?\s*([\d.,]+)\s*EURC/)?.[1]
  check(Boolean(est) && Number(est) > 0.3 && Number(est) < 0.7, `${tag}: a real quote for 0.5 USDC arrives (≈ ${est} EURC)`)
  check(Boolean(min) && Number(min) < Number(est), `${tag}: the minimum received (${min}) is below the estimate`)
  check(/Swap provider fee/.test(main) && /Network fee \(gas\)/.test(main), `${tag}: provider and network fees are listed`)
  check(/Live Circle quote/.test(main), `${tag}: the quote is labelled as live from Circle`)
  check(/LI\.FI or Circle/.test(main) && /terms of service/.test(main), `${tag}: the swap provider and its terms are disclosed before swapping`)
  check(/real tokens on Arc Mainnet and cannot be reversed/.test(main), `${tag}: the real-funds warning is shown`)
  const circleCalls = external.filter((r) => /circle\.com/.test(r.url()))
  check(circleCalls.length > 0, `${tag}: the browser talks to Circle's own service (${new Set(circleCalls.map((r) => new URL(r.url()).host)).size} host)`)
  const leaky = circleCalls.filter((r) => Object.keys(r.headers()).some((h) => /authorization|api-key|kit-key|x-api/i.test(h)))
  check(leaky.length === 0, `${tag}: no API key or secret is sent from the browser (keyless)`)

  // ---- flipping and the pair rules --------------------------------------------------------------------------------------------
  await page.getByRole('button', { name: 'Swap direction' }).click()
  await page.waitForTimeout(400)
  const pay = await page.locator('[role="radiogroup"][aria-label="Token to pay with"] [role="radio"][aria-checked="true"]').innerText()
  const get = await page.locator('[role="radiogroup"][aria-label="Token to receive"] [role="radio"][aria-checked="true"]').innerText()
  check(pay.trim() === 'EURC' && get.trim() === 'USDC', `${tag}: flipping swaps the pair (${pay.trim()} to ${get.trim()})`)
  check((await page.locator('[role="radiogroup"][aria-label="Token to receive"] [role="radio"]', { hasText: 'EURC' }).isDisabled()), `${tag}: the same token cannot be chosen on both sides`)
  await page.getByRole('button', { name: 'Swap direction' }).click()

  // ---- the Swap button asks the wallet, exactly, and a refusal is only a cancellation --------------------------------------------
  await page.locator('input[aria-label="Amount"]').fill('0.5')
  await page.waitForFunction(() => /Minimum received/.test(document.body.innerText), undefined, { timeout: 30000 }).catch(() => undefined)
  const swapBtn = page.getByRole('button', { name: /^Swap 0\.5 USDC for/ })
  check(await swapBtn.isEnabled(), `${tag}: the Swap button names the exact amounts`)
  await swapBtn.click()
  await page.waitForFunction(() => /cancelled|Technical details|check your wallet|not sent|Nothing was sent/i.test(document.body.innerText), undefined, { timeout: 40000 }).catch(() => undefined)
  const asked = await page.evaluate(() => ({ sent: ((window as unknown as { __sent?: Record<string, string>[][] }).__sent ?? []).length, signed: (window as unknown as { __signed?: { method: string; params: string[] }[] }).__signed ?? [] }))
  check(asked.sent + asked.signed.length >= 1, `${tag}: clicking Swap asks the wallet (${asked.sent} transaction and ${asked.signed.length} signature requests)`)
  const typed = asked.signed.find((s) => /signTypedData/.test(s.method))
  if (typed) {
    const data = JSON.parse(typed.params[1]) as { domain?: { chainId?: number | string }; message?: { value?: string; owner?: string } }
    check(Number(data.domain?.chainId) === 5042, `${tag}: the permit is for Arc (chain 5042)`)
    check(String(data.message?.owner).toLowerCase() === ADDRESS && BigInt(data.message?.value ?? '0') < 2n ** 200n, `${tag}: it is the wallet's own permit for a bounded amount, not unlimited (${data.message?.value})`)
  }
  const afterText = await page.locator('main').innerText()
  check(/You cancelled the request in your wallet/.test(afterText), `${tag}: declining in the wallet is reported as a cancellation`)
  check(!/Swap confirmed|received, read from the receipt/.test(afterText), `${tag}: nothing is reported as swapped`)
  check((await page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('quickpay.txledger.v1') ?? '{}')).length)) === 0, `${tag}: no pending swap is recorded in History for a swap that was never signed`)
  check(await page.getByRole('button', { name: /^Swap 0\.5 USDC for/ }).isEnabled(), `${tag}: the person can try again`)

  // ---- the Uniswap tab is untouched and the choice is remembered -----------------------------------------------------------------
  await page.getByRole('tab', { name: 'Uniswap' }).click()
  await page.waitForFunction(() => /through Uniswap/.test(document.body.innerText), undefined, { timeout: 15000 }).catch(() => undefined)
  check(/through Uniswap/.test(await page.locator('main').innerText()), `${tag}: the existing Uniswap swap is still there`)
  await page.reload({ waitUntil: 'networkidle' })
  check(/through Uniswap/.test(await page.locator('main').innerText()), `${tag}: the provider choice is remembered`)
  await page.getByRole('tab', { name: /Circle App Kit/ }).click()
  check(await page.getByRole('radiogroup', { name: 'Token to pay with' }).waitFor({ timeout: 15000 }).then(() => true).catch(() => false), `${tag}: switching back to Circle works`)

  check(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `${tag}: nothing scrolls sideways`)
  check(errors.length === 0, `${tag}: no page errors (${errors.length}${errors.length ? ': ' + errors[0].slice(0, 120) : ''})`)
  await ctx.close()
}
await browser.close()
console.log(`\n${passed} passed, ${failed.length} failed`)
process.exit(failed.length ? 1 : 0)
