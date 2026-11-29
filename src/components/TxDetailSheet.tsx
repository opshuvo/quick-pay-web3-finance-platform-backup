import { isBridgeDeparture } from '@/lib/rowStatus'
import { Link } from 'react-router-dom'
import { ConfirmSheet } from '@/components/ConfirmSheet'
import { rowAmount, rowTitle, TYPE_LABEL } from '@/components/TxRow'
import { CopyButton, ExplorerLink, Row, StatusBadge } from '@/components/ui'
import type { HistoryRow } from '@/hooks/useHistory'
import { arcAddressUrl, arcTxUrl } from '@/lib/arc'
import { formatDateTime, formatNumber } from '@/lib/format'

function AddressLine({ address }: { address: string }) {
  return (
    <span className="inline-flex items-center gap-1">
      <a className="mono break-all text-xs underline" href={arcAddressUrl(address)} target="_blank" rel="noopener noreferrer">{address}</a>
      <CopyButton value={address} label="Copy address" className="!size-10 shrink-0 sm:!size-8" />
    </span>
  )
}

/** Full detail for one indexed transfer. Every field comes from the indexed Arc log. */
export function TxDetailSheet({ row, onClose }: { row: HistoryRow | null; onClose: () => void }) {
  return (
    <ConfirmSheet open={Boolean(row)} onClose={onClose} title="Transaction details">
      {row && (
        <div>
          <div className="mb-4 text-center">
            <p className="label">{rowTitle(row)}</p>
            <p className="display mt-1 text-4xl font-bold tabular-nums" style={{ color: row.direction === 'in' ? 'var(--success)' : 'var(--ink)' }}>
              {row.direction === 'in' ? '+' : row.direction === 'out' ? '−' : ''}
              {rowAmount(row).text}
            </p>
            <p className="text-sm" style={{ color: 'var(--muted)' }}>{rowAmount(row).symbol} on Arc Mainnet</p>
            <div className="mt-2">
              {row.status === 'pending' && <StatusBadge tone="warn">Pending · waiting for Arc to confirm</StatusBadge>}
              {row.status === 'failed' && <StatusBadge tone="danger">Failed · did not complete on Arc, no funds moved</StatusBadge>}
              {row.status === 'confirmed' && isBridgeDeparture(row) && <StatusBadge tone="neutral">Sent · deposit confirmed on Arc</StatusBadge>}
              {row.status === 'confirmed' && !isBridgeDeparture(row) && <StatusBadge tone="success">{row.local ? 'Confirmed · receipt verified' : `Confirmed · ${formatNumber(row.confirmations)} confirmations`}</StatusBadge>}
              {row.status === 'confirmed' && isBridgeDeparture(row) && <p className="mt-2 text-xs" style={{ color: 'var(--muted)' }}>Arc confirmed the deposit. Delivery on the other chain is checked from its own transaction on the Bridge page, and only then shown as Complete.</p>}
            </div>
          </div>
          <div className="inner divide-y px-4" style={{ borderColor: 'var(--border)' }}>
            <Row label="Type">{TYPE_LABEL[row.type]}</Row>
            <Row label={row.local ? 'Signed' : 'Time'}>{formatDateTime(row.timestamp)}</Row>
            {row.blockNumber > 0 && <Row label="Block">{formatNumber(row.blockNumber)}</Row>}
            <Row label="From"><AddressLine address={row.from} /></Row>
            <Row label="To"><AddressLine address={row.to} /></Row>
            <Row label="Transaction">
              <span className="inline-flex items-center gap-1">
                <span className="mono break-all text-xs">{row.txHash}</span>
                <CopyButton value={row.txHash} label="Copy transaction hash" className="!size-8 shrink-0" />
              </span>
            </Row>
          </div>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <ExplorerLink href={arcTxUrl(row.txHash)}>View on explorer</ExplorerLink>
            {row.requestId && <Link className="text-sm font-semibold underline" onClick={onClose} to={`/pay/${row.requestId}`}>Open payment request</Link>}
          </div>
        </div>
      )}
    </ConfirmSheet>
  )
}
