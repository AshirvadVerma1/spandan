// Gemini quiz generation for One Go. Put GOOGLE_API_KEY (or GEMINI_API_KEY) in backend/.env and it works.
//  * The key is read at CALL time, so it does not matter when dotenv loaded.
//  * Works from a short topic OR pasted notes (the older transcript prompt only used "session content").
//  * Tries several model names, because Google retires models over time (GEMINI_MODEL overrides the list).
//  * Asks for JSON through a response schema and validates every question; invalid ones are dropped.
//  * Every failure becomes a short, human message the teacher can act on.

const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models'
// Last-resort names, used only if the live model list cannot be read. Google retires models regularly,
// so the primary source is the live list for THIS key (see candidateModels).
const FALLBACK_MODELS = ['gemini-3.8-flash', 'gemini-3.7-flash', 'gemini-2.5-flash', 'gemini-flash-latest']

export const geminiKey = (env = process.env) => (env.GOOGLE_API_KEY || env.GEMINI_API_KEY || '').trim()
export const geminiConfigured = (env = process.env) => !!geminiKey(env)

let discovered = { at: 0, list: [] }   // live model list, cached for 6 hours
let working = null                      // the model that last worked: tried first next time (fast path)
export function resetModelCache() { discovered = { at: 0, list: [] }; working = null }

// "gemini-3.8-flash" -> 3.8. Only plain text Flash models (no lite, image, live, tts, audio, embedding...).
const flashVersion = (name) => { const m = /^gemini-(\d+(?:\.\d+)?)-flash$/.exec(name); return m ? parseFloat(m[1]) : null }

// Ask Google which models THIS key can use for generateContent, newest Flash first.
export async function discoverModels({ key, fetchImpl = globalThis.fetch, now = Date.now(), timeoutMs = 8000 }) {
  if (discovered.list.length && now - discovered.at < 6 * 3600 * 1000) return discovered.list
  const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), timeoutMs)
  try {
    const res = await fetchImpl(`${ENDPOINT}?pageSize=200`, { headers: { 'x-goog-api-key': key }, signal: ctl.signal })
    if (!res.ok) return []
    const body = JSON.parse(await res.text())
    const list = (body.models || [])
      .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
      .map(m => String(m.name || '').replace(/^models\//, ''))
      .filter(n => flashVersion(n) !== null)
      .sort((x, y) => flashVersion(y) - flashVersion(x))
    discovered = { at: now, list }
    return list
  } catch { return [] } finally { clearTimeout(timer) }
}

// Order: GEMINI_MODEL (if set), the model that last worked, newest live Flash models, static fallbacks.
export async function candidateModels({ env = process.env, key, fetchImpl, discover = true } = {}) {
  const live = discover ? (await discoverModels({ key, fetchImpl })).slice(0, 3) : []
  return [env.GEMINI_MODEL?.trim(), working, ...live, ...FALLBACK_MODELS].filter((m, i, a) => m && a.indexOf(m) === i)
}
export const modelList = (env = process.env) => [env.GEMINI_MODEL?.trim(), ...FALLBACK_MODELS].filter((m, i, a) => m && a.indexOf(m) === i)

// kind lets callers decide what to do: key | quota | busy | network | model | empty | error
function fail(message, status = 502, kind = 'error') { const e = new Error(message); e.status = status; e.userMessage = message; e.kind = kind; return e }

export function buildPrompt({ sourceText, numQuestions, difficulty }) {
  const nTF = numQuestions >= 6 ? 1 : 0
  const nMSQ = numQuestions >= 4 ? 1 : 0
  const nMCQ = numQuestions - nTF - nMSQ
  return `You are an expert teacher writing a live classroom quiz.
Write exactly ${numQuestions} questions about the topic or notes below: ${nMCQ} MCQ, ${nMSQ} MSQ, ${nTF} TF.
Difficulty: ${difficulty}. Test understanding, not memorised facts. Each question must be one clear sentence.
If the input is only a short topic, use your own accurate knowledge of that subject.
Rules: MCQ = exactly 4 options and exactly ONE correct. MSQ = 4 options with 2 or 3 correct. TF = options "True" and "False", exactly one correct.
Wrong options must be plausible. Give a one-sentence explanation of the correct answer. Do not number the options.

TOPIC OR NOTES:
"""
${sourceText}
"""`
}

const SCHEMA = {
  type: 'OBJECT',
  properties: {
    questions: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          type: { type: 'STRING', enum: ['MCQ', 'MSQ', 'TF'] },
          question: { type: 'STRING' },
          explanation: { type: 'STRING' },
          options: { type: 'ARRAY', items: { type: 'OBJECT', properties: { text: { type: 'STRING' }, isCorrect: { type: 'BOOLEAN' } }, required: ['text', 'isCorrect'] } }
        },
        required: ['type', 'question', 'options']
      }
    }
  },
  required: ['questions']
}

// Pure: raw model text -> clean question objects (invalid ones dropped).
export function parseAndValidate(text) {
  let t = String(text || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()
  let data
  try { data = JSON.parse(t) } catch {
    const a = t.indexOf('{'), b = t.lastIndexOf('}')
    if (a < 0 || b <= a) return []
    try { data = JSON.parse(t.slice(a, b + 1)) } catch { return [] }
  }
  const list = Array.isArray(data) ? data : data?.questions
  if (!Array.isArray(list)) return []
  const out = []
  for (const q of list) {
    const type = ['MCQ', 'MSQ', 'TF'].includes(q?.type) ? q.type : null
    const question = String(q?.question || '').trim()
    const options = (Array.isArray(q?.options) ? q.options : []).map(o => ({ text: String(o?.text ?? '').trim(), isCorrect: o?.isCorrect === true })).filter(o => o.text)
    if (!type || question.length < 5) continue
    const correct = options.filter(o => o.isCorrect).length
    if (type === 'TF') {
      if (options.length !== 2 || correct !== 1) continue
    } else if (type === 'MCQ') {
      if (options.length < 3 || options.length > 5 || correct !== 1) continue
    } else if (options.length < 3 || options.length > 6 || correct < 2 || correct >= options.length) continue
    out.push({ type, question, explanation: String(q?.explanation || '').trim(), options })
  }
  return out
}

// Google says whether a 429 is the DAILY free-tier limit (waiting a minute will not help) and when it resets.
export function quotaInfo(body) {
  const msg = String(body?.error?.message || '')
  const details = Array.isArray(body?.error?.details) ? body.error.details : []
  const violations = details.flatMap(d => (Array.isArray(d?.violations) ? d.violations : []))
  const daily = violations.some(v => /PerDay/i.test(String(v?.quotaId || ''))) || /per day|requests per day/i.test(msg)
  const retry = details.map(d => d?.retryDelay).find(Boolean) || (/retry in ([\d.]+)s/i.exec(msg)?.[1])
  const retrySec = retry === undefined ? null : parseFloat(String(retry))
  return { daily, retrySec: Number.isFinite(retrySec) ? retrySec : null }
}
const inHours = (sec) => (sec >= 5400 ? `${Math.round(sec / 3600)} hours` : sec >= 90 ? `${Math.round(sec / 60)} minutes` : 'a moment')

function explain(status, body) {
  const msg = String(body?.error?.message || '')
  if (status === 400 && /api key/i.test(msg)) return fail('Gemini rejected the API key. Check GOOGLE_API_KEY in backend/.env (no quotes, no spaces) and restart the backend.', 400, 'key')
  if (status === 401 || status === 403) return fail('Gemini did not accept this key (permission denied). Make sure the Generative Language API is enabled for it, then restart the backend.', 403, 'key')
  if (status === 429) {
    const q = quotaInfo(body)
    return fail(q.daily
      ? `Gemini free-tier daily limit reached${q.retrySec ? ` (resets in about ${inHours(q.retrySec)})` : ''}. Use another key, enable billing, or use another AI provider.`
      : 'Gemini is rate limiting right now. Wait a minute and try again.', 429, 'quota')
  }
  if (status >= 500) return fail('Gemini is busy right now. Please try again in a few seconds.', 503, 'busy')
  return fail(`Gemini returned an error (${status}). ${msg}`.trim())
}

const isModelProblem = (status, msg) => status === 404 || (status === 400 && /model|not found|not supported|no longer available/i.test(msg) && !/api key/i.test(msg))

// One place that talks to Gemini: tries the candidate models in turn, retries busy/quota once, and turns
// every failure into a readable message. Returns { text, model }. fetchImpl/env/discover are injectable.
export async function callGemini({ prompt, generationConfig = {} }, { env = process.env, fetchImpl = globalThis.fetch, timeoutMs = 25000, discover = true, log = console } = {}) {
  const key = geminiKey(env)
  if (!key) throw fail('Gemini key missing. Add GOOGLE_API_KEY=your_key to backend/.env and restart the backend.', 503, 'key')
  let lastErr = null
  for (const model of await candidateModels({ env, key, fetchImpl, discover })) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const ctl = new AbortController()
      const timer = setTimeout(() => ctl.abort(), timeoutMs)
      try {
        const cfg = { temperature: 0.7, maxOutputTokens: 16384, ...generationConfig }
        if (/2\.5/.test(model)) cfg.thinkingConfig = { thinkingBudget: 0 } // no hidden "thinking" tokens eating the answer
        const res = await fetchImpl(`${ENDPOINT}/${encodeURIComponent(model)}:generateContent`, {
          method: 'POST', signal: ctl.signal,
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
          body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig: cfg })
        })
        const raw = await res.text()
        let body = null; try { body = JSON.parse(raw) } catch { /* not JSON */ }
        if (!res.ok) {
          const msg = String(body?.error?.message || '')
          if (isModelProblem(res.status, msg)) { log.warn?.(`[gemini] model ${model} unavailable, trying the next one`); lastErr = fail(`Gemini model "${model}" is not available.`, 502, 'model'); if (working === model) working = null; break }
          const e = explain(res.status, body)
          if (res.status === 429 || res.status >= 500) {
            lastErr = e
            const q = res.status === 429 ? quotaInfo(body) : { daily: false, retrySec: null }
            // DAILY free-tier limit: retrying is pointless (it used to burn six requests in a row), but every model
            // has its own quota, so move on to the next model at once. Short limits: wait the time Google asks (max 15 s).
            if (q.daily) break
            if (attempt === 0 && (q.retrySec ?? 2) <= 15) { await new Promise(r => setTimeout(r, Math.max(1200, (q.retrySec ?? 0) * 1000))); continue }
            break
          }
          throw e // key problems etc.: another model will not help
        }
        const text = (body?.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('')
        if (text.trim()) { working = model; return { text, model } }
        const why = body?.candidates?.[0]?.finishReason || body?.promptFeedback?.blockReason
        lastErr = fail(why && why !== 'STOP' ? `Gemini returned no usable answer (${why}). Try different wording.` : 'Gemini returned an empty answer. Please try again.', 502, 'empty')
        break
      } catch (e) {
        if (e.userMessage) throw e
        lastErr = e.name === 'AbortError' ? fail('Gemini took too long to answer. Please try again.', 504, 'network') : fail('Could not reach Gemini. Check the server\'s internet connection.', 502, 'network')
        log.error?.('[gemini]', model, e?.message)
        break
      } finally { clearTimeout(timer) }
    }
  }
  throw lastErr || fail('Gemini did not respond.')
}

// Quiz for One Go: JSON through a response schema, every question validated. Returns { questions, model }.
export async function generateQuiz({ sourceText, numQuestions = 5, difficulty = 'medium' }, opts = {}) {
  const prompt = buildPrompt({ sourceText: String(sourceText).slice(0, 20000), numQuestions, difficulty })
  const { text, model } = await callGemini({ prompt, generationConfig: { responseMimeType: 'application/json', responseSchema: SCHEMA } }, opts)
  const questions = parseAndValidate(text)
  if (!questions.length) throw fail('Gemini returned no usable questions. Try a clearer topic or paste more text.', 502, 'empty')
  return { questions: questions.slice(0, numQuestions), model }
}

// Quick self-check for the teacher wizard and the boot log: is a key present, does Google accept it, and
// which model will be used. Costs no generation (it only reads the model list).
export async function checkGemini({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const key = geminiKey(env)
  if (!key) return { configured: false, ok: false, message: 'Gemini key missing. Add GOOGLE_API_KEY=your_key to backend/.env and restart the backend.' }
  try {
    const res = await fetchImpl(`${ENDPOINT}?pageSize=200`, { headers: { 'x-goog-api-key': key } })
    if (res.status === 400 || res.status === 401 || res.status === 403) return { configured: true, ok: false, message: 'Gemini rejected the API key. Check GOOGLE_API_KEY in backend/.env (no quotes, no spaces) and restart the backend.' }
    if (!res.ok) return { configured: true, ok: true, model: env.GEMINI_MODEL?.trim() || FALLBACK_MODELS[0], message: 'Key found. Could not read the model list right now; the app will try known models.' }
    resetModelCache()
    const models = await discoverModels({ key, fetchImpl })
    const model = env.GEMINI_MODEL?.trim() || models[0] || FALLBACK_MODELS[0]
    return { configured: true, ok: true, model, message: `Gemini ready (${model})` }
  } catch { return { configured: true, ok: true, model: FALLBACK_MODELS[0], message: 'Key found, but Google could not be reached from the server right now.' } }
}
