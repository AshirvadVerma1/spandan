// Sarvam AI (https://docs.sarvam.ai): Indian-language speech-to-text and the sarvam-105b chat model.
// One key (SARVAM_API_KEY in backend/.env, from dashboard.sarvam.ai) serves both:
//   * question generation : POST /v1/chat/completions (OpenAI-compatible)
//   * live transcription  : POST /speech-to-text (REST, audio up to 30 s)
// The signup credits (Rs 100) are the "free tier". When they run out Sarvam answers 402, a rate limit is 429.
const BASE = 'https://api.sarvam.ai'

export const sarvamKey = (env = process.env) => (env.SARVAM_API_KEY || '').trim()
export const sarvamConfigured = (env = process.env) => !!sarvamKey(env)

function fail(message, status = 502, kind = 'error') {
  const e = new Error(message); e.status = status; e.userMessage = message; e.kind = kind
  return e
}

// 401/403 = bad key, 402 = credits finished, 429 = too many requests per minute: all mean "use another provider now".
async function httpError(res, what) {
  let detail = ''
  try { const b = await res.json(); detail = b?.error?.message || b?.message || '' } catch { /* no JSON body */ }
  const s = res.status
  if (s === 401 || s === 403) return fail(`Sarvam key rejected (${s}). Check SARVAM_API_KEY. ${detail}`.trim(), 502, 'key')
  if (s === 402) return fail('Sarvam credits are finished. Add credits at dashboard.sarvam.ai.', 429, 'quota')
  if (s === 429) return fail('Sarvam rate limit reached, try again in a minute.', 429, 'quota')
  return fail(`Sarvam ${what} failed (HTTP ${s}). ${detail}`.trim(), s >= 500 ? 502 : s)
}

export const stripThinking = (t) => String(t || '').replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^[\s\S]*?<\/think>/i, '').trim()

// ---------- question generation ----------
export async function callSarvamChat({ prompt, maxTokens = 8192, temperature = 0.7 }, { env = process.env, fetchImpl = globalThis.fetch, timeoutMs = Number(env.SARVAM_TIMEOUT_MS) || 45000 } = {}) {
  const key = sarvamKey(env)
  if (!key) throw fail('SARVAM_API_KEY is not set', 503, 'key')
  const model = (env.SARVAM_CHAT_MODEL || 'sarvam-105b').trim()
  const send = async (extra) => fetchImpl(`${BASE}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'api-subscription-key': key },
    body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], temperature, max_tokens: maxTokens, ...extra }),
    signal: AbortSignal.timeout(timeoutMs)
  })
  // Thinking is on by default and its tokens eat the answer's budget and time: switch it off (reasoning_effort null).
  // If the model rejects that field, ask again without it.
  let res
  try {
    res = await send({ reasoning_effort: null })
    if (res.status === 400 || res.status === 422) res = await send({})
  } catch (e) {
    throw fail(e?.name === 'TimeoutError' || e?.name === 'AbortError' ? 'Sarvam took too long to answer.' : `Sarvam is not reachable: ${e?.message}`, 504)
  }
  if (!res.ok) throw await httpError(res, 'chat')
  const body = await res.json()
  const text = stripThinking(body?.choices?.[0]?.message?.content)
  if (!text) throw fail('Sarvam returned an empty answer.', 502)
  return { text, model }
}

// ---------- speech to text ----------
// mode "translit" writes Hindi in English letters (Hinglish) and keeps English words English, which is what the
// transcript needs. SARVAM_STT_MODE=transcribe (Devanagari) / codemix / translate are also valid.
export async function transcribeWithSarvam(audioBase64, { env = process.env, fetchImpl = globalThis.fetch, timeoutMs = 20000 } = {}) {
  const key = sarvamKey(env)
  if (!key) throw fail('SARVAM_API_KEY is not set', 503, 'key')
  const form = new FormData()
  form.append('file', new Blob([Buffer.from(String(audioBase64 || ''), 'base64')], { type: 'audio/wav' }), 'audio.wav')
  form.append('model', (env.SARVAM_STT_MODEL || 'saaras:v4').trim())
  form.append('mode', (env.SARVAM_STT_MODE || 'translit').trim())
  form.append('language_code', (env.SARVAM_STT_LANGUAGE || 'unknown').trim())
  let res
  try {
    res = await fetchImpl(`${BASE}/speech-to-text`, { method: 'POST', headers: { 'api-subscription-key': key }, body: form, signal: AbortSignal.timeout(timeoutMs) })
  } catch (e) {
    throw fail(e?.name === 'TimeoutError' || e?.name === 'AbortError' ? 'Sarvam took too long to transcribe.' : `Sarvam is not reachable: ${e?.message}`, 504)
  }
  if (!res.ok) throw await httpError(res, 'speech-to-text')
  const body = await res.json()
  return { text: String(body?.transcript || '').trim(), segments: [], language: body?.language_code || 'auto', source: 'sarvam' }
}
