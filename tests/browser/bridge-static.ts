/**
 * Browser checks that the bridge progress is completely static and that History never calls a bridge departure "Confirmed".
 * Uses the read-only wallet stand-in with your real address; nothing is signed or sent.
 * Run after `bunx vite preview --port 4173` with the backend on :3001.
 */
import { chromium } from 'playwright-core'
import { installReadOnlyWallet } from './wallet-shim'

const BASE = process.argv[2] ?? 'http://127.0.0.1:4173'
const ADDRESS = process.env.AUDIT_ADDRESS ?? '0x26eff17acb6932f197adbc1aa493b9bf64c04968'
let passed = 0
const failed: string[] = []
const check = (ok: boolean, s: string) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${s}`); if (ok) passed++; else failed.push(s) }

const browser = await chromium.launch({ args: ['--disable-gpu'] })
for (const [label, vp, mobile] of [['phone', { width: 390, height: 844 }, true], ['desktop', { width: 1280, height: 800 }, false]] as const) {
  const ctx = await browser.newContext({ viewport: vp, isMobile: mobile, hasTouch: mobile })
  await ctx.addInitScript(() => sessionStorage.setItem('quickpay.splash.v1', '1'))
  await installReadOnlyWallet(ctx, ADDRESS)
  // A transfer this device remembers (a deposit on Arc heading to Ethereum). Its hash is unknown to every bridge provider, so it is honestly "waiting".
  await ctx.addInitScript(([addr]) => {
    const key = 'quickpay.bridges.v1'
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ [addr]: [{ hash: '0x' + 'cd'.repeat(32), originChainId: 5042, destinationChainId: 1, amount: '1.5', symbol: 'USDC', createdAt: Date.now() - 60_000, provider: 'across', wallet: addr }] }))
  }, [ADDRESS.toLowerCase()] as const)
  const page = await ctx.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle' })
  await page.getByRole('button', { name: /connect wallet/i }).first().click()
  await page.getByText('Browser Wallet', { exact: true }).first().click()
  await page.waitForSelector('.ln', { state: 'detached', timeout: 15000 }).catch(() => undefined)
  await page.goto(`${BASE}/bridge`, { waitUntil: 'networkidle' })
  await page.waitForSelector('.bridge-progress', { timeout: 15000 }).catch(() => undefined)
  await page.waitForTimeout(1200)

  const probe = await page.evaluate(() => {
    const roots = [...document.querySelectorAll<HTMLElement>('.bridge-progress')]
    const moving = roots.flatMap((r) => [r, ...r.querySelectorAll<HTMLElement>('*')]).filter((el) => {
      const cs = getComputedStyle(el)
      const transitions = cs.transitionDuration.split(',').some((d) => parseFloat(d) > 0)
      return cs.animationName !== 'none' || transitions || el.getAnimations().length > 0
    })
    const route = document.querySelector('.route')
    return {
      count: roots.length,
      moving: moving.map((el) => `${el.tagName.toLowerCase()}.${el.className?.toString().slice(0, 30)}`).slice(0, 4),
      route: route ? { text: (route as HTMLElement).innerText.replace(/\s+/g, ' '), icons: route.querySelectorAll('svg, img').length } : null,
      spinner: !!document.querySelector('.bridge-progress .animate-spin, .bridge-progress .sr-spin, .bridge-progress .sr-halo'),
    }
  })
  check(probe.count >= 1, `${label}: the bridge progress is on the page (${probe.count} block(s))`)
  check(probe.moving.length === 0, `${label}: nothing inside it animates or transitions${probe.moving.length ? ` (${probe.moving.join(', ')})` : ''}`)
  check(!probe.spinner, `${label}: no spinner, pulse or halo`)
  check(!!probe.route && /Arc/.test(probe.route.text) && /Ethereum/.test(probe.route.text) && /1\.5 USDC/.test(probe.route.text), `${label}: it shows source, destination and amount (${probe.route?.text.slice(0, 80)})`)
  check(!!probe.route && probe.route.icons >= 2, `${label}: with a static chain icon at each end (${probe.route?.icons})`)
  check(!!probe.route && /Pending|Checking|Failed|Complete/.test(probe.route.text), `${label}: with one clear status word`)
  const noComplete = await page.evaluate(() => !/Complete/.test(document.querySelector('.route')?.textContent ?? ''))
  check(noComplete, `${label}: an unverified transfer is never shown as Complete`)

  // History: real rows. A bridge that left Arc says "Sent"; nothing else was changed.
  await page.goto(`${BASE}/history`, { waitUntil: 'networkidle' })
  await page.waitForTimeout(1500)
  const rows = await page.evaluate(() => [...document.querySelectorAll('tr[aria-label], li[aria-label], tbody tr')].map((r) => (r as HTMLElement).innerText.replace(/\s+/g, ' ')).filter((t) => /bridge/i.test(t)))
  const departures = rows.filter((t) => /Bridge/i.test(t) && /Sent|Confirmed/.test(t))
  console.log(`  (${rows.length} bridge rows in your real history: ${departures.slice(0, 2).map((t) => t.slice(0, 70)).join(' | ')})`)
  check(!departures.some((t) => /\bConfirmed\b/.test(t) && !/from /.test(t) && /−|-/.test(t)), `${label}: no outgoing bridge row is labelled Confirmed or Complete`)
  check(errors.length === 0, `${label}: no page errors (${errors.length})`)
  await ctx.close()
}
await browser.close()
console.log(`\n${passed} passed, ${failed.length} failed`)
process.exit(failed.length ? 1 : 0)
