export type TxErrorKind =
  | 'rejected'
  | 'funds'
  | 'allowance'
  | 'paused'
  | 'reverted'
  | 'gas'
  | 'network'
  | 'wallet'
  | 'unknown'

export interface ParsedError {
  kind: TxErrorKind
  message: string
  /** A short, sanitised line from the original error, for support. Safe to show; never holds URLs, keys or tokens. */
  detail?: string
}

interface ErrorLike {
  name?: string
  code?: number
  shortMessage?: string
  message?: string
  details?: string
  metaMessages?: string[]
  cause?: ErrorLike
  /** viem's decoded revert: the custom error's name, or the reason string, or the raw 4-byte signature. */
  data?: { errorName?: string }
  reason?: string
  signature?: string
}

/**
 * Everything worth matching in an error's cause chain, lower-cased. viem appends the whole request (addresses, gas, fee caps) to an
 * error's message, which would make every failure look like a fee problem, so only the first paragraph of each message is read.
 * `rootText` is the innermost error, which for a failed wallet request is the wallet's own answer.
 */
function chainText(error: unknown): { text: string; rootText: string; codes: number[]; names: string[]; root?: ErrorLike } {
  const parts: string[] = []
  const codes: number[] = []
  const names: string[] = []
  let current = error as ErrorLike | null | undefined
  let root: ErrorLike | undefined
  let rootText = ''
  for (let depth = 0; current && depth < 6; depth++) {
    if (typeof current === 'string') {
      parts.push(current)
      rootText = current
      break
    }
    // A decoded revert carries its meaning in dedicated fields, and as an "Error: Name()" line among the call details.
    const errorLine = (current.metaMessages ?? []).filter((m) => /^\s*error:/i.test(m)).join(' ')
    const own = [current.shortMessage, current.message?.split('\n\n')[0], current.details, current.data?.errorName, current.reason, current.signature, errorLine].filter(Boolean).join(' ')
    parts.push(own)
    rootText = own
    root = current
    if (typeof current.code === 'number') codes.push(current.code)
    if (current.name) names.push(current.name)
    current = current.cause
  }
  return { text: parts.join(' ').toLowerCase(), rootText: rootText.toLowerCase(), codes, names, root }
}

/** One short line of the original error with links, long hex and access tokens removed. */
export function sanitizeDetail(error: unknown): string | undefined {
  // The innermost error is what the wallet or node actually said; the wrappers around it only describe the call.
  let inner = error as ErrorLike | null | undefined
  for (let depth = 0; inner?.cause && depth < 6; depth++) inner = inner.cause
  const e = inner
  const raw = (typeof inner === 'string' ? inner : e?.details || e?.shortMessage || e?.message?.split('\n\n')[0] || '').split('\n')[0]
  const clean = raw
    .replace(/https?:\/\/\S+/gi, '[link]')
    .replace(/[?&](?:_rpc_token|token|key|apikey|api_key)=\S+/gi, '')
    .replace(/0x[0-9a-fA-F]{100,}/g, '0x…')
    .replace(/\s+/g, ' ')
    .trim()
  if (!clean) return undefined
  const label = e?.name && e.name !== 'Error' && !clean.includes(e.name) ? `${e.name}: ` : ''
  return `${label}${clean}`.slice(0, 240)
}

/** The Quick Pay router's custom error selectors, for errors that arrive as raw bytes from a wallet or node. */
const ROUTER_ERROR_SELECTORS: Record<string, string> = {
  '0x82987a24': 'selfpayment',
  '0x1f2a2005': 'zeroamount',
  '0x17858bbe': 'invalidrecipient',
  '0xd92e233d': 'invalidrecipient',
  '0xd93c0665': 'enforcedpause',
}

/** The revert reason viem prints ("... reverted with the following reason: X"), when there is one. */
function revertReason(text: string): string | undefined {
  const m = text.match(/reverted with the following reason:\s*([^|\n]+)/i) ?? text.match(/execution reverted:?\s*([^|\n]+)/i)
  const reason = m?.[1]?.trim()
  return reason && reason.length <= 120 ? reason : undefined
}

/**
 * Turns a wallet, RPC or contract error into a safe, specific message. Raw errors never reach the UI, but the original
 * error is kept as a sanitised `detail` line so a failure can still be traced.
 */
export function parseTxError(error: unknown): ParsedError {
  const chain = chainText(error)
  const { codes, names, rootText } = chain
  // A router error that arrived as bare bytes is replaced by its name, so it is explained like any other.
  let text = chain.text
  for (const [selector, name] of Object.entries(ROUTER_ERROR_SELECTORS)) if (text.includes(selector)) text += ` ${name}`
  const detail = sanitizeDetail(error)
  const done = (kind: TxErrorKind, message: string): ParsedError => ({ kind, message, detail })
  const has = (...needles: string[]) => needles.some((n) => text.includes(n))

  if (codes.includes(4001) || codes.includes(5000) || has('user rejected', 'user denied', 'rejected the request', 'request rejected', 'user cancelled', 'user canceled', 'declined')) {
    return done('rejected', 'You cancelled the request in your wallet. Nothing was sent.')
  }

  // The token contract refusing to move more than the approval allows is not the same as a low balance.
  if (has('exceeds allowance', 'insufficient allowance', 'allowance too low')) {
    return done('allowance', "The USDC approval for this payment isn't active yet, so the payment was not sent. Wait a few seconds and try again. You will not be asked to approve twice.")
  }
  if (has('exceeds balance', 'insufficient balance', 'balance too low', 'insufficient funds', 'insufficient usdc')) {
    return done('funds', 'Not enough USDC for this amount plus the network fee.')
  }
  if (has('enforcedpause', 'paused')) {
    return done('paused', 'The Quick Pay contract is paused by its owner, so payments through it are off for now. Nothing was sent.')
  }
  if (has('selfpayment')) return done('reverted', "You can't pay your own address.")
  if (has('zeroamount')) return done('reverted', 'The amount must be greater than zero.')
  if (has('invalidrecipient')) return done('reverted', "That address can't receive payments through Quick Pay.")
  if (has('blacklist', 'blocklist')) {
    return done('reverted', 'USDC refused this transfer because one of the addresses is on its compliance block list. Nothing moved.')
  }

  if (has('chain mismatch', 'does not match the target chain', 'wrong chain', 'unrecognized chain', 'chain not configured', 'chainnotconfigured', 'switch chain', 'switch network')) {
    return done('network', 'Your wallet is on a different network than this payment. Switch to Arc Mainnet in your wallet and try again.')
  }
  if (has('nonce', 'already known', 'replacement transaction')) {
    return done('network', 'Your wallet has another transaction pending or out of order. Wait for it to finish, then try again.')
  }
  if (has('intrinsic gas too low', 'out of gas', 'gas required exceeds', 'gas limit', 'gas too low')) {
    return done('gas', 'The gas limit was too low for this transaction, so it was not sent. Try again.')
  }
  if (has('underpriced', 'max fee per gas less than', 'fee cap', 'maxfeepergas')) {
    return done('gas', 'The network fee was too low for Arc at this moment. Try again and your wallet will use a current fee.')
  }

  // Wallet connection problems (a WalletConnect session that expired, or a wallet that went away).
  if (has('no matching key', 'session topic', 'pairing topic', 'connector not connected', 'connectornotconnected', 'provider not found', 'providernotfound', 'session expired', 'session disconnected', 'not connected', 'disconnected')) {
    return done('wallet', 'Your wallet connection was lost. Reconnect your wallet, then try again. Nothing was sent.')
  }
  if (has('method not supported', 'unsupported method', 'does not exist', 'is not available', 'not implemented', 'methodnotfound', 'method not found') || codes.includes(-32601) || codes.includes(4200)) {
    return done('wallet', "Your wallet doesn't support sending this request on Arc. Try another wallet, or reconnect and try again.")
  }
  if (has('internal json-rpc error', 'internal error', 'unknown error', 'unknownrpcerror', 'something went wrong') || codes.includes(-32603) || codes.includes(-32000)) {
    const reason = revertReason(rootText)
    return done('wallet', reason ? `Your wallet could not send this payment: ${reason}. Nothing was sent.` : 'Your wallet could not prepare this transaction and returned an internal error, so no transaction was sent. Reconnect your wallet and try again. If it keeps failing, use another wallet.')
  }

  if (has('http request failed', 'status: 429', 'too many requests', 'rate limit', 'failed to fetch', 'networkerror', 'network error', 'network request failed', 'timed out', 'timeout', 'econn', 'fetch failed', 'status: 5')) {
    return done('network', 'Arc could not be reached for a moment. Check your connection and try again. Nothing was sent.')
  }
  // Only a genuine revert from the node counts here: viem words every failed call "reverted", including a wallet that simply said no.
  if (rootText.includes('reverted') || names.includes('ContractFunctionRevertedError') || names.includes('ExecutionRevertedError')) {
    const reason = revertReason(text)
    return done('reverted', reason ? `Arc rejected this payment: ${reason}. Nothing was sent.` : 'The payment would fail on Arc, so it was not sent.')
  }
  if (has('network')) return done('network', 'Network issue. Check your connection and try again.')

  return done('unknown', 'The wallet or network returned an error Quick Pay does not recognise. No transaction hash came back, so check your wallet activity before trying again. The technical details below can help support.')
}
