import { getJwtSecret } from '../config/secrets.js'
// One Go — the teacher sends a SET of 2..10 approved questions at once. Each student works through
// them at their own pace on their own device; questions they miss come back in a Retry Round; then ONE
// "Final Submit" sends all answers to the server in a single request (so a whole class does not hit
// the server once per question).
//
// The set is stored temporarily (Redis, or process memory when there is no Redis), sanitized: no
// isCorrect and no explanation. MongoDB stays the source of truth (Question + Response documents).
import crypto from 'crypto'

export function oneGoConfig(env = process.env) {
  const n = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d)
  return {
    // never below 300: Room Settings allows up to 100 per type (300 per option), so an old env value of 10 must not block launching
    maxQuestions: Math.max(300, n(env.ONE_GO_MAX_QUESTIONS, 300)),
    minQuestions: 2,
    minPerQuestionSec: 5,
    maxPerQuestionSec: 300,
    maxWindowSec: 26 * 3600,
    maxLeadSec: 30,
    defaultLeadSec: 0, // sending is immediate; a start-together countdown is optional
    submitGraceMs: n(env.ONE_GO_SUBMIT_GRACE_MS, 30000),
    ttlBackstopSec: 3600,
    // strict (default): no Skip button and no Retry Round for students: one pass, each question inside its own
    // timer, an unanswered one stays unanswered. ONE_GO_STRICT=0 brings the old skip + retry behaviour back.
    strict: String(env.ONE_GO_STRICT ?? '1') !== '0'
  }
}

const k = {
  meta: (room, id) => `onego:${room}:${id}:meta`,
  payload: (room, id) => `onego:${room}:${id}:payload`,
  active: (room) => `onego:${room}:active`,
  byId: (id) => `onego:byid:${id}`,
  closed: (id) => `onego:${id}:closed`,
  reached: (id, phase) => `onego:${id}:n:${phase}`,
  student: (id, sid) => `onego:${id}:p:${sid}`,
  seen: (id, sid) => `onego:${id}:s:${sid}`,
  late: (id) => `onego:${id}:n:late`
}

// What the teacher can follow live. Students report each phase ONCE (about 5 tiny requests per student
// in the whole set, never one per question); counters are cumulative: "reached" a phase.
export const PHASES = ['joined', 'started', 'main_end', 'retry', 'final', 'submitted']

export function sanitizeQuestion(q) {
  return {
    _id: String(q._id), type: q.type, question: q.question,
    options: (q.options || []).map(o => ({ text: o.text })), // isCorrect / explanation are NEVER sent
    points: q.points
  }
}

// Teacher input check (pure). The window must fit every question, twice when a retry round is on.
const cfg0 = oneGoConfig()
export function validateRelease({ questionIds, perQuestionSec, windowSec, leadSec = cfg0.defaultLeadSec }, cfg = oneGoConfig()) {
  if (!Array.isArray(questionIds)) return 'questionIds must be an array'
  if (new Set(questionIds.map(String)).size !== questionIds.length) return 'questionIds must be unique'
  if (questionIds.length < cfg.minQuestions || questionIds.length > cfg.maxQuestions) return `a set needs ${cfg.minQuestions} to ${cfg.maxQuestions} questions`
  const per = Number(perQuestionSec), win = Number(windowSec)
  if (!Number.isInteger(per) || per < cfg.minPerQuestionSec || per > cfg.maxPerQuestionSec) return `perQuestionSec must be a whole number from ${cfg.minPerQuestionSec} to ${cfg.maxPerQuestionSec}`
  if (!Number.isInteger(win) || win < per * questionIds.length * (cfg.strict ? 1 : 2) || win > cfg.maxWindowSec) return 'windowSec must fit every question (and a retry round when retries are on)'
  const lead = Number(leadSec)
  if (!Number.isInteger(lead) || lead < 0 || lead > cfg.maxLeadSec) return `leadSec must be a whole number from 0 to ${cfg.maxLeadSec}`
  return null
}

export const isOpen = (meta, nowMs) => !!meta && nowMs < meta.closeAt
export const phaseOf = (meta, nowMs, cfg = oneGoConfig()) => nowMs < (meta.startAt ?? 0) ? 'lobby' : nowMs < meta.closeAt ? 'open' : nowMs < meta.closeAt + cfg.submitGraceMs ? 'closing' : 'closed'
export const etagOf = (meta) => `"${meta.setId}-${meta.closeAt}-${meta.closedAt ? 1 : 0}"`

// ---- token: binds a student to a set (a student cannot send answers for someone else) ----
export const signToken = (secret, studentId, setId, tokenExp) => crypto.createHmac('sha256', secret).update(`${studentId}.${setId}.${tokenExp}`).digest('base64url')
export function verifyToken(secret, token, studentId, meta) {
  if (typeof token !== 'string' || !token) return false
  const want = Buffer.from(signToken(secret, studentId, meta.setId, meta.tokenExp)), got = Buffer.from(token)
  return want.length === got.length && crypto.timingSafeEqual(want, got)
}

// ---- Final Submit validation (pure). Answers may come in ANY order (retry answers come last).
// A whole-request problem is { ok:false, status, reason }; otherwise every answer is accepted or
// carries its own reject reason, so one bad answer never fails the others. ----
export function validateSubmit({ meta, payload, studentId, token, answers, nowMs, secret, cfg = oneGoConfig() }) {
  if (!verifyToken(secret, token, studentId, meta)) return { ok: false, status: 403, reason: 'bad_token' }
  if (!Array.isArray(answers) || answers.length === 0 || answers.length > cfg.maxQuestions) return { ok: false, status: 400, reason: 'bad_request' }
  if (nowMs > meta.closeAt + cfg.submitGraceMs) return { ok: false, status: 409, reason: 'window_closed' }
  const ids = new Set(meta.questionIds.map(String))
  const qById = new Map((payload?.questions || []).map(q => [String(q._id), q]))
  const seen = new Set()
  const items = answers.map(a => {
    const questionId = String(a?.questionId ?? '')
    if (!ids.has(questionId)) return { questionId, status: 'rejected', reason: 'wrong_question' }
    if (seen.has(questionId)) return { questionId, status: 'rejected', reason: 'duplicate_in_request' }
    const q = qById.get(questionId), sel = a?.selectedOptions, n = q?.options?.length || 0
    const okSel = Array.isArray(sel) && sel.length > 0 && sel.length <= n && sel.every(x => Number.isInteger(x) && x >= 0 && x < n) &&
      new Set(sel).size === sel.length && (q.type === 'MSQ' || sel.length === 1)
    if (!okSel) return { questionId, status: 'rejected', reason: 'bad_answer' }
    seen.add(questionId)
    return { questionId, status: 'accepted', selectedOptions: sel, elapsedMs: a.elapsedMs }
  })
  return { ok: true, items }
}

export function createOneGoService({ client, secret, config = oneGoConfig(), now = () => Date.now() }) {
  const ttlSec = (windowSec) => windowSec + Math.ceil(config.submitGraceMs / 1000) + config.ttlBackstopSec
  // "is a set open in this room?" is asked on every live launch; remember the answer for 2 s so the live poll never waits on it
  const busyMemo = new Map()
  async function isRoomBusy(roomId) {
    const t = now(), hit = busyMemo.get(String(roomId))
    if (hit && hit.exp > t) return hit.v
    const found = await getByRoom(roomId)
    const v = !!found && isOpen(found.meta, t)
    busyMemo.set(String(roomId), { v, exp: t + 2000 })
    return v
  }
  const getJson = async (key) => { const v = await client.get(key); return v ? JSON.parse(v) : null }

  async function getById(setId, roomIdHint) {
    const roomId = roomIdHint || await client.get(k.byId(setId))
    if (!roomId) return null
    const [meta, payload] = await Promise.all([getJson(k.meta(roomId, setId)), getJson(k.payload(roomId, setId))])
    return meta && payload ? { meta, payload } : null
  }
  async function getByRoom(roomId) {
    const id = await client.get(k.active(roomId))
    return id ? getById(id, roomId) : null
  }

  // One ACTIVE (still open) set per room. Questions are loaded + checked by the route.
  async function release({ roomId, teacherId, questions, perQuestionSec, windowSec, leadSec = config.defaultLeadSec }) {
    const t = now()
    const existing = await getByRoom(roomId)
    if (existing && isOpen(existing.meta, t)) { const e = new Error('one_go_active'); e.code = 'one_go_active'; throw e }
    const setId = 'g_' + crypto.randomBytes(6).toString('hex')
    // Everyone starts at the same server moment: students see a countdown until startAt (clock-offset
    // corrected on their device), and the window is counted from startAt.
    const startAt = t + leadSec * 1000
    const closeAt = startAt + windowSec * 1000
    const meta = { setId, roomId: String(roomId), teacherId: String(teacherId), questionIds: questions.map(q => String(q._id)), perQuestionSec, windowSec, leadSec, createdAt: t, startAt, closeAt, tokenExp: closeAt, closedAt: null, strict: config.strict }
    const payload = { questions: questions.map(sanitizeQuestion) }
    const ex = { EX: ttlSec(windowSec) }
    // all four writes at once: the set must be fetchable the instant the socket event reaches students
    await Promise.all([
      client.set(k.meta(roomId, setId), JSON.stringify(meta), ex),
      client.set(k.payload(roomId, setId), JSON.stringify(payload), ex),
      client.set(k.byId(setId), String(roomId), ex),
      client.set(k.active(roomId), setId, ex)
    ])
    busyMemo.set(String(roomId), { v: true, exp: t + 2000 })
    return { meta, payload }
  }

  const saveMeta = (meta) => client.set(k.meta(meta.roomId, meta.setId), JSON.stringify(meta), { EX: ttlSec(meta.windowSec) })

  // Teacher "End": closeAt becomes now (tokenExp unchanged, so student tokens stay valid for the grace).
  async function end(meta) {
    const t = now()
    if (t >= meta.closeAt) return meta
    const next = { ...meta, closeAt: t }
    await saveMeta(next)
    busyMemo.delete(String(meta.roomId))
    return next
  }

  // Close happens ONCE across instances (SET NX is the lock). Returns the new meta for the winner only.
  async function claimClose(meta) {
    const won = await client.set(k.closed(meta.setId), String(process.pid), { NX: true, EX: ttlSec(meta.windowSec) })
    if (won !== 'OK') return null
    const next = { ...meta, closedAt: now() }
    await saveMeta(next)
    busyMemo.delete(String(meta.roomId))
    return next
  }

  // Nominal times so existing insights charts keep working with no schema change; never in the future,
  // so the legacy POST /responses guard keeps refusing these questions.
  function nominalTimes(meta, closedAtMs) {
    return meta.questionIds.map((id, i) => {
      const launch = (meta.startAt ?? meta.createdAt) + i * meta.perQuestionSec * 1000
      return { questionId: id, closeAt: new Date(Math.min(launch + meta.perQuestionSec * 1000, closedAtMs - 1)), timeToAnswer: meta.perQuestionSec }
    })
  }

  // A student reports reaching a phase. Forward moves only (a repeat or a step back is ignored), and every
  // phase passed on the way is counted once, so the teacher's funnel is always consistent.
  async function reportProgress(meta, studentId, phase) {
    const to = PHASES.indexOf(phase)
    if (to < 0) return { ok: false, reason: 'bad_phase' }
    const key = k.student(meta.setId, studentId)
    const prevName = await client.get(key)
    const from = prevName ? PHASES.indexOf(prevName) : -1
    if (to <= from) return { ok: true, changed: false }
    await client.set(key, phase, { EX: ttlSec(meta.windowSec) })
    for (let i = from + 1; i <= to; i++) {
      const nk = k.reached(meta.setId, PHASES[i])
      if ((await client.incrBy(nk, 1)) === 1) await client.expire(nk, ttlSec(meta.windowSec))
    }
    return { ok: true, changed: true }
  }
  // First time this student's device asks for the set. A student who first appears after the poll started
  // is counted as "joined after start"; one who arrives after 60% of the poll's own time (questions x seconds)
  // gets no poll at all and stays in the live session. The answer never changes for that student.
  async function noteSeen(meta, studentId) {
    const key = k.seen(meta.setId, studentId)
    const prev = await client.get(key)
    if (prev) { const [kind, at] = String(prev).split(':'); return { skip: kind === 'skip', joinedAt: Number(at) || null } }
    const t = now(), pollMs = meta.questionIds.length * meta.perQuestionSec * 1000
    const skip = t >= meta.startAt + 0.6 * pollMs
    await client.set(key, `${skip ? 'skip' : 'in'}:${t}`, { EX: ttlSec(meta.windowSec) })
    if (t > meta.startAt + 5000) {
      const nk = k.late(meta.setId)
      if ((await client.incrBy(nk, 1)) === 1) await client.expire(nk, ttlSec(meta.windowSec))
    }
    return { skip, joinedAt: t }
  }
  const getLate = async (meta) => Number(await client.get(k.late(meta.setId))) || 0
  async function getProgress(meta) {
    const out = {}
    await Promise.all(PHASES.map(async ph => { out[ph] = Number(await client.get(k.reached(meta.setId, ph))) || 0 }))
    return out
  }

  return { release, getByRoom, getById, end, claimClose, nominalTimes, reportProgress, getProgress, noteSeen, getLate, isRoomBusy, config,
    sign: (studentId, meta) => signToken(secret, studentId, meta.setId, meta.tokenExp),
    verify: (studentId, token, meta) => verifyToken(secret, token, studentId, meta),
    validate: (args) => validateSubmit({ ...args, secret, cfg: config }) }
}

// Tiny in-memory stand-in for the Redis calls used above (single-instance mode / local development).
export function memoryClient(now = () => Date.now()) {
  const m = new Map()
  const live = (key) => { const e = m.get(key); if (!e) return null; if (e.exp && e.exp <= now()) { m.delete(key); return null } return e }
  return {
    async get(key) { return live(key)?.v ?? null },
    async set(key, v, o = {}) { if (o.NX && live(key)) return null; m.set(key, { v, exp: o.EX ? now() + o.EX * 1000 : 0 }); return 'OK' },
    async del(key) { return m.delete(key) ? 1 : 0 },
    async incrBy(key, n) { const e = live(key); const v = (e ? Number(e.v) : 0) + n; m.set(key, { v: String(v), exp: e?.exp || 0 }); return v },
    async expire(key, sec) { const e = live(key); if (!e) return 0; e.exp = now() + sec * 1000; return 1 }
  }
}

let singleton = null, singletonKind = null
export async function getOneGoService() {
  const { getRedisClient, isRedisReady } = await import('../config/redis.js')
  const kind = isRedisReady() ? 'redis' : (process.env.REDIS_URL ? 'none' : 'memory')
  if (kind === 'none') return null // Redis configured but down: other instances could not see the set
  if (singleton && singletonKind === kind) return singleton
  const secret = process.env.ONE_GO_TOKEN_SECRET || ('one-go:' + getJwtSecret())
  if (kind === 'memory') console.warn('[one-go] no Redis: sets are kept in this process memory (single-instance mode)')
  singleton = createOneGoService({ client: kind === 'redis' ? getRedisClient() : memoryClient(), secret })
  singletonKind = kind
  return singleton
}
