import { beforeEach, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { BridgeFlow, BridgeProgress } from '../src/components/BridgeProgress'
import { StatusRing } from '../src/components/StatusRing'
import { TxProgress } from '../src/components/TxProgress'
import { isTerminal, trackedSummary, type Tracked } from '../src/lib/bridgeStatus'
import { isBridgeDeparture, rowStatusLabel } from '../src/lib/rowStatus'
import { ledgerAdd, ledgerFor, resetLedger, ledgerSetStatus } from '../src/lib/txLedger'
import { memoAsync } from '../src/lib/memoAsync'

const html = (node: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, node))
const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8')

describe('the bridge progress is static', () => {
  test('source, destination, amount and one clear status are shown for every state', () => {
    for (const [state, word] of [['done', 'Complete'], ['active', 'Pending'], ['failed', 'Failed']] as const) {
      const out = html(createElement(BridgeFlow, { from: 1, to: 5042, state, fromName: 'Ethereum', toName: 'Arc', amount: '12.5', symbol: 'USDC' }))
      expect(out).toContain('Ethereum')
      expect(out).toContain('Arc')
      expect(out).toContain('12.5 USDC')
      expect(out).toContain(word)
      expect(out).toContain(`data-state="${state}"`)
    }
  })
  test('nothing in it can animate: no pulse, no moving light, no spinner', () => {
    const states = (['idle', 'active', 'done', 'failed'] as const).map((state) => html(createElement(BridgeFlow, { from: 1, to: 5042, state, fromName: 'Ethereum', toName: 'Arc' }))).join('')
    expect(states).not.toMatch(/pulse|flow-line|flow-node|animate-|spin|halo/i)
    const steps = html(createElement(BridgeProgress, { steps: [{ label: 'a', state: 'done' }, { label: 'b', state: 'active' }, { label: 'c', state: 'todo' }, { label: 'd', state: 'failed' }] }))
    expect(steps).not.toMatch(/animate-spin|Loader/i)
    expect(steps).toContain('bridge-progress')
  })
  test('the old animated flow is gone from the styles, and a guard stops any motion inside the bridge progress', () => {
    expect(css).not.toMatch(/@keyframes flow-run/)
    expect(css).not.toMatch(/\.flow-(node|line)/)
    expect(css).toMatch(/\.bridge-progress,\s*\.bridge-progress \* \{[^}]*animation: none !important;[^}]*transition: none !important/)
    const block = css.slice(css.indexOf('/* Bridge progress: completely static'), css.indexOf('/* QR scanner'))
    expect(block).not.toMatch(/animation:(?!\s*none)/)
    expect(block).not.toMatch(/transition:(?!\s*none)/)
    expect(block).not.toMatch(/@keyframes/)
  })
  test('Complete, Pending and Failed look different (different colours, not only different words)', () => {
    const colour = (state: string) => css.match(new RegExp(`\\.route-status\\[data-state='${state}'\\] \\{ color: (var\\(--\\w+\\))`))?.[1]
    const colours = [colour('done'), colour('active'), colour('failed')]
    expect(colours.every(Boolean)).toBe(true)
    expect(new Set(colours).size).toBe(3)
  })
  test('the still transaction marks draw no motion either', () => {
    const ring = (state: 'pending' | 'success' | 'failed' | 'wallet') => renderToStaticMarkup(createElement(StatusRing, { state, still: true }))
    for (const s of ['pending', 'success', 'failed', 'wallet'] as const) expect(ring(s)).not.toMatch(/sr-spin|sr-draw|sr-burst|sr-halo|sr-shake/)
    expect(renderToStaticMarkup(createElement(StatusRing, { state: 'pending' }))).toMatch(/sr-spin/)
    const progress = renderToStaticMarkup(createElement(TxProgress, { stage: 'confirming', hash: '0x' + 'ab'.repeat(32), still: true }))
    expect(progress).not.toMatch(/swap-in-up|fade-slide|sr-spin/)
  })
})

const across = (status: string | null, destinationVerified?: boolean | null): Tracked =>
  ({ source: 'across', status: status ? ({ status, fillTxnRef: '0x' + '11'.repeat(32) } as never) : null, destinationVerified })

describe('a bridge is Complete only after its destination transaction is verified', () => {
  test('Across: filled is not Complete until the fill is read back from the destination chain', () => {
    expect(trackedSummary(across('filled')).label).toBe('Filled (per Across)')
    expect(trackedSummary(across('filled', false)).label).toBe('Filled (per Across)')
    expect(trackedSummary(across('filled', null)).label).toBe('Filled (per Across)')
    expect(trackedSummary(across('filled', true)).label).toBe('Complete')
    expect(trackedSummary(across('filled', true)).tone).toBe('success')
  })
  test('polling stops for a verified fill and for a chain that cannot be read, but not while a read fill is unverified', () => {
    expect(isTerminal(across('filled', true))).toBe(true)
    expect(isTerminal(across('filled', null))).toBe(true)
    expect(isTerminal(across('filled', false))).toBe(false)
    expect(isTerminal(across('pending'))).toBe(false)
    expect(isTerminal(across('refunded'))).toBe(true)
  })
  test('a pending, expired or refunded transfer is never Complete', () => {
    for (const s of ['pending', 'expired', 'refunded']) expect(trackedSummary(across(s, true)).label).not.toBe('Complete')
  })
  test('LI.FI delivered without a verified destination receipt is not Complete', () => {
    const done = { source: 'lifi', status: { status: 'DONE', substatus: 'COMPLETED', receiving: { txHash: '0x' + '22'.repeat(32) } }, destinationVerified: false } as unknown as Tracked
    expect(trackedSummary(done).label).toBe('Delivered (per LI.FI)')
    expect(trackedSummary({ ...done, destinationVerified: true } as Tracked).label).toBe('Complete')
  })
})

describe('History never calls a bridge departure confirmed delivery', () => {
  test('a bridge sent from Arc reads "Sent", everything else keeps its receipt status', () => {
    expect(rowStatusLabel({ type: 'bridge', direction: 'out', status: 'confirmed' })).toEqual({ label: 'Sent', tone: 'neutral' })
    expect(rowStatusLabel({ type: 'bridge', direction: 'in', status: 'confirmed' }).label).toBe('Confirmed')
    expect(rowStatusLabel({ type: 'transfer', direction: 'out', status: 'confirmed' }).label).toBe('Confirmed')
    expect(rowStatusLabel({ type: 'bridge', direction: 'out', status: 'pending' }).label).toBe('Pending')
    expect(rowStatusLabel({ type: 'bridge', direction: 'out', status: 'failed' }).tone).toBe('danger')
    expect(isBridgeDeparture({ type: 'bridge', direction: 'out' })).toBe(true)
    expect(isBridgeDeparture({ type: 'swap', direction: 'out' })).toBe(false)
  })
})

describe('history is never deleted by age or by a small cap', () => {
  beforeEach(() => resetLedger())
  const W = '0x26eff17acb6932f197adbc1aa493b9bf64c04968'
  const add = (n: number, extra: Record<string, unknown> = {}) =>
    ledgerAdd({ hash: '0x' + n.toString(16).padStart(64, '0'), wallet: W, kind: 'send', to: '0x' + '5b'.repeat(20), token: '0x3600000000000000000000000000000000000000', amount: '1000', symbol: 'USDC', decimals: 6, ...extra })
  test('a failed payment from long ago is kept, and so is every one of 200 entries', () => {
    add(1, { submittedAt: Date.now() - 400 * 24 * 3600 * 1000, status: 'failed' })
    for (let n = 2; n <= 200; n++) add(n)
    expect(ledgerFor(W)).toHaveLength(200)
    expect(ledgerFor(W).some((e) => e.status === 'failed' && Date.now() - e.submittedAt > 300 * 24 * 3600 * 1000)).toBe(true)
  })
  test('an old confirmed entry is kept too', () => {
    add(1, { submittedAt: Date.now() - 60 * 24 * 3600 * 1000 })
    ledgerSetStatus(W, '0x' + (1).toString(16).padStart(64, '0'), 'confirmed')
    add(2)
    expect(ledgerFor(W)).toHaveLength(2)
  })
})

describe('shared requests', () => {
  test('two callers asking at the same time make one request, and a failure is not remembered', async () => {
    let calls = 0
    const load = memoAsync(async () => { calls++; return 'list' }, 60_000)
    expect(await Promise.all([load(), load(), load()])).toEqual(['list', 'list', 'list'])
    expect(calls).toBe(1)
    let attempts = 0
    const flaky = memoAsync(async () => { attempts++; if (attempts === 1) throw new Error('down'); return 'ok' }, 60_000)
    await expect(flaky()).rejects.toThrow('down')
    expect(await flaky()).toBe('ok')
    expect(attempts).toBe(2)
  })
})
