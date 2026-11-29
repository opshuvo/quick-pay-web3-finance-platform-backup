import { useEffect, useRef } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { recordConfirmedTx } from '@/lib/chainHistory/record'
import { ARC_CHAIN_ID } from '@/lib/arc'
import { BridgeFlow, BridgeProgress } from '@/components/BridgeProgress'
import { isTerminal, trackedSummary, type Tracked } from '@/lib/bridgeStatus'
import { ExplorerLink, StatusBadge } from '@/components/ui'
import { activityApi } from '@/lib/activity'
import { getPublicClient } from 'wagmi/actions'
import { config } from '@/config'
import { acrossApi, type AcrossChain } from '@/lib/across'
import { lifiApi } from '@/lib/lifi'
import { CircleResume } from '@/components/CircleResume'
import { deriveCircleTrack, fetchIris, mintHashOf, type ReceiptState } from '@/lib/circleStatus'
import { createPublicClient, http } from 'viem'
import { ApiError, isServiceDown } from '@/lib/api'
import type { StoredBridge } from '@/lib/bridgeStore'
import { chainLabel, explorerTxUrl } from '@/lib/chains'
import { displayUnits, formatDateTime } from '@/lib/format'

/** Tracks one bridge: verified record from the history service, falling back to Across's own status. */
export function BridgeTracker({ item, chains, expanded }: { item: StoredBridge; chains?: AcrossChain[]; expanded?: boolean }) {
  const tracked = useQuery<Tracked>({
    queryKey: ['bridge-track', item.hash],
    retry: false,
    refetchInterval: (query) => (isTerminal(query.state.data) ? false : 6_000),
    queryFn: async () => {
      if (item.provider === 'circle' && item.circle) {
        // Three independent reads: the burn on the source chain, Circle's message record, and the mint on the destination chain.
        const c = item.circle
        const receiptState = async (client: { getTransactionReceipt: (a: { hash: `0x${string}` }) => Promise<{ status: string }> } | undefined, hash: `0x${string}`): Promise<ReceiptState> => {
          if (!client) return 'unknown'
          try {
            return (await client.getTransactionReceipt({ hash })).status === 'success' ? 'success' : 'reverted'
          } catch {
            return 'missing'
          }
        }
        const source = await receiptState(getPublicClient(config, { chainId: item.originChainId as never }), item.hash)
        const iris = source === 'success' ? await fetchIris(c.fromDomain, item.hash).catch(() => null) : null
        const mint = mintHashOf(iris, c)
        const destClient = mint ? (c.toRpc ? createPublicClient({ transport: http(c.toRpc) }) : getPublicClient(config, { chainId: item.destinationChainId as never })) : undefined
        const destReceipt = mint ? await receiptState(destClient, mint) : 'unknown'
        return { source: 'circle', track: deriveCircleTrack({ mode: c.mode, source, iris, mint, destReceipt }) }
      }
      if (item.provider === 'lifi') {
        const status = await lifiApi.status(item.hash, item.originChainId, item.destinationChainId)
        // "Complete" needs the destination transaction read back from the destination chain as successful. If this app has
        // no connection to that chain, the answer stays "per LI.FI" instead of claiming more than was checked.
        let destinationVerified = false
        const receiving = status.status === 'DONE' && status.substatus !== 'REFUNDED' ? status.receiving?.txHash : undefined
        if (receiving) {
          const client = getPublicClient(config, { chainId: item.destinationChainId as never })
          const receipt = await client?.getTransactionReceipt({ hash: receiving as `0x${string}` }).catch(() => null)
          destinationVerified = receipt?.status === 'success'
        }
        return { source: 'lifi', status, destinationVerified }
      }
      try {
        const refreshed = await activityApi.refreshBridge(item.hash, item.originChainId)
        if (refreshed.activity) return { source: 'verified', activity: refreshed.activity }
        if (item.inputToken && item.outputToken && item.recipient && item.expectedOutput) {
          const recorded = await activityApi.recordBridge({
            txHash: item.hash,
            wallet: item.wallet ?? '',
            originChainId: item.originChainId,
            inputToken: item.inputToken,
            outputToken: item.outputToken,
            recipient: item.recipient,
            expectedOutput: item.expectedOutput,
            feeAmount: item.feeAmount ?? '0',
            inputSymbol: item.inputSymbol ?? item.symbol,
            inputDecimals: item.inputDecimals ?? 6,
            outputSymbol: item.outputSymbol ?? item.symbol,
            outputDecimals: item.outputDecimals ?? 6,
          })
          return recorded.recorded ? { source: 'verified', activity: recorded.activity } : { source: 'waiting', reason: recorded.reason }
        }
        return { source: 'waiting', reason: 'No quote details were saved on this device for this transfer.' }
      } catch (error) {
        if (!isServiceDown(error)) throw error
        try {
          const status = await acrossApi.status(item.hash)
          // "Complete" needs the fill read back from the destination chain as successful. A chain this app is not connected to cannot be checked, so it stays "per Across".
          let destinationVerified: boolean | null = null
          const fill = status?.status === 'filled' ? status.fillTxnRef : undefined
          if (fill) {
            const client = getPublicClient(config, { chainId: item.destinationChainId as never })
            if (client) destinationVerified = (await client.getTransactionReceipt({ hash: fill as `0x${string}` }).catch(() => null))?.status === 'success'
          }
          return { source: 'across', status, destinationVerified }
        } catch (inner) {
          if (inner instanceof ApiError && inner.status === 404) return { source: 'waiting', reason: 'Across has not indexed the deposit yet.' }
          throw inner
        }
      }
    },
  })
  const summary = trackedSummary(tracked.data)
  const activity = tracked.data?.source === 'verified' ? tracked.data.activity : undefined
  const destHash = activity?.destinationTxHash ?? (tracked.data?.source === 'across' ? tracked.data.status?.fillTxnRef : tracked.data?.source === 'lifi' ? tracked.data.status?.receiving?.txHash : tracked.data?.source === 'circle' && 'hash' in tracked.data.track ? tracked.data.track.hash : undefined)
  // A bridge that arrived on Arc: its delivery is read from Arc and listed in History as a bridge, not as a plain receipt.
  const queryClient = useQueryClient()
  const listed = useRef<string | null>(null)
  const delivered = tracked.data?.source === 'verified' ? (activity?.status === 'filled' && activity.destinationVerified) : tracked.data?.source === 'across' ? tracked.data.status?.status === 'filled' && tracked.data.destinationVerified === true : tracked.data?.source === 'lifi' ? tracked.data.destinationVerified : tracked.data?.source === 'circle' && tracked.data.track.phase === 'delivered' && tracked.data.track.verified
  useEffect(() => {
    if (!delivered || !destHash || !item.wallet || item.destinationChainId !== ARC_CHAIN_ID || listed.current === destHash) return
    listed.current = destHash
    void recordConfirmedTx({ address: item.wallet, hash: destHash, queryClient, bridgeFill: true })
  }, [delivered, destHash, item.wallet, item.destinationChainId, queryClient])
  const sentUrl = explorerTxUrl(chains, item.originChainId, item.hash)
  const gotUrl = destHash ? explorerTxUrl(chains, item.destinationChainId, destHash) : undefined

  return (
    <li className="py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-semibold">{item.amount} {item.symbol} · {chainLabel(chains, item.originChainId)} → {chainLabel(chains, item.destinationChainId)}</p>
          <p className="text-xs" style={{ color: 'var(--muted)' }}>{formatDateTime(item.createdAt)}</p>
        </div>
        <div className="flex items-center gap-3">
          <StatusBadge tone={tracked.isError ? 'neutral' : summary.tone}>{tracked.isError ? 'Status unavailable' : summary.label}</StatusBadge>
          {sentUrl && <ExplorerLink href={sentUrl}>Sent</ExplorerLink>}
          {gotUrl && <ExplorerLink href={gotUrl}>Received</ExplorerLink>}
        </div>
      </div>
      {!tracked.isError && (
        <div className="mt-3">
          <BridgeFlow amount={item.amount} symbol={item.symbol} from={item.originChainId} to={item.destinationChainId} fromName={chainLabel(chains, item.originChainId)} toName={chainLabel(chains, item.destinationChainId)} state={!tracked.data ? 'idle' : summary.tone === 'success' ? 'done' : summary.tone === 'danger' ? 'failed' : 'active'} />
        </div>
      )}
      {(expanded || !isTerminal(tracked.data)) && !tracked.isError && (
        <div className="mt-4"><BridgeProgress steps={summary.steps} /></div>
      )}
      {tracked.data?.source === 'circle' && (tracked.data.track.phase === 'awaiting-mint' || tracked.data.track.phase === 'mint-failed') && <CircleResume item={item} />}
      {activity?.amountOut && activity.destinationVerified && (
        <p className="mt-2 text-xs" style={{ color: 'var(--success)' }}>
          Received {displayUnits(BigInt(activity.amountOut), activity.tokenOutDecimals ?? 6, 2, 6)} {activity.tokenOutSymbol ?? ''} (read from the destination transaction)
        </p>
      )}
    </li>
  )
}
