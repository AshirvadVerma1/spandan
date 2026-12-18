import { buildHealth, buildReadiness, redisState } from '../services/health.js'

describe('health builders', () => {
  const base = { version: '0.5.0', mongoReadyState: 1, redis: 'connected', flags: { answerQueue: false }, commit: 'a1b2c3d', uptimeSec: 12.4, now: new Date('2026-11-22T10:00:00Z') }

  it('keeps every legacy field and adds the new ones', () => {
    const h = buildHealth(base)
    expect(h.status).toBe('ok')
    expect(h.version).toBe('0.5.0')
    expect(h.timestamp).toBe('2026-11-22T10:00:00.000Z')
    expect(h.mongodb).toBe('connected')
    expect(h.redis).toBe('connected')
    expect(h.commit).toBe('a1b2c3d')
    expect(h.uptimeSec).toBe(12)
    expect(h.flags).toEqual({ answerQueue: false })
    expect('answerQueueDepth' in h).toBe(false)
  })

  it('reports disconnected mongo and queue depth', () => {
    expect(buildHealth({ ...base, mongoReadyState: 0, queueDepth: 7 }).mongodb).toBe('disconnected')
    expect(buildHealth({ ...base, queueDepth: 7 }).answerQueueDepth).toBe(7)
  })

  it('redis state names', () => {
    expect(redisState({ configured: false, ready: false })).toBe('disabled')
    expect(redisState({ configured: true, ready: true })).toBe('connected')
    expect(redisState({ configured: true, ready: false })).toBe('down')
  })

  it('readiness is 503 when mongo is down or configured redis is down', () => {
    expect(buildReadiness({ mongoReadyState: 1, redis: 'disabled' }).statusCode).toBe(200)
    expect(buildReadiness({ mongoReadyState: 1, redis: 'connected' }).statusCode).toBe(200)
    expect(buildReadiness({ mongoReadyState: 0, redis: 'connected' }).statusCode).toBe(503)
    expect(buildReadiness({ mongoReadyState: 1, redis: 'down' }).statusCode).toBe(503)
  })
})
