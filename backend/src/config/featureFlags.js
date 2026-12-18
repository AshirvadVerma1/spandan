// PR-1 — central feature flags.
//
// One module reads every flag once at start-up, logs them, and answers isEnabled(name, { roomId }).
// Rules (all must hold for a flag to be ON):
//   1. the env var is on (ON / 1 / true / yes, any case); each flag has its own default (see FLAGS);
//   2. the feature needs Redis and Redis is ready right now;
// If anything is missing the caller falls back to the legacy path. A flag problem never fails a request.
//
// The Redis probe is injected (setRedisProbe) so this module has no hard dependency on the redis
// package and is trivially unit-testable.

// answerQueue: OFF by default, needs Redis.
// oneGo: ON by default (set ONE_GO=off to remove it); works without Redis in single-instance mode.
const FLAGS = {
  answerQueue: { env: 'ANSWER_QUEUE', defaultOn: false, needsRedis: true, singleInstanceOk: false },
  oneGo: { env: 'ONE_GO', defaultOn: true, needsRedis: true, singleInstanceOk: true }
}

const ALIASES = { ANSWER_QUEUE: 'answerQueue', ONE_GO: 'oneGo' }

let redisProbe = () => false
// One Go also works WITHOUT Redis, in single-instance mode (the same rule the rest of the app uses
// when REDIS_URL is unset): its data then lives in this process's memory. When Redis is configured
// but down it switches OFF, because a second instance could not see the set.
let singleInstanceProbe = () => false
export function setSingleInstanceProbe(fn) { singleInstanceProbe = typeof fn === 'function' ? fn : () => false }
let snapshot = null // raw env readings, taken once at start-up

export function setRedisProbe(fn) {
  redisProbe = typeof fn === 'function' ? fn : () => false
}

function isOn(v, dflt = false) {
  const t = String(v ?? '').trim().toLowerCase()
  if (!t) return dflt
  return ['on', '1', 'true', 'yes'].includes(t)
}

// Read env once. Called at start-up (and by tests with a fake env).
export function loadFlags(env = process.env) {
  snapshot = { raw: {} }
  for (const [name, def] of Object.entries(FLAGS)) snapshot.raw[name] = isOn(env[def.env], def.defaultOn)
  return snapshot
}

function ensureLoaded() { if (!snapshot) loadFlags() }

function normalise(name) { return ALIASES[name] || name }

export function isEnabled(name) {
  ensureLoaded()
  const key = normalise(name)
  const def = FLAGS[key]
  if (!def) return false // unknown flag is always OFF
  if (!snapshot.raw[key]) return false
  if (def.needsRedis && !redisProbe() && !(def.singleInstanceOk && singleInstanceProbe())) return false
  return true
}

// Global state for /api/health (no room context): what the operator switched on, and whether it is
// actually usable right now.
export function flagsForHealth() {
  ensureLoaded()
  const out = {}
  for (const key of Object.keys(FLAGS)) out[key] = isEnabled(key)
  return out
}

export function flagSettings() {
  ensureLoaded()
  return { ...snapshot.raw }
}

export function logFlags(log = console.log) {
  ensureLoaded()
  const s = Object.entries(snapshot.raw).map(([k, v]) => `${k}=${v ? 'on' : 'off'}`).join(' ')
  log(`[flags] ${s}`)
}
