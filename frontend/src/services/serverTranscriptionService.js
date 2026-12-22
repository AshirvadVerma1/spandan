import useAuthStore from '../stores/authStore'

import { API_URL } from '../config.js'
import { postWithRetry } from '../lib/postWithRetry.js'

// Transcribe audio using server-side Whisper. A failed chunk used to be lost at the first hiccup; now a busy
// service, a timeout or a network blip is retried (3 tries with backoff) and a real error message is thrown.
// fast = a live "interim" request (words being spoken right now): quick, never retried, may be skipped by the server
export const transcribeAudio = async (audioBlob, context = '', { fast = false } = {}) => {
  const base64 = await blobToBase64(audioBlob)
  const r = await postWithRetry(() => fetch(`${API_URL}/transcription/transcribe`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${useAuthStore.getState().token}` },
    body: JSON.stringify({ audio: base64, context, fast })
  }), fast ? { maxTries: 1, baseMs: 0, capMs: 0 } : { maxTries: 4, baseMs: 1000, capMs: 6000 })
  if (!r.ok || !r.data || r.data.error) {
    throw new Error(`Transcription failed: ${r.data?.error || (r.reason === 'network' ? 'could not reach the server' : `HTTP ${r.status}`)}`)
  }
  return r.data
}

// Convert blob to base64
export const blobToBase64 = (blob) => {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onloadend = () => {
      const base64 = reader.result.split(',')[1]
      resolve(base64)
    }
    reader.onerror = reject
    reader.readAsDataURL(blob)
  })
}

// Check transcription service status
export const getTranscriptionStatus = async () => {
  const token = useAuthStore.getState().token
  try {
    const response = await fetch(`${API_URL}/transcription/status`, { headers: { 'Authorization': `Bearer ${token}` } })
    return await response.json()
  } catch {
    return { status: 'unavailable' }
  }
}

