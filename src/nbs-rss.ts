import { fetchFeed, MAX_NBS_FEED_BYTES, NBS_FEED } from './market-events.ts'

const NBS_TTL_MS = 15 * 60_000

interface NbsCacheEntry {
  pending?: Promise<string>
  cached?: { xml: string; expires: number }
}

const cacheByFetcher = new WeakMap<typeof fetch, NbsCacheEntry>()

export function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      value => { signal.removeEventListener('abort', onAbort); resolve(value) },
      error => { signal.removeEventListener('abort', onAbort); reject(error) },
    )
  })
}

export function loadNbsRss(fetcher: typeof fetch, signal: AbortSignal, now: () => number = Date.now): Promise<string> {
  if (signal.aborted) return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
  let entry = cacheByFetcher.get(fetcher)
  if (!entry) {
    entry = {}
    cacheByFetcher.set(fetcher, entry)
  }
  const current = now()
  if (entry.cached && current < entry.cached.expires) {
    return Promise.resolve(entry.cached.xml)
  }
  if (!entry.pending) {
    // Decouple the shared in-flight request from any single caller's AbortSignal;
    // fetchFeed enforces its own bounded timeout while each waiter races its own signal.
    const sharedSignal = new AbortController().signal
    const request = fetchFeed(fetcher, NBS_FEED, sharedSignal, MAX_NBS_FEED_BYTES)
      .then(xml => {
        entry!.cached = { xml, expires: now() + NBS_TTL_MS }
        return xml
      })
      .finally(() => {
        if (entry!.pending === request) entry!.pending = undefined
      })
    entry.pending = request
  }
  return raceAbort(entry.pending, signal)
}

export function clearNbsRssCache(fetcher?: typeof fetch): void {
  if (fetcher) cacheByFetcher.delete(fetcher)
}
