// One place that decides WHICH AI answers and what happens when one fails.
//   * Order: the one the teacher asked for first, then Sarvam, MiniMax, Gemini, OpenAI, Anthropic (only those whose key
//     is in backend/.env).
//   * If a provider has no key, is out of quota (Gemini free tier = 20 requests/day), busy, down, slow or
//     returns nothing usable, the NEXT configured provider is tried automatically. Question generation only
//     stops when every configured provider has failed, with one message that says why for each.
import { buildPrompt, parseAndValidate, geminiConfigured } from './geminiQuiz.js'
import { minimaxConfigured } from './minimaxQuiz.js'
import { sarvamConfigured } from './sarvam.js'

export const PROVIDER_ORDER = ['sarvam', 'minimax', 'google', 'openai', 'anthropic']
export const PROVIDER_NAMES = { sarvam: 'Sarvam', minimax: 'MiniMax', google: 'Gemini', openai: 'OpenAI', anthropic: 'Anthropic' }
const KEY_HELP = 'Add SARVAM_API_KEY, MINIMAX_API_KEY, GOOGLE_API_KEY (Gemini), OPENAI_API_KEY or ANTHROPIC_API_KEY to backend/.env and restart the backend.'

export function isConfigured(id, env = process.env) {
  if (id === 'sarvam') return sarvamConfigured(env)
  if (id === 'minimax') return minimaxConfigured(env)
  if (id === 'google') return geminiConfigured(env)
  if (id === 'openai') return !!(env.OPENAI_API_KEY || '').trim()
  if (id === 'anthropic') return !!(env.ANTHROPIC_API_KEY || '').trim()
  return false
}

// Providers to try, in order. An unknown or unconfigured "preferred" is simply skipped.
export function providerChain(preferred, env = process.env) {
  const all = [preferred, ...PROVIDER_ORDER].filter((p, i, a) => PROVIDER_NAMES[p] && a.indexOf(p) === i)
  return all.filter(p => isConfigured(p, env))
}

// Never send 401/403 to the browser: the app would think the TEACHER's login expired.
export function httpStatusFor(e) {
  const s = Number(e?.status)
  return s >= 400 && s < 600 && s !== 401 && s !== 403 ? s : 502
}

const reasonOf = (e) => String(e?.userMessage || e?.message || 'failed').replace(/\s+/g, ' ').trim()

// attempt(provider) must resolve to a result or throw. Returns { result, provider, tried } where tried lists
// the providers that failed or were skipped before the one that worked.
//
// FAST: providers are HEDGED, not strictly one-after-another. The first provider starts at once; if it fails the
// next one starts immediately, and if it is merely SLOW (no answer after hedgeMs, default 20 s: a second call costs tokens, so it only starts when the first is very slow; env AI_HEDGE_MS)
// the next one is started in parallel. The first valid answer wins, so one slow or hung provider (e.g. a
// reasoning model that "thinks" for 60 s) can no longer hold up the questions. hedgeMs = 0 -> strictly sequential.
export async function runWithFallback({ preferred, attempt, env = process.env, log = console, hedgeMs }) {
  const hedge = Number.isFinite(Number(hedgeMs)) ? Number(hedgeMs) : (Number(env.AI_HEDGE_MS) >= 0 && env.AI_HEDGE_MS !== undefined && env.AI_HEDGE_MS !== '' ? Number(env.AI_HEDGE_MS) : 20000)
  const chain = providerChain(preferred, env)
  const tried = []
  if (preferred && PROVIDER_NAMES[preferred] && !isConfigured(preferred, env)) {
    tried.push({ provider: preferred, name: PROVIDER_NAMES[preferred], reason: 'no API key in backend/.env, skipped' })
  }
  if (!chain.length) { const e = new Error(`No AI key found. ${KEY_HELP}`); e.userMessage = e.message; e.status = 503; e.kind = 'key'; throw e }

  const buildError = () => {
    const failed = tried.filter(t => t.kind !== undefined || chain.includes(t.provider))
    const allQuota = failed.length > 0 && failed.every(t => t.kind === 'quota')
    const err = new Error(`${allQuota ? 'Every AI provider is out of quota right now. ' : 'The AI could not write the questions. '}${tried.map(t => `${t.name}: ${t.reason}`).join(' ')}${chain.length === 1 ? ` Tip: add a second provider key as a backup. ${KEY_HELP}` : ''}`)
    err.userMessage = err.message; err.status = allQuota ? 429 : 503; err.kind = allQuota ? 'quota' : 'error'; err.tried = tried
    return err
  }

  return new Promise((resolve, reject) => {
    let next = 0, running = 0, done = false, hedgeTimer = null
    const startNext = () => {
      if (done || next >= chain.length) return false
      const provider = chain[next++]
      running++
      clearTimeout(hedgeTimer)
      if (hedge > 0 && next < chain.length) hedgeTimer = setTimeout(startNext, hedge)
      Promise.resolve().then(() => attempt(provider)).then((result) => {
        if (done) return
        done = true; clearTimeout(hedgeTimer)
        if (tried.length) log.warn?.(`[ai] used ${PROVIDER_NAMES[provider]} after: ${tried.map(t => `${t.name}: ${t.reason}`).join(' | ')}`)
        resolve({ result, provider, tried })
      }, (e) => {
        running--
        tried.push({ provider, name: PROVIDER_NAMES[provider], reason: reasonOf(e), kind: e?.kind })
        log.warn?.(`[ai] ${PROVIDER_NAMES[provider]} failed: ${reasonOf(e)}${next < chain.length ? ' -> trying the next provider' : ''}`)
        if (done) return
        // A provider failed: start the next one RIGHT AWAY (do not wait for the hedge timer).
        if (!startNext() && running === 0) { done = true; clearTimeout(hedgeTimer); reject(buildError()) }
      })
    }
    startNext()
  })
}

const JSON_RULES = `

Return ONLY valid JSON, no explanation and no markdown, in exactly this shape:
{"questions":[{"type":"MCQ","question":"...","explanation":"...","options":[{"text":"...","isCorrect":true},{"text":"...","isCorrect":false}]}]}`

// One Go quiz from a topic/notes with automatic fallback. deps are injectable for tests.
// Returns { questions, provider, model, tried }.
export async function generateQuizAny({ sourceText, numQuestions = 5, difficulty = 'medium', preferred }, { env = process.env, deps = {}, log = console } = {}) {
  const run = {
    minimax: deps.minimax || (async (a) => (await import('./minimaxQuiz.js')).generateQuizMiniMax(a)),
    google: deps.google || (async (a) => (await import('./geminiQuiz.js')).generateQuiz(a)),
    text: deps.text || (async (provider, prompt) => (await import('./questionService.js')).callProviderText(provider, prompt))
  }
  const args = { sourceText, numQuestions, difficulty }
  const { result, provider, tried } = await runWithFallback({
    preferred, env, log,
    attempt: async (p) => {
      if (p === 'minimax') return run.minimax(args)
      if (p === 'google') return run.google(args)
      const text = await run.text(p, buildPrompt({ sourceText: String(sourceText).replace(/\s+/g, ' ').slice(-(Number(env.MAX_TRANSCRIPT_CHARS) || 6000)), numQuestions, difficulty }) + JSON_RULES)
      const questions = parseAndValidate(text)
      if (!questions.length) { const e = new Error(`${PROVIDER_NAMES[p]} returned no usable questions.`); e.userMessage = e.message; e.kind = 'empty'; throw e }
      return { questions: questions.slice(0, numQuestions), model: null }
    }
  })
  return { questions: result.questions, model: result.model || null, provider, tried }
}
