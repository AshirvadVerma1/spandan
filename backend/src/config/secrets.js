import 'dotenv/config' // load .env before the secret is read (ESM import order)
import crypto from 'crypto'

// Single source of the JWT signing secret. FAIL-CLOSED: no hardcoded fallback exists any more.
// production  -> JWT_SECRET must be set and >= 32 chars, otherwise the process refuses to start.
// non-prod    -> a random per-process secret is generated (tokens die on restart; nothing guessable).
const MIN_LEN = 32
let cached = null

export const getJwtSecret = () => {
  if (cached) return cached
  const s = process.env.JWT_SECRET
  if (s && s.length >= MIN_LEN && !/change-in-production|your-secret|your-super|secret-jwt-string/i.test(s)) {
    cached = s
    return cached
  }
  if (process.env.NODE_ENV === 'production') {
    console.error('[FATAL] JWT_SECRET missing, too short (<32) or a placeholder. Refusing to start.')
    process.exit(1)
  }
  console.warn('[secrets] JWT_SECRET not set/strong: using a random ephemeral secret (dev only).')
  cached = crypto.randomBytes(48).toString('hex')
  return cached
}

export const JWT_ALGORITHMS = ['HS256']
