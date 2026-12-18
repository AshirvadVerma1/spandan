import { providerChain, runWithFallback, generateQuizAny, httpStatusFor, isConfigured } from '../services/aiProviders.js'
import { quotaInfo, callGemini, resetModelCache } from '../services/geminiQuiz.js'

const quiet = { warn() {}, error() {}, log() {} }
const qs = [{ type: 'MCQ', question: 'What is 2 + 2 equal to?', explanation: '', options: [{ text: '4', isCorrect: true }, { text: '5', isCorrect: false }, { text: '6', isCorrect: false }] }]
const err = (msg, kind, status = 502) => Object.assign(new Error(msg), { userMessage: msg, kind, status })
const ALL = { MINIMAX_API_KEY: 'a', GOOGLE_API_KEY: 'b', OPENAI_API_KEY: 'c', ANTHROPIC_API_KEY: 'd' }

describe('provider chain', () => {
  it('asked-for first, then MiniMax, Gemini, OpenAI, Anthropic; only those with a key', () => {
    expect(providerChain('openai', ALL)).toEqual(['openai', 'minimax', 'google', 'anthropic'])
    expect(providerChain('minimax', { GOOGLE_API_KEY: 'b' })).toEqual(['google'])   // MiniMax asked but has no key
    expect(providerChain('nonsense', { GEMINI_API_KEY: 'g' })).toEqual(['google'])
    expect(providerChain(undefined, {})).toEqual([])
    expect(isConfigured('openai', { OPENAI_API_KEY: '  ' })).toBe(false)
  })
})

describe('automatic fallback', () => {
  it('no key for the asked provider: skipped, the configured one answers, and the teacher is told', async () => {
    const r = await generateQuizAny({ sourceText: 'topic here', preferred: 'minimax' }, { env: { GOOGLE_API_KEY: 'b' }, log: quiet, deps: { google: async () => ({ questions: qs, model: 'gemini-x' }) } })
    expect(r.provider).toBe('google')
    expect(r.tried).toEqual([{ provider: 'minimax', name: 'MiniMax', reason: 'no API key in backend/.env, skipped' }])
  })

  it('Gemini out of quota -> MiniMax answers (the exact situation from the log)', async () => {
    const r = await generateQuizAny({ sourceText: 'topic here', preferred: 'google' }, { env: { MINIMAX_API_KEY: 'a', GOOGLE_API_KEY: 'b' }, log: quiet, deps: {
      google: async () => { throw err('Gemini free-tier daily limit reached (resets in about 23 hours).', 'quota', 429) },
      minimax: async () => ({ questions: qs, model: 'MiniMax-M2.7' }) } })
    expect(r.provider).toBe('minimax'); expect(r.tried[0].reason).toContain('daily limit')
  })

  it('OpenAI / Anthropic are used through the generic text call and validated', async () => {
    const text = JSON.stringify({ questions: qs })
    const r = await generateQuizAny({ sourceText: 'topic here', preferred: 'openai' }, { env: { OPENAI_API_KEY: 'c' }, log: quiet, deps: { text: async (p, prompt) => { expect(prompt).toContain('Return ONLY valid JSON'); return text } } })
    expect(r.provider).toBe('openai'); expect(r.questions).toHaveLength(1)
    let e
    try { await generateQuizAny({ sourceText: 'topic here' }, { env: { OPENAI_API_KEY: 'c' }, log: quiet, deps: { text: async () => 'sorry, no' } }) } catch (x) { e = x }
    expect(e.userMessage).toContain('OpenAI returned no usable questions')
  })

  it('everything fails: ONE message that says why for each provider', async () => {
    let e
    try { await generateQuizAny({ sourceText: 'topic here' }, { env: { MINIMAX_API_KEY: 'a', GOOGLE_API_KEY: 'b' }, log: quiet, deps: {
      minimax: async () => { throw err('MiniMax rejected the API key.', 'key', 401) },
      google: async () => { throw err('Gemini free-tier daily limit reached.', 'quota', 429) } } }) } catch (x) { e = x }
    expect(e.userMessage).toContain('MiniMax: MiniMax rejected the API key.'); expect(e.userMessage).toContain('Gemini: Gemini free-tier daily limit reached.')
    expect(e.status).toBe(503)
  })

  it('all quota errors say so and give 429', async () => {
    let e
    try { await runWithFallback({ preferred: 'google', env: { GOOGLE_API_KEY: 'b' }, log: quiet, attempt: async () => { throw err('limit', 'quota', 429) } }) } catch (x) { e = x }
    expect(e.status).toBe(429); expect(e.userMessage).toContain('out of quota'); expect(e.userMessage).toContain('add a second provider key')
  })

  it('no key at all: tells exactly what to add', async () => {
    let e
    try { await runWithFallback({ attempt: async () => 1, env: {}, log: quiet }) } catch (x) { e = x }
    expect(e.status).toBe(503); expect(e.userMessage).toContain('MINIMAX_API_KEY'); expect(e.userMessage).toContain('OPENAI_API_KEY')
  })

  it('never tells the browser 401/403 (it would look like a logout)', () => {
    expect(httpStatusFor({ status: 401 })).toBe(502); expect(httpStatusFor({ status: 403 })).toBe(502)
    expect(httpStatusFor({ status: 429 })).toBe(429); expect(httpStatusFor({})).toBe(502)
  })
})

describe('Gemini daily quota (free tier: 20 requests per day per model)', () => {
  beforeEach(() => resetModelCache())
  const daily = { error: { code: 429, message: 'You exceeded your current quota. Please retry in 22h35m18s.', status: 'RESOURCE_EXHAUSTED', details: [
    { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier', quotaValue: '20' }] },
    { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '81318s' }] } }
  const reply = (status, body) => ({ ok: status < 300, status, text: async () => JSON.stringify(body) })

  it('reads the daily flag and the reset time from the error', () => {
    expect(quotaInfo(daily)).toEqual({ daily: true, retrySec: 81318 })
    expect(quotaInfo({ error: { message: 'Resource exhausted. Please retry in 7s.', details: [] } })).toEqual({ daily: false, retrySec: 7 })
  })

  it('a daily limit is NOT retried on the same model; the next model (own quota) is tried; the message says when it resets', async () => {
    const used = []
    let e
    try { await callGemini({ prompt: 'x' }, { env: { GOOGLE_API_KEY: 'k' }, discover: false, log: quiet, fetchImpl: async (url) => { used.push(url.split('/models/')[1].split(':')[0]); return reply(429, daily) } }) } catch (x) { e = x }
    expect(used).toEqual(['gemini-3.8-flash', 'gemini-3.7-flash', 'gemini-2.5-flash', 'gemini-flash-latest']) // one request each, no repeats
    expect(e.kind).toBe('quota'); expect(e.userMessage).toContain('daily limit'); expect(e.userMessage).toContain('23 hours')
  })

  it('another model with quota left saves the day', async () => {
    const r = await callGemini({ prompt: 'x' }, { env: { GOOGLE_API_KEY: 'k' }, discover: false, log: quiet, fetchImpl: async (url) => url.includes('3.8-flash') ? reply(429, daily) : reply(200, { candidates: [{ content: { parts: [{ text: 'hi' }] } }] }) })
    expect(r.model).toBe('gemini-3.7-flash')
  })
})

describe('hedged fallback (fast generation)', () => {
  const delay = (ms, v) => new Promise(r => setTimeout(() => r(v), ms))
  it('a SLOW first provider does not hold up a fast second one: the fast answer wins', async () => {
    const t0 = Date.now()
    const r = await runWithFallback({ preferred: 'minimax', env: { MINIMAX_API_KEY: 'a', GOOGLE_API_KEY: 'b' }, log: quiet, hedgeMs: 50,
      attempt: async (p) => (p === 'minimax' ? delay(3000, 'slow') : delay(10, 'fast')) })
    expect(r.result).toBe('fast'); expect(r.provider).toBe('google'); expect(Date.now() - t0).toBeLessThan(1000)
  })
  it('a FAILING first provider starts the next one immediately (no waiting for the hedge timer)', async () => {
    const t0 = Date.now()
    const r = await runWithFallback({ preferred: 'minimax', env: { MINIMAX_API_KEY: 'a', GOOGLE_API_KEY: 'b' }, log: quiet, hedgeMs: 5000,
      attempt: async (p) => { if (p === 'minimax') throw err('boom', 'error'); return 'ok' } })
    expect(r.provider).toBe('google'); expect(Date.now() - t0).toBeLessThan(1000)
    expect(r.tried.map(t => t.provider)).toEqual(['minimax'])
  })
  it('if the slow provider finishes first it still wins; hedgeMs 0 stays strictly sequential', async () => {
    const r = await runWithFallback({ preferred: 'minimax', env: { MINIMAX_API_KEY: 'a', GOOGLE_API_KEY: 'b' }, log: quiet, hedgeMs: 20,
      attempt: async (p) => (p === 'minimax' ? delay(60, 'first') : delay(500, 'second')) })
    expect(r.result).toBe('first')
    const calls = []
    await runWithFallback({ preferred: 'minimax', env: { MINIMAX_API_KEY: 'a', GOOGLE_API_KEY: 'b' }, log: quiet, hedgeMs: 0,
      attempt: async (p) => { calls.push(p); await delay(30); return 'x' } })
    expect(calls).toEqual(['minimax'])
  })
})
