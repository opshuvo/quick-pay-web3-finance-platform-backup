import type { HistoryRow } from '@/hooks/useHistory'

export type StatusTone = 'success' | 'warn' | 'danger' | 'neutral'

/** True for a bridge deposit that left this wallet on Arc: Arc can confirm the deposit, but not that anything arrived elsewhere. */
export const isBridgeDeparture = (row: Pick<HistoryRow, 'type' | 'direction'>) => row.type === 'bridge' && row.direction !== 'in'

/**
 * The status shown in lists. For everything except a bridge departure it is the plain receipt status. A bridge departure that Arc
 * confirmed is shown as "Sent", never "Confirmed" or "Complete": delivery on the destination chain is verified separately on the
 * Bridge page, from the destination transaction itself.
 */
export function rowStatusLabel(row: Pick<HistoryRow, 'type' | 'direction' | 'status'>): { label: string; tone: StatusTone } {
  if (row.status === 'pending') return { label: 'Pending', tone: 'warn' }
  if (row.status === 'failed') return { label: 'Failed', tone: 'danger' }
  if (isBridgeDeparture(row)) return { label: 'Sent', tone: 'neutral' }
  return { label: 'Confirmed', tone: 'success' }
}
