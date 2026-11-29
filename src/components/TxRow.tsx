import { rowStatusLabel } from '@/lib/rowStatus'
import { createElement, memo } from 'react'
import { ArrowDownLeft, ArrowLeftRight, ArrowUpRight, ExternalLink, Repeat2, Waypoints, type LucideIcon } from 'lucide-react'
import { CopyButton, StatusBadge } from '@/components/ui'
import { ARC_USDC, arcTxUrl } from '@/lib/arc'
import { displayUnits, displayUsdc, formatDateTime, shortAddress, shortHash } from '@/lib/format'
import type { HistoryRow } from '@/hooks/useHistory'

export const TYPE_LABEL: Record<HistoryRow['type'], string> = {
  transfer: 'Transfer',
  request_payment: 'Request payment',
  swap: 'Swap',
  bridge: 'Bridge',
}

/** The amount and token of a row. USDC unless the row says otherwise (a swap or bridge in another token). */
export function rowAmount(row: HistoryRow): { text: string; symbol: string } {
  if (row.symbol && row.decimals !== null && row.decimals !== undefined && row.token.toLowerCase() !== ARC_USDC.toLowerCase()) return { text: displayUnits(BigInt(row.amount), row.decimals, 2, Math.min(row.decimals, 8)), symbol: row.symbol }
  return { text: displayUsdc(BigInt(row.amount)), symbol: 'USDC' }
}

export function rowIcon(row: HistoryRow): LucideIcon {
  if (row.type === 'swap') return ArrowLeftRight
  if (row.type === 'bridge') return Waypoints
  if (row.direction === 'self') return Repeat2
  return row.direction === 'in' ? ArrowDownLeft : ArrowUpRight
}

export function rowTitle(row: HistoryRow): string {
  if (row.type === 'swap') return 'Swap (Uniswap)'
  if (row.type === 'bridge') return 'Bridge (Across)'
  if (row.direction === 'self') return 'Self transfer'
  return row.direction === 'in' ? 'Received' : 'Sent'
}

/** One verified USDC transfer. Selecting it opens the detail drawer; the explorer link opens the chain explorer. */
function TxRowBase({ row, onSelect }: { row: HistoryRow; onSelect?: (row: HistoryRow) => void }) {
  const incoming = row.direction === 'in'
  const self = row.direction === 'self'
  const counterparty = incoming ? row.from : row.to
  const amount = rowAmount(row)
  const tone = self ? 'var(--muted)' : incoming ? 'var(--success)' : 'var(--ink-2)'
  const body = (
    <>
      <span className="flex size-10 shrink-0 items-center justify-center rounded-xl" style={{ background: 'var(--surface-strong)', color: tone, boxShadow: 'inset 0 0 0 1px var(--border)' }}>
        {createElement(rowIcon(row), { className: 'size-[18px]', 'aria-hidden': true })}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm font-semibold">
          {rowTitle(row)}
          {!self && <span className="mono truncate text-xs font-medium" style={{ color: 'var(--muted)' }}>{incoming ? 'from' : 'to'} {shortAddress(counterparty)}</span>}
        </span>
        <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs" style={{ color: 'var(--muted)' }}>
          {formatDateTime(row.timestamp)}
          {row.type === 'request_payment' && <StatusBadge tone="neutral">Request payment</StatusBadge>}
          {row.status === 'pending' && <StatusBadge tone="warn">Pending</StatusBadge>}
          {row.status === 'failed' && <StatusBadge tone="danger">Failed</StatusBadge>}
          <span className="mono hidden md:inline" style={{ color: 'var(--subtle)' }}>{shortHash(row.txHash)}</span>
        </span>
      </span>
      {row.status === 'confirmed' && <span className="hidden sm:block"><StatusBadge tone={rowStatusLabel(row).tone}>{rowStatusLabel(row).label}</StatusBadge></span>}
      <span className="display w-[7.5rem] shrink-0 text-right text-sm font-bold tabular-nums sm:w-32" style={{ color: row.status === 'failed' ? 'var(--subtle)' : incoming ? 'var(--success)' : 'var(--ink)' }}>
        {self || row.status === 'failed' ? '' : incoming ? '+' : '−'}
        {amount.text}
        <span className="ml-1 text-[11px] font-medium" style={{ color: 'var(--subtle)' }}>{amount.symbol}</span>
      </span>
    </>
  )
  return (
    <li className="flex items-center gap-2 py-2">
      {onSelect ? (
        <button type="button" onClick={() => onSelect(row)} aria-label={`${rowTitle(row)} ${amount.text} ${amount.symbol}, open details`} className="flex min-h-[56px] min-w-0 flex-1 items-center gap-3 rounded-xl px-2 text-left transition-colors hover:bg-[var(--surface)]">
          {body}
        </button>
      ) : (
        <div className="flex min-h-[56px] min-w-0 flex-1 items-center gap-3 px-2">{body}</div>
      )}
      <span className="flex shrink-0 items-center gap-0.5">
        <a href={arcTxUrl(row.txHash)} target="_blank" rel="noopener noreferrer" aria-label="View transaction on Arc Explorer (opens in a new tab)" className="inline-flex min-h-[44px] items-center gap-1 rounded-lg px-1.5 text-sm font-semibold transition-all duration-200 hover:scale-105 active:scale-95" style={{ color: 'var(--accent)' }}>
          <span className="hidden sm:inline">Tx</span>
          <ExternalLink className="size-3.5" aria-hidden />
        </a>
        <CopyButton value={row.txHash} label="Copy transaction hash" className="!size-11 transition-transform duration-200 hover:scale-110 active:scale-90" />
      </span>
    </li>
  )
}

export const TxRow = memo(TxRowBase)
