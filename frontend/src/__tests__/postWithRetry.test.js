import { postWithRetry, backoffDelay, retryAfterMs } from '../lib/postWithRetry.js'

const res = (status, body = {}, headers = {}) => ({ status, ok: status >= 200 && status < 300, json: async () => body, headers: { get: (k) => headers[k] ?? null } })
const noSleep = { sleep: async () => {}, rand: () => 0.5 }

describe('postWithRetry', () => {
  it('201 is done on the first try', async () => {
    const r = await postWithRetry(async () => res(201, { queued: true }), noSleep)
    expect(r.ok).toBe(true)
    expect(r.attempts).toBe(1)
  })

  it('409 means already stored: done, the first answer wins', async () => {
    const r = await postWithRetry(async () => res(409), noSleep)
    expect(r.ok).toBe(true)
    expect(r.duplicate).toBe(true)
  })

  it('503 waits Retry-After plus jitter then succeeds', async () => {
    const waits = []
    let n = 0
    const r = await postWithRetry(async () => (++n < 3 ? res(503, {}, { 'Retry-After': '3' }) : res(201)), { sleep: async (ms) => waits.push(ms), rand: () => 0 })
    expect(r.ok).toBe(true)
    expect(r.attempts).toBe(3)
    expect(waits).toEqual([3000, 3000])
  })

  it('network errors retry up to 6 times, then give up with reason network', async () => {
    let n = 0
    const r = await postWithRetry(async () => { n++; throw new Error('offline') }, noSleep)
    expect(n).toBe(6)
    expect(r.ok).toBe(false)
    expect(r.reason).toBe('network')
  })

  it('permanent errors are not retried', async () => {
    let n = 0
    const r = await postWithRetry(async () => { n++; return res(403, { error: 'no' }) }, noSleep)
    expect(n).toBe(1)
    expect(r.reason).toBe('rejected')
  })

  it('backoff is full jitter, capped at 8 s', () => {
    const o = { baseMs: 500, capMs: 8000 }
    expect(backoffDelay(0, o, () => 1)).toBe(500)
    expect(backoffDelay(10, o, () => 1)).toBe(8000)
    expect(backoffDelay(3, o, () => 0)).toBe(0)
    expect(retryAfterMs(res(503, {}, { 'Retry-After': '4' }))).toBe(4000)
    expect(retryAfterMs(res(503))).toBe(0)
  })
})
