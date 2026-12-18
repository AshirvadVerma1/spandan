// PR-2 — client retry for answer submits: exponential backoff with FULL jitter, Retry-After aware.
//   201 / 202            -> done
//   409 (already there)  -> done, the first answer wins (unique index)
//   503 / 429 + Retry-After -> wait Retry-After + jitter, retry
//   network error / timeout / other 5xx -> backoff, retry (500 ms .. 8 s, at most 6 tries)
//   400 / 401 / 403 / 404 -> permanent, do not retry (the caller shows the reason)
// The measured response time is fixed by the CALLER at click time, so a retry never changes points.

export const RETRY_DEFAULTS = { baseMs: 500, capMs: 8000, maxTries: 6 }

export function backoffDelay(attempt, { baseMs, capMs }, rand = Math.random) {
  // full jitter: random between 0 and min(cap, base * 2^attempt)
  return Math.floor(rand() * Math.min(capMs, baseMs * 2 ** attempt))
}

export function retryAfterMs(res) {
  const h = res?.headers?.get?.('Retry-After')
  const s = Number(h)
  return Number.isFinite(s) && s > 0 ? s * 1000 : 0
}

// Returns { ok, status, data, attempts, reason? }. reason: 'network' | 'busy' | 'rejected'.
export async function postWithRetry(doFetch, opts = {}) {
  const o = { ...RETRY_DEFAULTS, ...opts }
  const sleep = o.sleep || ((ms) => new Promise(r => setTimeout(r, ms)))
  const rand = o.rand || Math.random
  let last = { ok: false, status: 0, data: null, reason: 'network' }
  for (let attempt = 0; attempt < o.maxTries; attempt++) {
    let res
    try {
      res = await doFetch()
    } catch {
      last = { ok: false, status: 0, data: null, reason: 'network', attempts: attempt + 1 }
      if (attempt < o.maxTries - 1) await sleep(backoffDelay(attempt, o, rand))
      continue
    }
    let data = null
    try { data = await res.json() } catch { /* body is optional */ }
    if (res.status === 201 || res.status === 202 || (res.ok && res.status < 300)) return { ok: true, status: res.status, data, attempts: attempt + 1 }
    if (res.status === 409) return { ok: true, status: 409, data, attempts: attempt + 1, duplicate: true }
    const retriable = res.status === 503 || res.status === 429 || res.status >= 500
    last = { ok: false, status: res.status, data, attempts: attempt + 1, reason: retriable ? 'busy' : 'rejected' }
    if (!retriable) return last
    if (attempt < o.maxTries - 1) await sleep(retryAfterMs(res) + backoffDelay(attempt, o, rand))
  }
  return last
}
