import { useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { parseUnits, type EIP1193Provider } from 'viem'
import { useAccount, usePublicClient } from 'wagmi'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, ArrowDownUp, Check, RefreshCw, ShieldCheck } from 'lucide-react'
import NetworkArc from '@web3icons/react/icons/networks/NetworkArc'
import { AmountInput } from '@/components/AmountInput'
import { TokenIcon } from '@/components/TokenIcon'
import { TxProgress } from '@/components/TxProgress'
import { ExplorerLink, Notice, PageHeader, Row, Skeleton, Spinner, StatusBadge } from '@/components/ui'
import { WalletButton } from '@/components/WalletButton'
import { useArcWallet } from '@/hooks/useArcWallet'
import { useDebounced } from '@/hooks/useDebounced'
import { useTokenList, type ListedToken } from '@/hooks/useTokenList'
import { ARC_CHAIN_ID, arcTxUrl } from '@/lib/arc'
import { recordConfirmedTx } from '@/lib/chainHistory/record'
import { confirmTx } from '@/lib/confirmTx'
import { LARGE_AMOUNT, SLIPPAGE_DEFAULT_BPS, SLIPPAGE_MAX_BPS, SLIPPAGE_PRESETS_BPS, checkSwapInput, circleSwapAlias, describeSwapError, quoteCircleSwap, receivedFromLogs, runCircleSwap, swapAdapter, type CircleSwapQuote } from '@/lib/circleSwap'
import { displayUnits } from '@/lib/format'
import { SingleFlight, type SendState } from '@/lib/sendFlow'
import { formatTokenAmount, parseTokenAmount } from '@/lib/swapAmount'
import { ledgerAdd, ledgerFor, ledgerRehash, ledgerSetStatus, onLedgerChange, type LedgerEntry } from '@/lib/txLedger'

/** Circle's own estimate of the gas fee is paid in USDC on Arc, so a USDC swap needs room for it on top of the amount. */
const feeInUsdc = (quote?: CircleSwapQuote) => quote?.fees.filter((f) => f.kind === 'gas' && f.token === 'USDC').reduce((s, f) => s + Number(f.amount), 0) ?? 0

/** Digits beyond a token's decimals are dropped (rounded down), so a displayed minimum never turns into an impossible raw number. */
function toRaw(text: string, decimals: number): bigint {
  const [whole, frac = ''] = text.split('.')
  return parseUnits(`${whole || '0'}.${frac.slice(0, decimals) || '0'}`, decimals)
}

function Choice({ tokens, value, onChange, label, exclude }: { tokens: ListedToken[]; value?: string; onChange: (address: string) => void; label: string; exclude?: string }) {
  return (
    <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label={label}>
      {tokens.map((t) => {
        const on = value?.toLowerCase() === t.address.toLowerCase()
        const blocked = exclude?.toLowerCase() === t.address.toLowerCase()
        return (
          <button key={t.address} type="button" role="radio" aria-checked={on} disabled={blocked} onClick={() => onChange(t.address)} className="pick-row inner relative flex min-h-[3.25rem] items-center justify-center gap-2 px-2 py-2 text-sm font-semibold disabled:opacity-40" data-selected={on} style={on ? { boxShadow: 'inset 0 0 0 2px var(--accent)' } : undefined}>
            <TokenIcon symbol={t.symbol} size={22} />
            {t.symbol}
            {on && <Check className="size-3.5" aria-hidden style={{ color: 'var(--accent)' }} />}
          </button>
        )
      })}
    </div>
  )
}

function RecentSwaps({ address }: { address?: string }) {
  const rows = useSyncExternalStore(
    (cb) => onLedgerChange(cb),
    () => (address ? ledgerFor(address).filter((e) => e.kind === 'swap').map((e) => `${e.hash}:${e.status}`).join(',') : ''),
    () => '',
  )
  const list = useMemo<LedgerEntry[]>(() => (address && rows ? ledgerFor(address).filter((e) => e.kind === 'swap').slice(0, 5) : []), [address, rows])
  if (list.length === 0) return null
  return (
    <section className="card p-5" aria-label="Swaps from this device">
      <h2 className="display text-base font-semibold">Swaps from this device</h2>
      <ul className="mt-3 divide-y" style={{ borderColor: 'var(--border)' }}>
        {list.map((e) => (
          <li key={e.hash} className="flex items-center justify-between gap-3 py-2.5 text-sm">
            <span className="min-w-0 truncate">{displayUnits(BigInt(e.amount), e.decimals ?? 6, 2, 6)} {e.symbol ?? ''}</span>
            <span className="flex items-center gap-3">
              <StatusBadge tone={e.status === 'confirmed' ? 'success' : e.status === 'failed' ? 'danger' : 'warn'}>{e.status === 'confirmed' ? 'Confirmed' : e.status === 'failed' ? 'Failed' : 'Pending'}</StatusBadge>
              <ExplorerLink href={arcTxUrl(e.hash)}>View</ExplorerLink>
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

export default function CircleSwap({ providerTabs }: { providerTabs: ReactNode }) {
  const wallet = useArcWallet()
  const { address, connector } = useAccount()
  const publicClient = usePublicClient({ chainId: ARC_CHAIN_ID })
  const queryClient = useQueryClient()
  const list = useTokenList()
  const flight = useRef(new SingleFlight())

  // Only tokens that Circle swaps on Arc AND whose own contract answered with the published symbol and decimals are offered.
  const swappable = useMemo(() => list.tokens.filter((t) => t.preset && circleSwapAlias(t.symbol)), [list.tokens])
  const [inAddr, setInAddr] = useState<string>()
  const [outAddr, setOutAddr] = useState<string>()
  const [amount, setAmount] = useState('')
  const [slippageBps, setSlippageBps] = useState<number>(SLIPPAGE_DEFAULT_BPS)
  const [run, setRun] = useState<SendState & { received?: string }>({ stage: 'idle' })

  const bySymbol = (s: string) => swappable.find((t) => t.symbol.toLowerCase() === s)
  const tokenIn = swappable.find((t) => t.address.toLowerCase() === inAddr?.toLowerCase()) ?? bySymbol('usdc') ?? swappable[0]
  const tokenOut = swappable.find((t) => t.address.toLowerCase() === outAddr?.toLowerCase() && t.address !== tokenIn?.address) ?? swappable.find((t) => t.address !== tokenIn?.address && t.symbol.toLowerCase() === 'eurc') ?? swappable.find((t) => t.address !== tokenIn?.address)

  const debounced = useDebounced(amount, 450)
  const parsed = tokenIn ? parseTokenAmount(amount, tokenIn.decimals) : undefined
  const input = checkSwapInput({ tokenIn: tokenIn?.symbol, tokenOut: tokenOut?.symbol, amountText: debounced, slippageBps })
  const balance = tokenIn?.balance
  const raw = parsed?.ok ? parsed.value : undefined
  const overBalance = balance !== undefined && raw !== undefined && raw > balance
  const ready = Boolean(address && connector && wallet.onArc && tokenIn && tokenOut && !input && debounced === amount && !overBalance)

  const quote = useQuery({
    queryKey: ['circle-swap-quote', address, tokenIn?.symbol, tokenOut?.symbol, debounced, slippageBps],
    enabled: ready,
    staleTime: 15_000,
    retry: false,
    queryFn: async () => {
      if (!connector || !tokenIn || !tokenOut) throw new Error('Connect your wallet first.')
      const adapter = await swapAdapter((await connector.getProvider()) as EIP1193Provider)
      return quoteCircleSwap(adapter, { tokenIn: circleSwapAlias(tokenIn.symbol)!, tokenOut: circleSwapAlias(tokenOut.symbol)!, amountIn: debounced.trim(), slippageBps })
    },
  })
  const q = quote.data
  const quoteError = quote.isError ? describeSwapError(quote.error) : undefined
  const gasFee = feeInUsdc(q)
  const usdcBalance = list.tokens.find((t) => t.symbol === 'USDC')?.balance
  const feeShort = tokenIn?.symbol === 'USDC' && q && balance !== undefined && raw !== undefined && Number(amount) + gasFee > Number(formatTokenAmount(balance, 6, { maxFrac: 6 }).replace(/,/g, ''))
  const gasShort = tokenIn?.symbol !== 'USDC' && q && usdcBalance !== undefined && gasFee > Number(formatTokenAmount(usdcBalance, 6, { maxFrac: 6 }).replace(/,/g, ''))
  const large = tokenIn && circleSwapAlias(tokenIn.symbol) !== 'CIRBTC' && Number(amount) > LARGE_AMOUNT
  const busy = run.stage === 'wallet' || run.stage === 'confirming'
  const canSwap = Boolean(q && quote.isSuccess && !quote.isFetching && !overBalance && !feeShort && !gasShort && !busy && debounced === amount && wallet.onArc)

  function flip() {
    if (busy || !tokenIn || !tokenOut) return
    setInAddr(tokenOut.address)
    setOutAddr(tokenIn.address)
    setAmount('')
    setRun({ stage: 'idle' })
  }

  async function swapNow() {
    // The one place a swap starts: the click on the Swap button, with the quote on screen. Never from an effect or after a quote.
    if (!q || !connector || !address || !publicClient || !tokenIn || !tokenOut) return
    const input = q
    await flight.current.run(async () => {
      setRun({ stage: 'wallet' })
      try {
        const adapter = await swapAdapter((await connector.getProvider()) as EIP1193Provider)
        const out = await runCircleSwap(adapter, { tokenIn: input.tokenIn, tokenOut: input.tokenOut, amountIn: input.amountIn, slippageBps: input.slippageBps })
        // Circle has finished the swap: keep it in History as pending until Arc's own receipt says what happened.
        const tx = await publicClient.getTransaction({ hash: out.txHash }).catch(() => undefined)
        ledgerAdd({ hash: out.txHash, wallet: address, kind: 'swap', to: tx?.to ?? tokenIn.address, token: tokenIn.address, amount: raw?.toString() ?? '0', symbol: tokenIn.symbol, decimals: tokenIn.decimals })
        setRun({ stage: 'confirming', hash: out.txHash })
        const confirmed = await confirmTx(publicClient, out.txHash)
        ledgerRehash(address, out.txHash, confirmed.hash)
        const got = receivedFromLogs(confirmed.receipt.logs, tokenOut.address, address)
        const least = toRaw(input.minimumOutput, tokenOut.decimals)
        const ok = confirmed.receipt.status === 'success' && got >= least && got > 0n
        ledgerSetStatus(address, confirmed.hash, confirmed.receipt.status === 'success' ? 'confirmed' : 'failed')
        if (confirmed.receipt.status !== 'success') setRun({ stage: 'error', hash: confirmed.hash, error: 'The swap failed on-chain. Your tokens were not exchanged.' })
        else if (!ok) setRun({ stage: 'error', hash: confirmed.hash, error: `The transaction was mined, but Arc's receipt does not show at least ${input.minimumOutput} ${tokenOut.symbol} reaching your wallet. Check the transaction on the explorer before swapping again.` })
        else {
          setRun({ stage: 'success', hash: confirmed.hash, received: formatTokenAmount(got, tokenOut.decimals, { maxFrac: 6 }) })
          setAmount('')
          void recordConfirmedTx({ address, hash: confirmed.hash, queryClient })
        }
        for (const key of ['readContract', 'readContracts', 'balance']) void queryClient.invalidateQueries({ queryKey: [key] })
      } catch (error) {
        const e = describeSwapError(error)
        setRun({ stage: 'error', error: e.message, detail: e.detail, cancelled: e.cancelled })
      }
    })
  }

  const loadingList = list.isLoading
  const usable = swappable.length >= 2
  return (
    <div className="mx-auto max-w-lg space-y-6">
      <div>
        <PageHeader title="Swap" subtitle="Swap USDC, EURC and cirBTC on Arc Mainnet with Circle's App Kit. Quotes come live from Circle and every swap is signed in your own wallet." />
        {providerTabs}
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-2 rounded-full border py-1 pl-1.5 pr-3 text-xs font-semibold" style={{ borderColor: 'var(--border)', background: 'var(--surface-muted)', color: 'var(--ink-2)' }}>
            <span className="chain-badge" style={{ width: 20, height: 20 }} role="img" aria-label="Arc logo"><NetworkArc variant="branded" size={20} /></span>
            Arc Mainnet · 5042
          </span>
          {q ? <StatusBadge tone="success"><ShieldCheck className="size-3.5" aria-hidden /> Live Circle quote</StatusBadge> : quoteError && !quoteError.cancelled ? <StatusBadge tone="warn">Quote unavailable</StatusBadge> : <StatusBadge tone="neutral">Quotes from Circle</StatusBadge>}
        </div>
        <div className="card space-y-4 p-5">
          {!wallet.isConnected ? (
            <div className="space-y-3 text-center"><p className="text-sm" style={{ color: 'var(--muted)' }}>Connect a wallet to get a live quote.</p><WalletButton /></div>
          ) : !wallet.onArc ? (
            <div className="space-y-3 text-center"><p className="text-sm" style={{ color: 'var(--muted)' }}>Swaps run on Arc Mainnet. Switch your wallet to Arc to continue.</p><button className="btn btn-primary" disabled={wallet.switching} onClick={() => void wallet.switchToArc()}>{wallet.switching && <Spinner />} Switch to Arc Mainnet</button></div>
          ) : loadingList ? (
            <div className="space-y-3"><Skeleton className="h-24" /><Skeleton className="h-24" /></div>
          ) : !usable ? (
            <Notice tone="warn">Circle swaps need at least two of USDC, EURC and cirBTC, and their contracts could not be verified on Arc just now. Swaps stay off until they can. Nothing is guessed.</Notice>
          ) : (
            <>
              <div className="space-y-2">
                <p className="label">You pay</p>
                <Choice tokens={swappable} value={tokenIn?.address} onChange={(a) => { setInAddr(a); if (a.toLowerCase() === tokenOut?.address.toLowerCase()) setOutAddr(tokenIn?.address) }} label="Token to pay with" />
                <AmountInput value={amount} onChange={(v) => { setAmount(v); if (run.stage === 'success' || run.stage === 'error') setRun({ stage: 'idle' }) }} balance={balance} decimals={tokenIn?.decimals} symbol={tokenIn?.symbol} disabled={busy} onMax={balance !== undefined ? () => setAmount(formatTokenAmount(tokenIn?.symbol === 'USDC' && balance > 30_000n ? balance - 30_000n : balance, tokenIn?.decimals ?? 6, { maxFrac: tokenIn?.decimals ?? 6, minFrac: 0 }).replace(/,/g, '')) : undefined} />
              </div>
              <div className="flex justify-center"><button type="button" onClick={flip} disabled={busy} aria-label="Swap direction" className="swap-flip btn btn-ghost !size-11 !p-0"><ArrowDownUp className="size-4" aria-hidden /></button></div>
              <div className="space-y-2">
                <p className="label">You receive (estimated)</p>
                <Choice tokens={swappable} value={tokenOut?.address} exclude={tokenIn?.address} onChange={(a) => setOutAddr(a)} label="Token to receive" />
                <div className="inner p-4" aria-live="polite">
                  {quote.isFetching && !q ? <Skeleton className="h-8 w-40" /> : <p className="display text-2xl font-semibold tabular-nums">{q ? `${q.estimatedOutput}` : '—'} <span className="text-base font-medium" style={{ color: 'var(--muted)' }}>{tokenOut?.symbol}</span></p>}
                </div>
              </div>
              <div>
                <p className="label mb-2">Slippage tolerance</p>
                <div className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label="Slippage tolerance">
                  {SLIPPAGE_PRESETS_BPS.map((bps) => <button key={bps} type="button" role="radio" aria-checked={slippageBps === bps} className={`chip min-h-9 px-3 ${slippageBps === bps ? 'chip-active' : ''}`} onClick={() => setSlippageBps(bps)}>{bps / 100}%</button>)}
                </div>
                <p className="mt-1 text-xs" style={{ color: 'var(--muted)' }}>The swap fails instead of filling worse than the minimum shown below. Allowed up to {SLIPPAGE_MAX_BPS / 100}%.</p>
              </div>
              {q && (
                <div className="inner divide-y px-4" style={{ borderColor: 'var(--border)' }}>
                  <Row label="Estimated output">{q.estimatedOutput} {tokenOut?.symbol}</Row>
                  <Row label={`Minimum received (${slippageBps / 100}% slippage)`}>{q.minimumOutput} {tokenOut?.symbol}</Row>
                  {q.fees.length === 0 && <Row label="Fees">None reported</Row>}
                  {q.fees.map((f, i) => <Row key={`${f.kind}-${i}`} label={f.label}>{f.amount} {f.token}</Row>)}
                  <Row label="Network">Arc Mainnet</Row>
                </div>
              )}
              <button type="button" className="btn btn-ghost w-full" onClick={() => void quote.refetch()} disabled={!ready || quote.isFetching}>{quote.isFetching ? <Spinner /> : <RefreshCw className="size-4" aria-hidden />} Refresh quote</button>
              <div className="space-y-2">
                {input && amount && input.problem !== 'amount' && <Notice tone="warn">{input.message}</Notice>}
                {overBalance && <Notice tone="danger">That is more than your {tokenIn?.symbol} balance ({tokenIn && balance !== undefined ? formatTokenAmount(balance, tokenIn.decimals) : '—'}).</Notice>}
                {feeShort && <Notice tone="danger">Not enough USDC for the amount plus the network fee. Gas on Arc is paid in USDC.</Notice>}
                {gasShort && <Notice tone="danger">Not enough USDC for the network fee. Gas on Arc is paid in USDC, so add a little USDC first.</Notice>}
                {quoteError && !quoteError.cancelled && <Notice tone="warn">{quoteError.message}</Notice>}
                {large && <Notice tone="warn">This is a large swap. Mainnet swaps move real funds and cannot be reversed. Consider starting with a small amount.</Notice>}
              </div>
              <TxProgress stage={run.stage} hash={run.hash} error={run.error} detail={run.detail} txUrl={arcTxUrl} walletText="Confirm in your wallet. It may first ask you to approve or sign a permit, then to confirm the swap…" successText={run.received ? `Swap confirmed on Arc. ${run.received} ${tokenOut?.symbol} received, read from the receipt.` : 'Swap confirmed on Arc'} />
              <button type="button" className="btn btn-primary w-full" disabled={!canSwap} onClick={() => void swapNow()}>
                {busy && <Spinner />}
                {run.stage === 'wallet' ? 'Confirm in wallet…' : run.stage === 'confirming' ? 'Confirming…' : q ? `Swap ${q.amountIn} ${tokenIn?.symbol} for ≈ ${q.estimatedOutput} ${tokenOut?.symbol}` : 'Enter an amount'}
              </button>
              <p className="flex items-start gap-2 text-xs" style={{ color: 'var(--warn)' }}><AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />This moves real tokens on Arc Mainnet and cannot be reversed. Quotes can move before the swap completes.</p>
              <p className="text-xs" style={{ color: 'var(--muted)' }}>Circle routes each swap through a swap provider, either a third-party aggregator such as LI.FI or Circle, and the provider can vary by route. By swapping you accept that provider's terms of service. Quick Pay never holds your funds or keys.</p>
            </>
          )}
        </div>
      </div>
      <RecentSwaps address={address} />
    </div>
  )
}
