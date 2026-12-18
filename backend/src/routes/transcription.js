import express from 'express'
import { authenticate, authorize, requireApprovedTeacher } from '../middleware/auth.js'
import { transcribeWithGemini, transcribeConfigured } from '../services/geminiTranscribe.js'
import { transcribeWithSarvam, sarvamConfigured } from '../services/sarvam.js'

const router = express.Router()

// Phase 2C: speech-to-text now runs in a SEPARATE faster-whisper process
// (backend/transcription_server.py, default :3003). This route only PROXIES to it, so
// the heavy CPU inference never runs on — and never blocks — the Node event loop. The
// proxy call is plain async I/O. If the service is down/slow we fail fast with 502/503
// and the API stays fully responsive for everyone else.
const TRANSCRIPTION_URL = process.env.TRANSCRIPTION_SERVICE_URL || 'http://127.0.0.1:3003'
// Whisper on a CPU can need a while for a long chunk (the old 30 s limit threw the transcript away).
let whisperDownUntil = 0
let sarvamDownUntil = 0 // credits finished / key rejected / rate limit: skipped for a minute, not retried on every chunk
const PROVIDER = (process.env.TRANSCRIPTION_PROVIDER || 'auto').toLowerCase()
const TRANSCRIBE_TIMEOUT_MS = Number(process.env.TRANSCRIBE_TIMEOUT_MS) || 300000 // a 5-minute chunk can take a CPU Whisper a few minutes

// Health/status check: Whisper if it is up, otherwise Sarvam / Google (Gemini) when a key is set.
router.get('/status', authenticate, async (req, res) => {
  try {
    const r = await fetch(`${TRANSCRIPTION_URL}/health`, { signal: AbortSignal.timeout(3000) })
    const data = await r.json()
    res.json({ status: data.loaded ? 'ready' : 'loading', model: data.model || 'unknown', language: data.language || 'auto' })
  } catch (err) {
    if (sarvamConfigured()) return res.json({ status: 'ready', model: 'sarvam-saaras', language: 'auto' })
    if (transcribeConfigured()) return res.json({ status: 'ready', model: 'google-gemini', language: 'auto' })
    res.status(503).json({ status: 'unavailable', error: 'Transcription service not reachable' })
  }
})

// Transcribe an audio chunk — forwarded to the faster-whisper service
router.post('/transcribe', authenticate, authorize('teacher'), requireApprovedTeacher, async (req, res) => {
  if (!req.body || !req.body.audio) {
    return res.status(400).json({ error: 'No audio provided' })
  }
  const context = typeof req.body.context === 'string' ? req.body.context : ''
  const whisper = async () => {
    if (Date.now() < whisperDownUntil) return null // found down a moment ago: do not pay a timeout per chunk
    try {
      const r = await fetch(`${TRANSCRIPTION_URL}/transcribe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req.body),
        signal: AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS)
      })
      let data = null
      try { data = await r.json() } catch { /* non-JSON reply */ }
      if (data && r.status < 500) return { status: r.status, data }
      console.error(`[transcription] Whisper answered HTTP ${r.status}${data?.error ? `: ${data.error}` : ''}`)
    } catch (err) {
      whisperDownUntil = Date.now() + 20000
      console.error(`[transcription] Whisper at ${TRANSCRIPTION_URL} not reachable: ${err.message}${err.cause?.code ? ` (${err.cause.code})` : ''}`)
    }
    return null
  }
  const errors = [] // one line per provider that failed, shown if every one fails
  const sarvam = async () => {
    if (!sarvamConfigured() || Date.now() < sarvamDownUntil) return null
    try { return { status: 200, data: await transcribeWithSarvam(req.body.audio) } } catch (err) {
      console.error('[transcription] Sarvam failed:', err.message)
      if (err.kind === 'quota' || err.kind === 'key') sarvamDownUntil = Date.now() + 60000
      errors.push(`Sarvam: ${err.message}`)
      return null
    }
  }
  const google = async () => {
    if (!transcribeConfigured()) return null
    try { return { status: 200, data: await transcribeWithGemini(req.body.audio, context) } } catch (err) {
      console.error('[transcription] Gemini failed:', err.message)
      errors.push(`Google: ${err.message}`)
      return null
    }
  }
  // fast = live "interim" text, asked about every second: ONLY the local Whisper answers it, so Sarvam's and
  // Google's free quota is kept for the final text of each phrase.
  // TRANSCRIPTION_PROVIDER for the final text: auto (default) = Sarvam when its key is set, then Whisper, then
  // Google | sarvam | google | whisper = that one first (the others stay as backup, whisper = Whisper only).
  const interim = req.body.fast === true
  const finals = PROVIDER === 'whisper' ? [whisper]
    : PROVIDER === 'google' ? [google, sarvam, whisper]
    : PROVIDER === 'sarvam' || (PROVIDER === 'auto' && sarvamConfigured()) ? [sarvam, whisper, google]
    : [whisper, sarvam, google]
  const order = interim ? (process.env.INTERIM_GOOGLE === '1' ? [whisper, google] : [whisper]) : finals
  for (const attempt of order) {
    const out = await attempt()
    if (out) return res.status(out.status).json(out.data)
  }
  if (interim) return res.json({ text: '', skipped: true })
  res.status(502).json({ error: errors.length ? `Transcription failed (${errors.join(' | ')})` : 'Transcription service unavailable (start it with npm run dev, or set SARVAM_API_KEY / GOOGLE_API_KEY in backend/.env)' })
})

export default router
