// One Go — thin API helpers. Every JSON read is defensive: a non-JSON body (an HTML error page from a
// proxy, an empty 304/502, a restarting server) can never throw "Failed to execute 'json'".
import { API_URL } from '../config.js'
import useAuthStore from '../stores/authStore.js'
import { postWithRetry } from './postWithRetry.js'
import { computeOffset } from './clockOffset.js'

export async function safeJson(res) {
  try { const t = await res.text(); return t ? JSON.parse(t) : null } catch { return null }
}

const authHeaders = () => {
  const { token } = useAuthStore.getState()
  return { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }
}

const OFF = { answerQueue: false, oneGo: false, aiProviders: [] }
export async function fetchFeatures() {
  try {
    const res = await fetch(`${API_URL}/features`, { headers: authHeaders() })
    if (!res.ok) return OFF
    const d = await safeJson(res)
    return d && typeof d === 'object' ? { answerQueue: !!d.answerQueue, oneGo: !!d.oneGo, aiProviders: Array.isArray(d.aiProviders) ? d.aiProviders : [] } : OFF
  } catch { return OFF }
}

// { disabled } | { notModified, sample } | { set, etag, sample }. Throws on a network failure.
export async function fetchCurrentSet(roomId, etag) {
  const t0 = Date.now()
  // no-store: a reopened page must never get the browser's cached copy, whose serverTime is from before the student
  // left (that set the clock back by exactly the time away, so the timer did not lose it)
  const res = await fetch(`${API_URL}/one-go/current?roomId=${encodeURIComponent(roomId)}`, { cache: 'no-store', headers: { ...authHeaders(), ...(etag ? { 'If-None-Match': etag } : {}) } })
  const t1 = Date.now()
  const headerTime = Number(res.headers.get('X-Server-Time'))
  if (res.status === 404) return { disabled: true }
  if (res.status === 304) return { notModified: true, sample: Number.isFinite(headerTime) && headerTime > 0 ? { rtt: t1 - t0, offset: computeOffset(t0, headerTime, t1) } : null }
  if (!res.ok) throw new Error(`one-go fetch failed: ${res.status}`)
  const data = await safeJson(res)
  if (!data) throw new Error('one-go fetch returned no JSON')
  // the header is refreshed even when a cache re-validates an old body, so it comes first
  const serverTime = headerTime > 0 ? headerTime : data.serverTime
  return { set: data.set, etag: res.headers.get('ETag'), sample: { rtt: t1 - t0, offset: computeOffset(t0, serverTime, t1) } }
}

// Final Submit: ALL answers in ONE request, with retry/backoff (503/429/network).
// Resolves { ok:true, results } or { ok:false, reason, status } — the caller keeps the answers on failure.
export async function submitAll({ setId, token, answers }) {
  const r = await postWithRetry(() => fetch(`${API_URL}/responses/batch`, { method: 'POST', headers: authHeaders(), body: JSON.stringify({ setId, token, answers }) }))
  if (r.ok) return { ok: true, results: r.data?.results || [] }
  return { ok: false, reason: r.data?.error || r.reason || 'network', status: r.status }
}

export async function releaseOneGo(payload) { // payload: { roomId, questionIds, perQuestionSec, windowSec, leadSec }
  const res = await fetch(`${API_URL}/one-go`, { method: 'POST', headers: authHeaders(), body: JSON.stringify(payload) })
  const data = (await safeJson(res)) || {}
  if (!res.ok) throw new Error(data.error || `Could not send the set (${res.status})`)
  return data.set
}

export async function endOneGo(setId) {
  const res = await fetch(`${API_URL}/one-go/${encodeURIComponent(setId)}/end`, { method: 'POST', headers: authHeaders(), body: '{}' })
  const data = (await safeJson(res)) || {}
  if (!res.ok) throw new Error(data.error || `Could not end the set (${res.status})`)
  return data.set
}

export async function fetchApprovedQuestions(roomId) {
  const res = await fetch(`${API_URL}/questions?roomId=${encodeURIComponent(roomId)}&limit=100`, { headers: authHeaders() })
  const data = await safeJson(res)
  if (!res.ok) throw new Error(data?.error || `Could not load questions (${res.status})`)
  return (data?.questions || []).filter(q => q.status === 'approved')
}

// Teacher: generate questions with AI (Gemini = provider "google"). They are SAVED as approved questions of
// the room; the teacher then picks and sends. Can take several seconds, so the UI shows progress.
export async function generateWithAI({ roomId, sourceText, numQuestions, difficulty, provider, typeCounts, timeToAnswer, points }, { pollMs = 1500, maxWaitMs = 4 * 60 * 1000 } = {}) {
  const NET = 'Could not reach the server. Check your internet and that the backend is running, then try again.'
  let res
  try { res = await fetch(`${API_URL}/one-go/generate`, { method: 'POST', headers: authHeaders(), body: JSON.stringify({ roomId, sourceText, numQuestions, difficulty, provider, typeCounts, timeToAnswer, points }) }) }
  catch { throw new Error(NET) }
  const data = (await safeJson(res)) || {}
  if (!res.ok) throw new Error(data.error || `Generation failed (${res.status})`)
  if (!data.jobId) return data // older backend: questions came back in this same response

  // The backend works in the background; ask for the result until it is ready. One short request at a time,
  // and a network blip while waiting does not lose the job (the questions are saved on the server anyway).
  const start = Date.now()
  let netFails = 0
  while (Date.now() - start < maxWaitMs) {
    await new Promise(r => setTimeout(r, pollMs))
    let r, d
    try { r = await fetch(`${API_URL}/one-go/generate/${encodeURIComponent(data.jobId)}`, { headers: authHeaders() }); d = (await safeJson(r)) || {}; netFails = 0 }
    catch { if (++netFails >= 8) throw new Error(NET); continue }
    if (r.status === 404) throw new Error('The generation was lost (the server may have restarted). Open "Pick existing" to see if the questions were saved, or press Try again.')
    if (!r.ok) { if (r.status >= 500 && ++netFails < 8) continue; throw new Error(d.error || `Generation failed (${r.status})`) }
    if (d.status === 'done') return d // { provider, model, tried, ms, questions }
    if (d.status === 'failed') throw new Error(d.error || 'Failed to generate questions')
  }
  throw new Error('The AI is taking too long. Please try again in a moment.')
}

// Teacher live monitor.
export async function fetchOneGoStatus(setId) {
  const res = await fetch(`${API_URL}/one-go/${encodeURIComponent(setId)}/status`, { headers: authHeaders() })
  if (!res.ok) throw new Error(`status ${res.status}`)
  const data = await safeJson(res)
  if (!data) throw new Error('status returned no JSON')
  return data
}

// Student: tell the teacher's monitor which phase this device reached. Best effort, never blocks the quiz.
export function reportProgress({ setId, token, phase }) {
  try {
    fetch(`${API_URL}/one-go/${encodeURIComponent(setId)}/progress`, { method: 'POST', headers: authHeaders(), body: JSON.stringify({ token, phase }), keepalive: true }).catch(() => {})
  } catch { /* ignore */ }
}

// Teacher: is Gemini set up? { configured, ok, model, message }
export async function checkAI() {
  try {
    const res = await fetch(`${API_URL}/one-go/ai-check`, { headers: authHeaders() })
    const d = await safeJson(res)
    return d && typeof d === 'object' ? d : { configured: false, ok: false, message: 'Could not check Gemini.' }
  } catch { return { configured: false, ok: false, message: 'Could not reach the server.' } }
}
