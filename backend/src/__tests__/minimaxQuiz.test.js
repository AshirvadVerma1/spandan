import { callMiniMax, generateQuizMiniMax, stripThinking, minimaxModels, checkMiniMax, resetMiniMaxCheck } from '../services/minimaxQuiz.js'

const good = { questions: [
  { type: 'MCQ', question: 'What do plants release in photosynthesis?', explanation: 'Oxygen.', options: [{ text: 'Oxygen', isCorrect: true }, { text: 'Helium', isCorrect: false }, { text: 'Neon', isCorrect: false }, { text: 'Argon', isCorrect: false }] },
  { type: 'TF', question: 'Chlorophyll absorbs green light best.', explanation: 'It reflects green.', options: [{ text: 'True', isCorrect: false }, { text: 'False', isCorrect: true }] }
] }
const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) })
const chat = (content, extra = {}) => reply(200, { base_resp: { status_code: 0, status_msg: 'success' }, choices: [{ message: { content, ...extra }, finish_reason: 'stop' }] })
const env = { MINIMAX_API_KEY: 'k' }
const quiet = { warn() {}, error() {} }
const q = { sourceText: 'Photosynthesis', numQuestions: 2, difficulty: 'medium' }

describe('MiniMax question generator', () => {
  beforeEach(() => resetMiniMaxCheck())

  it('strips the reasoning model\'s <think> text before the JSON', async () => {
    expect(stripThinking('<think>let me {think}</think>\n{"a":1}')).toBe('{"a":1}')
    expect(stripThinking('thinking...</think>{"a":1}')).toBe('{"a":1}')
    const r = await generateQuizMiniMax(q, { env, log: quiet, fetchImpl: async () => chat('<think>Plan: {maybe} json</think>' + JSON.stringify(good)) })
    expect(r.questions).toHaveLength(2); expect(r.model).toBe('MiniMax-M2.7')
  })

  it('an error inside HTTP 200 (base_resp) is reported, not swallowed as "empty response"', async () => {
    let e
    try { await callMiniMax({ prompt: 'x' }, { env, log: quiet, fetchImpl: async () => reply(200, { base_resp: { status_code: 1004, status_msg: 'login fail: invalid api key' } }) }) } catch (x) { e = x }
    expect(e.userMessage).toContain('rejected the API key'); expect(e.userMessage).toContain('MINIMAX_BASE_URL'); expect(e.status).toBe(401)
  })

  it('empty balance and missing key are explained', async () => {
    let e
    try { await callMiniMax({ prompt: 'x' }, { env, log: quiet, fetchImpl: async () => reply(200, { base_resp: { status_code: 1008, status_msg: 'insufficient balance' } }) }) } catch (x) { e = x }
    expect(e.userMessage).toContain('balance')
    try { await callMiniMax({ prompt: 'x' }, { env: {} }) } catch (x) { e = x }
    expect(e.userMessage).toContain('MINIMAX_API_KEY')
  })

  it('a model the account cannot use falls through to the next model', async () => {
    const used = []
    const r = await callMiniMax({ prompt: 'x' }, { env, log: quiet, fetchImpl: async (url, o) => { const m = JSON.parse(o.body).model; used.push(m); return used.length < 2 ? reply(200, { base_resp: { status_code: 2061, status_msg: 'your plan does not support this model' } }) : chat('hello') } })
    expect(used).toEqual(['MiniMax-M2.7', 'MiniMax-M2.5']); expect(r.text).toBe('hello')
  })

  it('MINIMAX_MODEL goes first; MINIMAX_BASE_URL is honoured', async () => {
    expect(minimaxModels({ MINIMAX_MODEL: 'MiniMax-X' })[0]).toBe('MiniMax-X')
    let url
    await callMiniMax({ prompt: 'x' }, { env: { ...env, MINIMAX_BASE_URL: 'https://api.minimaxi.com/' }, log: quiet, fetchImpl: async (u) => { url = u; return chat('ok') } })
    expect(url).toBe('https://api.minimaxi.com/v1/text/chatcompletion_v2')
  })

  it('falls back to reasoning_content only when content is empty; an empty answer is a clear error', async () => {
    const r = await callMiniMax({ prompt: 'x' }, { env, log: quiet, fetchImpl: async () => chat('', { reasoning_content: 'only reasoning' }) })
    expect(r.text).toBe('only reasoning')
    let e
    try { await callMiniMax({ prompt: 'x' }, { env: { ...env, MINIMAX_MODEL: 'm' }, log: quiet, fetchImpl: async () => chat('') }) } catch (x) { e = x }
    expect(e.userMessage).toContain('empty answer')
  })

  it('busy/rate limit is retried once, a network failure is readable', async () => {
    let n = 0
    const r = await callMiniMax({ prompt: 'x' }, { env, log: quiet, fetchImpl: async () => (++n === 1 ? reply(200, { base_resp: { status_code: 1002, status_msg: 'rate limit' } }) : chat('fine')) })
    expect(r.text).toBe('fine'); expect(n).toBe(2)
    let e
    try { await callMiniMax({ prompt: 'x' }, { env: { ...env, MINIMAX_MODEL: 'solo' }, log: quiet, fetchImpl: async () => { throw new TypeError('fetch failed') } }) } catch (x) { e = x }
    expect(e.userMessage).toContain('Could not reach MiniMax')
  })

  it('the key goes in the Authorization header', async () => {
    let h
    await callMiniMax({ prompt: 'x' }, { env, log: quiet, fetchImpl: async (u, o) => { h = o.headers; return chat('ok') } })
    expect(h.Authorization).toBe('Bearer k')
  })

  it('self-check: ready, rejected key, missing key', async () => {
    expect((await checkMiniMax({ env: {} })).configured).toBe(false)
    expect((await checkMiniMax({ env, fetchImpl: async () => chat('OK') })).message).toContain('MiniMax ready')
    resetMiniMaxCheck()
    const bad = await checkMiniMax({ env, fetchImpl: async () => reply(200, { base_resp: { status_code: 1004, status_msg: 'invalid api key' } }) })
    expect(bad.ok).toBe(false); expect(bad.message).toContain('rejected the API key')
  })
})
