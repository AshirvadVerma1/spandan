import { callSarvamChat, transcribeWithSarvam, stripThinking, sarvamConfigured } from '../services/sarvam.js'
import { providerChain, runWithFallback, PROVIDER_NAMES } from '../services/aiProviders.js'

const env = { SARVAM_API_KEY: 'k' }
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body })
const chatOk = (content) => json(200, { choices: [{ message: { content } }] })
const quiet = { warn() {}, error() {} }

describe('Sarvam chat (question generation)', () => {
  it('sends the key header, model and turns thinking off; returns the text', async () => {
    let seen
    const fetchImpl = async (url, init) => { seen = { url, init, body: JSON.parse(init.body) }; return chatOk('{"questions":[]}') }
    const r = await callSarvamChat({ prompt: 'hi' }, { env, fetchImpl })
    expect(r.text).toBe('{"questions":[]}')
    expect(seen.url).toBe('https://api.sarvam.ai/v1/chat/completions')
    expect(seen.init.headers['api-subscription-key']).toBe('k')
    expect(seen.body.model).toBe('sarvam-105b')
    expect(seen.body.reasoning_effort).toBeNull()
  })
  it('removes <think> text from the answer', () => { expect(stripThinking('<think>hmm</think>{"a":1}')).toBe('{"a":1}') })
  it('asks again without reasoning_effort when the model rejects it (HTTP 400)', async () => {
    const bodies = []
    const fetchImpl = async (u, init) => { bodies.push(JSON.parse(init.body)); return bodies.length === 1 ? json(400, { error: { message: 'bad field' } }) : chatOk('ok') }
    expect((await callSarvamChat({ prompt: 'x' }, { env, fetchImpl })).text).toBe('ok')
    expect('reasoning_effort' in bodies[1]).toBe(false)
  })
  it('402 = credits finished and 429 = rate limit are reported as quota so another provider takes over', async () => {
    for (const status of [402, 429]) {
      await expect(callSarvamChat({ prompt: 'x' }, { env, fetchImpl: async () => json(status, {}) })).rejects.toMatchObject({ kind: 'quota' })
    }
  })
  it('a rejected key is reported as a key problem', async () => {
    await expect(callSarvamChat({ prompt: 'x' }, { env, fetchImpl: async () => json(403, { error: { message: 'no' } }) })).rejects.toMatchObject({ kind: 'key' })
  })
  it('no key: fails clearly without calling the network', async () => {
    await expect(callSarvamChat({ prompt: 'x' }, { env: {}, fetchImpl: async () => { throw new Error('should not be called') } })).rejects.toMatchObject({ kind: 'key' })
  })
})

describe('Sarvam speech to text (live transcription)', () => {
  it('posts the WAV as multipart with saaras:v4 + translit (Hinglish in English letters)', async () => {
    let init
    const fetchImpl = async (url, i) => { init = i; expect(url).toBe('https://api.sarvam.ai/speech-to-text'); return json(200, { transcript: ' aaj hum newspaper padhenge ', language_code: 'hi-IN' }) }
    const r = await transcribeWithSarvam(Buffer.from('RIFFxxxx').toString('base64'), { env, fetchImpl })
    expect(r).toMatchObject({ text: 'aaj hum newspaper padhenge', source: 'sarvam', language: 'hi-IN' })
    expect(init.headers['api-subscription-key']).toBe('k')
    expect(init.body.get('model')).toBe('saaras:v4')
    expect(init.body.get('mode')).toBe('translit')
    expect(init.body.get('language_code')).toBe('unknown')
    expect(init.body.get('file').type).toBe('audio/wav')
  })
  it('settings can be changed from .env', async () => {
    let form
    await transcribeWithSarvam('AAAA', { env: { ...env, SARVAM_STT_MODE: 'codemix', SARVAM_STT_LANGUAGE: 'hi-IN' }, fetchImpl: async (u, i) => { form = i.body; return json(200, { transcript: 'x' }) } })
    expect(form.get('mode')).toBe('codemix'); expect(form.get('language_code')).toBe('hi-IN')
  })
  it('402 (credits finished) is a quota error', async () => {
    await expect(transcribeWithSarvam('AAAA', { env, fetchImpl: async () => json(402, {}) })).rejects.toMatchObject({ kind: 'quota' })
  })
})

describe('Sarvam as a question provider', () => {
  it('is known, and only used when its key is set', () => {
    expect(PROVIDER_NAMES.sarvam).toBe('Sarvam')
    expect(sarvamConfigured({})).toBe(false)
    expect(providerChain('sarvam', { SARVAM_API_KEY: 'k', GOOGLE_API_KEY: 'g' })).toEqual(['sarvam', 'google'])
    expect(providerChain('sarvam', { GOOGLE_API_KEY: 'g' })).toEqual(['google'])
  })
  it('when Sarvam is out of credits the next provider answers', async () => {
    const quota = Object.assign(new Error('credits'), { kind: 'quota', status: 429 })
    const r = await runWithFallback({ preferred: 'sarvam', env: { SARVAM_API_KEY: 'k', GOOGLE_API_KEY: 'g' }, log: quiet, attempt: async (p) => { if (p === 'sarvam') throw quota; return 'from-gemini' } })
    expect(r).toMatchObject({ result: 'from-gemini', provider: 'google' })
  })
})
