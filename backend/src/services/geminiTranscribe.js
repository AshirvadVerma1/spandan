// Speech-to-text through Google Gemini: the backup when the local Whisper service is down, and a fast
// option for LIVE use (a few seconds of audio come back in about 1-2 s). Needs GOOGLE_API_KEY in backend/.env.
import { geminiKey, geminiConfigured, candidateModels } from './geminiQuiz.js'

const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models'
const PROMPT = 'Transcribe this audio exactly as spoken in HINGLISH: write Hindi words in English (Roman) letters, exactly how a person would type them in a WhatsApp chat ' +
  '(for example "aaj hum newspaper ka analysis karenge, this is very important for UPSC"), and keep English words in normal English spelling. ' +
  'Never use Devanagari script. The speech may mix Hindi and English in the same sentence. ' +
  'Output ONLY the transcript text, nothing else. If there is no clear speech (silence, music, noise), output nothing at all.'
let working = null

export { geminiConfigured as transcribeConfigured }

export async function transcribeWithGemini(audioBase64, context = '', { mimeType = 'audio/wav', env = process.env, fetchImpl = globalThis.fetch, timeoutMs } = {}) {
  // 12 s + ~8 s per MB of audio, so a 5-minute chunk is not cut off
  timeoutMs ??= 12000 + Math.round((audioBase64.length * 0.75 / 1e6) * 8000)
  const key = geminiKey(env)
  if (!key) throw new Error('GOOGLE_API_KEY is not set')
  const models = [env.GEMINI_TRANSCRIBE_MODEL?.trim(), working, ...(await candidateModels({ env, key, fetchImpl }))]
    .filter((m, i, a) => m && a.indexOf(m) === i).slice(0, 3)
  let lastErr
  for (const model of models) {
    try {
      const res = await fetchImpl(`${ENDPOINT}/${model}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({
          contents: [{ parts: [{ text: PROMPT + (context ? `\nThe speech just before this clip was: "${String(context).slice(-200)}" (use it only to spell names/terms consistently; do NOT repeat it).` : '') }, { inlineData: { mimeType, data: audioBase64 } }] }],
          generationConfig: { temperature: 0 }
        }),
        signal: AbortSignal.timeout(timeoutMs)
      })
      if (!res.ok) { lastErr = new Error(`Gemini ${model} HTTP ${res.status}`); if (res.status === 429 || res.status === 403 || res.status === 401) throw lastErr; continue }
      const body = await res.json()
      const text = (body.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('').trim()
      working = model
      return { text, segments: [], language: 'auto', source: 'gemini', model }
    } catch (e) {
      lastErr = e
      if (/HTTP (429|403|401)/.test(e.message)) break // quota / key problem: another model will not help
    }
  }
  throw lastErr || new Error('Gemini transcription failed')
}
