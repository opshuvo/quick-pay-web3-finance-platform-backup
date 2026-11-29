import { Check, Clock, X } from 'lucide-react'
import { ChainIcon } from '@/components/BridgeCard'

export type StepState = 'done' | 'active' | 'todo' | 'failed'

export interface ProgressStep {
  label: string
  detail?: string
  state: StepState
}

/** Vertical progress list. Completely static: a step is `done` only when its fact was verified, never by elapsed time. */
export function BridgeProgress({ steps }: { steps: ProgressStep[] }) {
  return (
    <ol className="bridge-progress space-y-3" aria-label="Bridge progress">
      {steps.map((s) => (
        <li key={s.label} className="flex items-start gap-3">
          <span className="bp-mark" data-state={s.state} aria-hidden>
            {s.state === 'done' ? <Check className="size-3.5" /> : s.state === 'failed' ? <X className="size-3.5" /> : s.state === 'active' ? <Clock className="size-3.5" /> : null}
          </span>
          <div className="min-w-0">
            <p className="text-sm font-semibold" style={{ color: s.state === 'todo' ? 'var(--muted)' : undefined }}>{s.label}</p>
            {s.detail && <p className="text-xs" style={{ color: 'var(--muted)' }}>{s.detail}</p>}
          </div>
        </li>
      ))}
    </ol>
  )
}

export type FlowState = 'idle' | 'active' | 'done' | 'failed'

const STATE_WORD: Record<FlowState, string> = { idle: 'Checking', active: 'Pending', done: 'Complete', failed: 'Failed' }

/**
 * A static summary of one transfer: where it left, where it is going, how much, and one clear status. Nothing here moves.
 * The three-part bar below is read from the state the caller verified: Sent is always done, Delivered is done only once the
 * destination transaction was verified, and a failure is marked at the part that failed.
 */
export function BridgeFlow({ from, to, state, fromName, toName, amount, symbol }: { from: number; to: number; state: FlowState; fromName: string; toName: string; amount?: string; symbol?: string }) {
  const parts: { label: string; mark: 'done' | 'active' | 'todo' | 'failed' }[] =
    state === 'done'
      ? [{ label: 'Sent', mark: 'done' }, { label: 'In transit', mark: 'done' }, { label: 'Delivered', mark: 'done' }]
      : state === 'failed'
        ? [{ label: 'Sent', mark: 'done' }, { label: 'In transit', mark: 'failed' }, { label: 'Delivered', mark: 'todo' }]
        : state === 'active'
          ? [{ label: 'Sent', mark: 'done' }, { label: 'In transit', mark: 'active' }, { label: 'Delivered', mark: 'todo' }]
          : [{ label: 'Sent', mark: 'active' }, { label: 'In transit', mark: 'todo' }, { label: 'Delivered', mark: 'todo' }]
  return (
    <div className="bridge-progress route" data-state={state} role="group" aria-label={`${fromName} to ${toName}: ${STATE_WORD[state]}`}>
      <div className="route-ends">
        <div className="route-end">
          <ChainIcon chainId={from} name={fromName} size={28} />
          <span className="min-w-0"><span className="route-cap">From</span><span className="route-name">{fromName}</span></span>
        </div>
        <span className="route-arrow" aria-hidden>→</span>
        <div className="route-end route-end-to">
          <ChainIcon chainId={to} name={toName} size={28} />
          <span className="min-w-0"><span className="route-cap">To</span><span className="route-name">{toName}</span></span>
        </div>
      </div>
      <div className="route-meta">
        {amount && <span className="route-amount">{amount} {symbol}</span>}
        <span className="route-status" data-state={state}>{STATE_WORD[state]}</span>
      </div>
      <ol className="route-bar" aria-hidden>
        {parts.map((p) => (
          <li key={p.label} data-mark={p.mark}>
            <span className="route-seg" />
            <span className="route-seg-label">{p.label}</span>
          </li>
        ))}
      </ol>
    </div>
  )
}
