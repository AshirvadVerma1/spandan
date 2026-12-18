import { checkGemini, generateQuiz, callGemini, parseAndValidate, buildPrompt, modelList, geminiConfigured, discoverModels, candidateModels, resetModelCache } from '../services/geminiQuiz.js'

const good = { questions: [
  { type: 'MCQ', question: 'What do plants release in photosynthesis?', explanation: 'Oxygen is a by-product.', options: [{ text: 'Oxygen', isCorrect: true }, { text: 'Helium', isCorrect: false }, { text: 'Neon', isCorrect: false }, { text: 'Argon', isCorrect: false }] },
  { type: 'TF', question: 'Chlorophyll absorbs green light best.', explanation: 'It reflects green.', options: [{ text: 'True', isCorrect: false }, { text: 'False', isCorrect: true }] },
  { type: 'MSQ', question: 'Which are needed for photosynthesis?', explanation: '', options: [{ text: 'Light', isCorrect: true }, { text: 'Water', isCorrect: true }, { text: 'Sand', isCorrect: false }, { text: 'Salt', isCorrect: false }] }
] }
const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) })
const ok = (obj) => reply(200, { candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] }, finishReason: 'STOP' }] })
const env = { GOOGLE_API_KEY: 'k' }
const q = { sourceText: 'Photosynthesis', numQuestions: 3, difficulty: 'medium' }
const quiet = { error: () => {} }

describe('Gemini quiz', () => {
  beforeEach(() => resetModelCache())

  it('works with just the key from .env (read at call time)', () => {
    expect(geminiConfigured({})).toBe(false)
    expect(geminiConfigured({ GEMINI_API_KEY: ' x ' })).toBe(true)
  })

  it('missing key gives a clear message', async () => {
    let e; try { await generateQuiz(q, { env: {}, discover: false, fetchImpl: async () => { throw new Error('no') } }) } catch (x) { e = x }
    expect(e.userMessage).toContain('GOOGLE_API_KEY')
    expect(e.status).toBe(503)
  })

  it('returns validated questions and the model used; key goes in a header, not the URL', async () => {
    let seen
    const r = await generateQuiz(q, { env, log: quiet, discover: false, fetchImpl: async (url, o) => { seen = { url, o }; return ok(good) } })
    expect(r.questions).toHaveLength(3)
    expect(r.model).toBe('gemini-3.8-flash')
    expect(seen.url).not.toContain('key=')
    expect(seen.o.headers['x-goog-api-key']).toBe('k')
    expect(JSON.parse(seen.o.body).generationConfig.responseMimeType).toBe('application/json')
  })

  it('falls back to the next model when one is retired (404)', async () => {
    const tried = []
    const r = await generateQuiz(q, { env, log: quiet, discover: false, fetchImpl: async (url) => { tried.push(url.split('/models/')[1].split(':')[0]); return tried.length < 2 ? reply(404, { error: { message: 'models/x is not found' } }) : ok(good) } })
    expect(tried).toEqual(['gemini-3.8-flash', 'gemini-3.7-flash'])
    expect(r.model).toBe('gemini-3.7-flash')
  })

  it('a rejected key stops at once with a helpful message', async () => {
    let n = 0, e
    try { await generateQuiz(q, { env, log: quiet, discover: false, fetchImpl: async () => { n++; return reply(400, { error: { message: 'API key not valid. Please pass a valid API key.' } }) } }) } catch (x) { e = x }
    expect(n).toBe(1); expect(e.userMessage).toContain('rejected the API key')
  })

  it('429 is retried once, then reported', async () => {
    let n = 0, e
    try { await generateQuiz(q, { env: { ...env, GEMINI_MODEL: 'only-model' }, log: quiet, discover: false, fetchImpl: async () => { n++; return reply(429, { error: { message: 'quota' } }) } }) } catch (x) { e = x }
    expect(n).toBeGreaterThan(1); expect(e.status).toBe(429)
  })

  it('network failure and empty output become readable errors', async () => {
    let e
    try { await generateQuiz(q, { env: { ...env, GEMINI_MODEL: 'm' }, log: quiet, discover: false, fetchImpl: async () => { throw new TypeError('fetch failed') } }) } catch (x) { e = x }
    expect(e.userMessage).toContain('Could not reach Gemini')
    try { await generateQuiz(q, { env: { ...env, GEMINI_MODEL: 'm' }, log: quiet, discover: false, fetchImpl: async () => ok({ questions: [] }) }) } catch (x) { e = x }
    expect(e.userMessage).toContain('no usable questions')
  })

  it('validation drops bad questions', () => {
    const bad = JSON.stringify({ questions: [
      { type: 'MCQ', question: 'Two correct answers?', options: [{ text: 'a', isCorrect: true }, { text: 'b', isCorrect: true }, { text: 'c', isCorrect: false }] },
      { type: 'MCQ', question: 'No correct answer?', options: [{ text: 'a', isCorrect: false }, { text: 'b', isCorrect: false }, { text: 'c', isCorrect: false }] },
      { type: 'TF', question: 'Only one option here', options: [{ text: 'True', isCorrect: true }] },
      { type: 'XYZ', question: 'Unknown type', options: [] },
      { type: 'MCQ', question: 'ok?', options: [] },
      good.questions[0]
    ] })
    expect(parseAndValidate(bad)).toHaveLength(1)
    expect(parseAndValidate('```json\n' + JSON.stringify(good) + '\n```')).toHaveLength(3)
    expect(parseAndValidate('Sure! ' + JSON.stringify(good) + ' hope it helps')).toHaveLength(3)
    expect(parseAndValidate('not json')).toEqual([])
  })

  it('prompt works for a short topic and asks for the right mix', () => {
    const p = buildPrompt({ sourceText: 'Photosynthesis', numQuestions: 6, difficulty: 'hard' })
    expect(p).toContain('exactly 6'); expect(p).toContain('use your own accurate knowledge'); expect(p).toContain('4 MCQ, 1 MSQ, 1 TF')
  })

  it('GEMINI_MODEL goes first', () => { expect(modelList({ GEMINI_MODEL: 'custom' })[0]).toBe('custom') })
})

const listing = { models: [
  { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
  { name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent'] },
  { name: 'models/gemini-3.7-flash', supportedGenerationMethods: ['generateContent'] },
  { name: 'models/gemini-3.8-flash-lite', supportedGenerationMethods: ['generateContent'] },
  { name: 'models/gemini-3.1-flash-image', supportedGenerationMethods: ['generateContent'] },
  { name: 'models/gemini-3.8-live', supportedGenerationMethods: ['bidiGenerateContent'] },
  { name: 'models/gemini-embedding-2', supportedGenerationMethods: ['embedContent'] },
  { name: 'models/gemini-2.5-pro', supportedGenerationMethods: ['generateContent'] }
] }

describe('model discovery (Google retires models, so the app asks which ones exist)', () => {
  beforeEach(() => resetModelCache())

  it('lists only plain Flash text models, newest first', async () => {
    const l = await discoverModels({ key: 'k', fetchImpl: async () => reply(200, listing) })
    expect(l).toEqual(['gemini-3.8-flash', 'gemini-3.7-flash', 'gemini-2.5-flash'])
  })

  it('a failed list call is harmless (static fallbacks are used)', async () => {
    expect(await discoverModels({ key: 'k', fetchImpl: async () => reply(403, {}) })).toEqual([])
    expect(await discoverModels({ key: 'k', fetchImpl: async () => { throw new Error('down') } })).toEqual([])
    const c = await candidateModels({ env: {}, key: 'k', fetchImpl: async () => reply(500, {}) })
    expect(c[0]).toBe('gemini-3.8-flash'); expect(c).toContain('gemini-2.5-flash')
  })

  it('the exact situation from the screenshot: the old model is gone, the app uses a live one with no code change', async () => {
    const used = []
    const fetchImpl = async (url) => {
      if (url.includes('?pageSize')) return reply(200, { models: [{ name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent'] }] })
      const m = url.split('/models/')[1].split(':')[0]; used.push(m)
      return m === 'gemini-2.0-flash' ? reply(404, { error: { message: 'This model models/gemini-2.0-flash is no longer available.' } }) : ok(good)
    }
    const r = await generateQuiz(q, { env: { GOOGLE_API_KEY: 'k' }, fetchImpl, log: quiet })
    expect(r.model).toBe('gemini-3.8-flash'); expect(used).toEqual(['gemini-3.8-flash'])
  })

  it('a configured GEMINI_MODEL that has been retired is skipped automatically', async () => {
    const used = []
    const fetchImpl = async (url) => {
      if (url.includes('?pageSize')) return reply(200, listing)
      const m = url.split('/models/')[1].split(':')[0]; used.push(m)
      return m === 'gemini-2.0-flash' ? reply(404, { error: { message: 'no longer available' } }) : ok(good)
    }
    const r = await generateQuiz(q, { env: { GOOGLE_API_KEY: 'k', GEMINI_MODEL: 'gemini-2.0-flash' }, fetchImpl, log: quiet })
    expect(used).toEqual(['gemini-2.0-flash', 'gemini-3.8-flash']); expect(r.model).toBe('gemini-3.8-flash')
  })

  it('remembers the model that worked and tries it first next time', async () => {
    const used = []
    const fetchImpl = async (url) => { if (url.includes('?pageSize')) return reply(200, listing); used.push(url.split('/models/')[1].split(':')[0]); return ok(good) }
    await generateQuiz(q, { env: { GOOGLE_API_KEY: 'k' }, fetchImpl, log: quiet })
    await generateQuiz(q, { env: { GOOGLE_API_KEY: 'k' }, fetchImpl, log: quiet })
    expect(used).toEqual(['gemini-3.8-flash', 'gemini-3.8-flash'])
  })

  it('callGemini (used by the old Generate flow too) returns plain text and readable errors', async () => {
    const r = await callGemini({ prompt: 'hi' }, { env: { GOOGLE_API_KEY: 'k' }, discover: false, log: quiet, fetchImpl: async () => reply(200, { candidates: [{ content: { parts: [{ text: 'hello' }] } }] }) })
    expect(r.text).toBe('hello')
    let e; try { await callGemini({ prompt: 'hi' }, { env: {}, discover: false }) } catch (x) { e = x }
    expect(e.userMessage).toContain('GOOGLE_API_KEY')
  })
})

describe('self-check (wizard chip and boot log)', () => {
  beforeEach(() => resetModelCache())
  it('no key', async () => { const r = await checkGemini({ env: {} }); expect(r.configured).toBe(false); expect(r.message).toContain('GOOGLE_API_KEY') })
  it('good key reports the model that will be used', async () => {
    const r = await checkGemini({ env: { GOOGLE_API_KEY: 'k' }, fetchImpl: async () => reply(200, listing) })
    expect(r).toEqual({ configured: true, ok: true, model: 'gemini-3.8-flash', message: 'Gemini ready (gemini-3.8-flash)' })
  })
  it('rejected key says so', async () => {
    const r = await checkGemini({ env: { GOOGLE_API_KEY: 'bad' }, fetchImpl: async () => reply(400, { error: { message: 'API key not valid' } }) })
    expect(r.ok).toBe(false); expect(r.message).toContain('rejected the API key')
  })
  it('network trouble does not claim the key is wrong', async () => {
    const r = await checkGemini({ env: { GOOGLE_API_KEY: 'k' }, fetchImpl: async () => { throw new Error('down') } })
    expect(r.ok).toBe(true); expect(r.message).toContain('could not be reached')
  })
})
