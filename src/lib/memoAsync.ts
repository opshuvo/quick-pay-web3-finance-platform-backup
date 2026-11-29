/**
 * Shares one request between everything that asks for the same thing at about the same time, and reuses the answer for a short
 * while. A failure is never kept: the next caller simply asks again. Used for the chain lists, which several parts of the page read.
 */
export function memoAsync<T>(load: () => Promise<T>, ttlMs: number): () => Promise<T> {
  let entry: { at: number; promise: Promise<T> } | null = null
  return () => {
    if (entry && Date.now() - entry.at < ttlMs) return entry.promise
    const promise = load()
    entry = { at: Date.now(), promise }
    promise.catch(() => {
      if (entry?.promise === promise) entry = null
    })
    return promise
  }
}
