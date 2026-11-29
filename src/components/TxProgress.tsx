import { ExplorerLink } from '@/components/ui'
import { StatusRing } from '@/components/StatusRing'
import { shortHash } from '@/lib/format'

interface Props {
  stage: 'idle' | 'wallet' | 'confirming' | 'success' | 'error'
  hash?: string
  error?: string
  txUrl?: (hash: string) => string
  walletText?: string
  successText?: string
  /** Which transaction the wallet is being asked for, when a payment needs an approval first. */
  step?: 'approve' | 'pay'
  /** The approval transaction, once submitted, so it can be followed on the explorer whatever happens next. */
  approvalHash?: string
  /** A sanitised line from the original error, for support. */
  detail?: string
  /** No motion at all: static status marks and no entrance animation (used by the bridge). */
  still?: boolean
}

/** Honest transaction status: every state shown here comes from a real wallet or receipt event. */
export function TxProgress({ stage, hash, error, txUrl, walletText = 'Confirm in your wallet…', successText = 'Confirmed on-chain', step, approvalHash, detail, still = false }: Props) {
  if (stage === 'idle') return null
  const stepText = step === 'approve' ? 'Step 1 of 2: approve exactly this amount in your wallet…' : step === 'pay' && approvalHash ? 'Step 2 of 2: confirm the payment in your wallet…' : walletText
  const approval = approvalHash && txUrl ? <p className="text-xs"><span style={{ color: 'var(--muted)' }}>Approval: </span><ExplorerLink href={txUrl(approvalHash)}>{shortHash(approvalHash)}</ExplorerLink></p> : null
  return (
    <div role="status" aria-live="polite" className={`inner mt-4 p-4 ${still ? 'bridge-progress' : 'swap-in-up'}`}>
      {stage === 'wallet' && (
        <div className={`${still ? '' : 'fade-slide '}flex items-center gap-3`}>
          <StatusRing state="wallet" still={still} />
          <div className="min-w-0 space-y-0.5"><p className="text-sm font-semibold">{stepText}</p>{approval}</div>
        </div>
      )}
      {stage === 'confirming' && (
        <div className={`${still ? '' : 'fade-slide '}flex items-center gap-3`}>
          <StatusRing state="pending" still={still} />
          <div className="min-w-0 space-y-0.5">
            <p className="text-sm font-semibold">Pending: waiting for confirmation…</p>
            {hash && <p className="mono truncate text-xs" style={{ color: 'var(--muted)' }}>{shortHash(hash)}</p>}
            {approval}
          </div>
        </div>
      )}
      {stage === 'success' && (
        <div className={`${still ? '' : 'fade-slide '}flex items-start gap-3`}>
          <StatusRing state="success" still={still} />
          <div className="min-w-0 space-y-1">
            <p className="text-sm font-semibold" style={{ color: 'var(--success)' }}>{successText}</p>
            {hash && (
              <p className="flex flex-wrap items-center gap-3 text-xs">
                <span className="mono break-all" style={{ color: 'var(--muted)' }}>{hash}</span>
                {txUrl && <ExplorerLink href={txUrl(hash)}>View on explorer</ExplorerLink>}
              </p>
            )}
          </div>
        </div>
      )}
      {stage === 'error' && (
        <div className={`${still ? '' : 'fade-slide '}flex items-start gap-3`}>
          <StatusRing state="failed" still={still} />
          <div className="min-w-0 space-y-1">
            <p className="text-sm font-semibold" style={{ color: 'var(--danger)' }}>{error ?? 'Something went wrong.'}</p>
            {hash && txUrl && <ExplorerLink href={txUrl(hash)}>View on explorer</ExplorerLink>}
            {approval}
            {detail && (
              <details className="text-xs" style={{ color: 'var(--muted)' }}>
                <summary className="cursor-pointer select-none">Technical details</summary>
                <p className="mono mt-1 break-words">{detail}</p>
              </details>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
