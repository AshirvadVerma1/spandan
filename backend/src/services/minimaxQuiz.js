// MiniMax text generation for the question generator (provider "minimax").
// What was wrong before: MiniMax often reports errors INSIDE a normal HTTP 200 reply (base_resp.status_code
// not 0, choices missing), reasoning models put "<think>...</think>" in front of the JSON, and 8000 tokens
// could run out while "thinking". This client handles all three and gives readable messages.
//  * MINIMAX_API_KEY in backend/.env is all that is needed.
//  * MINIMAX_BASE_URL only if your key is from the China platform (https://api.minimaxi.com).
//  * Models are tried in turn (MINIMAX_MODEL first, optional), so a renamed/retired model does not break it.
import { buildPrompt, parseAndValidate } from './geminiQuiz.js'

export const minimaxKey = (env = process.env) => (env.MINIMAX_API_KEY || '').trim()
export const minimaxConfigured = (env = process.env) => !!minimaxKey(env)
const baseUrl = (env) => (env.MINIMAX_BASE_URL || 'https://api.minimax.io').trim().replace(/\/+$/, '')
const MODELS = ['MiniMax-M2.7', 'MiniMax-M2.5', 'MiniMax-M2.1', 'MiniMax-M2']
export const minimaxModels = (env = process.env) => [env.MINIMAX_MODEL?.trim(), ...MODELS].filter((m, i, a) => m && a.indexOf(m) === i)

function fail(message, status = 502, kind = 'error') { const e = new Error(message); e.status = status; e.userMessage = message; e.kind = kind; return e }

// Reasoning models write their thinking first; it is never part of the answer.
export function stripThinking(text) {
  return String(text || '').replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^[\s\S]*<\/think>/i, '').trim()
}

// base_resp.status_code (documented by MiniMax) or HTTP status -> { retry, nextModel, error }
function classify(status, baseResp, env) {
  const code = baseResp?.status_code
  const msg = String(baseResp?.status_msg || '')
  if (code === 1004 || code === 2049 || /api key|login fail|unauthorized/i.test(msg) || status === 401)
    return { error: fail(`MiniMax rejected the API key. Check MINIMAX_API_KEY in backend/.env (no quotes/spaces). If your key is from the China platform, also set MINIMAX_BASE_URL=https://api.minimaxi.com and restart the backend.`, 401, 'key') }
  if (code === 1008 || /balance|insufficient/i.test(msg)) return { error: fail('MiniMax account balance is empty. Top up the account or use another provider.', 402, 'quota') }
  if (code === 1002 || code === 1039 || status === 429) return { retry: true, error: fail('MiniMax is rate limiting right now. Wait a few seconds and try again.', 429, 'busy') }
  if (code === 2013 || code === 2061 || /model|not support/i.test(msg) || status === 404) return { nextModel: true, error: fail(`MiniMax model is not available for this account (${msg || status}).`, 502, 'model') }
  if (status >= 500 || code === 1000 || code === 1001 || code === 1024) return { retry: true, error: fail('MiniMax is busy right now. Please try again in a few seconds.', 503, 'busy') }
  return { error: fail(`MiniMax returned an error${code ? ` (${code})` : ` (HTTP ${status})`}. ${msg}`.trim()) }
}

// Returns { text, model }. fetchImpl/env are injectable for tests.
export async function callMiniMax({ prompt, maxTokens = 16000, temperature = 0.7 }, { env = process.env, fetchImpl = globalThis.fetch, timeoutMs = Number(process.env.MINIMAX_TIMEOUT_MS) || 45000, log = console } = {}) {
  const key = minimaxKey(env)
  if (!key) throw fail('MiniMax key missing. Add MINIMAX_API_KEY=your_key to backend/.env and restart the backend.', 503, 'key')
  let lastErr = null
  for (const model of minimaxModels(env)) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), timeoutMs)
      try {
        const res = await fetchImpl(`${baseUrl(env)}/v1/text/chatcompletion_v2`, {
          method: 'POST', signal: ctl.signal,
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
          body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], temperature, max_tokens: maxTokens })
        })
        const raw = await res.text()
        let data = null; try { data = JSON.parse(raw) } catch { /* not JSON */ }
        const code = data?.base_resp?.status_code
        if (!res.ok || (code !== undefined && code !== 0)) {
          const c = classify(res.status, data?.base_resp || { status_msg: String(data?.error?.message || data?.message || '') }, env)
          lastErr = c.error
          log.warn?.(`[minimax] ${model}: ${c.error.userMessage}`)
          if (c.retry && attempt === 0) { await new Promise(r => setTimeout(r, 1500)); continue }
          if (c.nextModel || c.retry) break
          throw c.error
        }
        const choice = data?.choices?.[0]
        const content = stripThinking(choice?.message?.content)
        const text = content || stripThinking(choice?.message?.reasoning_content)
        if (text) return { text, model }
        lastErr = fail(choice?.finish_reason === 'length' ? 'MiniMax ran out of room while thinking. Try fewer questions or a shorter text.' : 'MiniMax returned an empty answer. Please try again.', 502, 'empty')
        break
      } catch (e) {
        if (e.userMessage) throw e
        lastErr = e.name === 'AbortError' ? fail('MiniMax took too long to answer. Please try again.', 504, 'network') : fail('Could not reach MiniMax. Check the server\'s internet connection.', 502, 'network')
        log.error?.('[minimax]', model, e?.message)
        break
      } finally { clearTimeout(timer) }
    }
  }
  throw lastErr || fail('MiniMax did not respond.')
}

const JSON_RULES = `

Return ONLY valid JSON, no explanation and no markdown, in exactly this shape:
{"questions":[{"type":"MCQ","question":"...","explanation":"...","options":[{"text":"...","isCorrect":true},{"text":"...","isCorrect":false}]}]}`

// Quiz for One Go with MiniMax. Returns { questions, model }.
export async function generateQuizMiniMax({ sourceText, numQuestions = 5, difficulty = 'medium' }, opts = {}) {
  const prompt = buildPrompt({ sourceText: String(sourceText).slice(0, 20000), numQuestions, difficulty }) + JSON_RULES
  const { text, model } = await callMiniMax({ prompt }, opts)
  const questions = parseAndValidate(text)
  if (!questions.length) throw fail('MiniMax returned no usable questions. Try a clearer topic or paste more text.', 502, 'empty')
  return { questions: questions.slice(0, numQuestions), model }
}

let checked = { at: 0, value: null }
// Tiny live check for the wizard: is the key accepted? (cached for a minute)
export async function checkMiniMax({ env = process.env, fetchImpl = globalThis.fetch, now = Date.now() } = {}) {
  if (!minimaxConfigured(env)) return { configured: false, ok: false, message: 'MiniMax key missing. Add MINIMAX_API_KEY=your_key to backend/.env and restart the backend.' }
  if (checked.value && now - checked.at < 60000) return checked.value
  let value
  try {
    const { model } = await callMiniMax({ prompt: 'Reply with the single word OK.', maxTokens: 64 }, { env, fetchImpl, timeoutMs: 20000, log: { warn() {}, error() {} } })
    value = { configured: true, ok: true, model, message: `MiniMax ready (${model})` }
  } catch (e) {
    const keyProblem = e.status === 401 || e.status === 402
    value = { configured: true, ok: !keyProblem, message: e.userMessage || 'MiniMax could not be checked right now.' }
  }
  checked = { at: now, value }
  return value
}
export const resetMiniMaxCheck = () => { checked = { at: 0, value: null } }
