// PR-2 — durable answer queue (Redis Stream) + backpressure.
//
// The API validates and scores exactly as before, then XADDs the finished answer to a shared Redis
// Stream and replies at once. A worker in each API instance saves answers to MongoDB in groups
// (insertMany, ordered:false). MongoDB stays the source of truth: the unique index
// {roomId,questionId,studentId} still drops duplicates, so retries can never double-score.
//
// Everything here takes the Redis client and the Response model as arguments (createAnswerQueue), so
// unit tests use a small fake and CI needs no Redis container. The lazy singleton at the bottom wires
// the real client for the server.

export const STREAM = 'answers:stream'
export const DEAD = 'answers:dead'
export const GROUP = 'writers'

const DUP = 11000

export function queueConfig(env = process.env) {
  const n = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d)
  return {
    highWater: n(env.ANSWER_QUEUE_HIGH_WATER, 20000),
    flushMs: n(env.ANSWER_QUEUE_FLUSH_MS, 250),
    batch: n(env.ANSWER_QUEUE_BATCH, 500),
    maxAttempts: n(env.ANSWER_QUEUE_MAX_ATTEMPTS, 5),
    claimIdleMs: n(env.ANSWER_QUEUE_CLAIM_IDLE_MS, 30000),
    depthCacheMs: 1000
  }
}

// ---- entry <-> doc -------------------------------------------------------------------------------
export function toEntry(doc, now = Date.now()) {
  const opts = Array.isArray(doc.selectedOptions) ? doc.selectedOptions : []
  const entry = {
    roomId: String(doc.roomId),
    questionId: String(doc.questionId),
    studentId: String(doc.studentId),
    selectedOption: String(doc.selectedOption ?? opts[0] ?? 0),
    selectedOptions: JSON.stringify(opts),
    isCorrect: doc.isCorrect ? '1' : '0',
    responseTime: String(doc.responseTime ?? 0),
    points: String(doc.points ?? 0),
    enqueuedAt: String(now)
  }
  if (doc.createdAt) entry.createdAt = String(new Date(doc.createdAt).getTime())
  return entry
}

// Returns a Mongo doc, or null when the entry is malformed (it then goes straight to the dead letter).
export function toDoc(entry) {
  try {
    const selectedOptions = JSON.parse(entry.selectedOptions || '[]')
    if (!Array.isArray(selectedOptions)) return null
    const doc = {
      roomId: entry.roomId,
      questionId: entry.questionId,
      studentId: entry.studentId,
      selectedOption: Number(entry.selectedOption),
      selectedOptions,
      isCorrect: entry.isCorrect === '1',
      responseTime: Number(entry.responseTime),
      points: Number(entry.points)
    }
    if (!doc.roomId || !doc.questionId || !doc.studentId) return null
    if (![doc.selectedOption, doc.responseTime, doc.points].every(Number.isFinite)) return null
    if (entry.createdAt && Number.isFinite(Number(entry.createdAt))) doc.createdAt = new Date(Number(entry.createdAt))
    return doc
  } catch { return null }
}

export function createAnswerQueue({ client, Model, config = queueConfig(), log = console, now = () => Date.now() }) {
  let depthCache = { at: 0, value: 0 }
  let groupReady = false
  const consumer = `c-${process.pid}-${Math.random().toString(36).slice(2, 8)}`

  async function ensureGroup() {
    if (groupReady) return
    try {
      await client.xGroupCreate(STREAM, GROUP, '0', { MKSTREAM: true })
    } catch (e) {
      if (!String(e?.message || e).includes('BUSYGROUP')) throw e
    }
    groupReady = true
  }

  // ---- producer ----
  async function enqueue(doc) {
    await client.xAdd(STREAM, '*', toEntry(doc, now()))
  }

  async function depth() {
    const t = now()
    if (t - depthCache.at < config.depthCacheMs) return depthCache.value
    let v = depthCache.value
    try { v = Number(await client.xLen(STREAM)) || 0 } catch { /* keep last known value */ }
    depthCache = { at: t, value: v }
    return v
  }

  // Backpressure: above the high-water mark the API says "busy" instead of hanging.
  async function checkBackpressure() {
    const d = await depth()
    if (d >= config.highWater) return { ok: false, depth: d, retryAfterSec: 2 + Math.floor(Math.random() * 4) } // 2..5 s
    return { ok: true, depth: d }
  }

  // ---- worker ----
  async function deadLetter(id, entry, reason) {
    try { await client.xAdd(DEAD, '*', { ...entry, reason: String(reason), originalId: id, deadAt: String(now()) }) } catch (e) { log.error?.('[answer-queue] dead-letter write failed:', e?.message) }
    log.error?.(`[answer-queue] dead-letter ${id}: ${reason}`)
  }

  async function ackAndDelete(ids) {
    if (!ids.length) return
    await client.xAck(STREAM, GROUP, ids)
    await client.xDel(STREAM, ids)
  }

  // Entries pending longer than claimIdleMs belong to a dead worker; take them over.
  async function claimStale() {
    let res
    try { res = await client.xAutoClaim(STREAM, GROUP, consumer, config.claimIdleMs, '0-0', { COUNT: config.batch }) } catch { return [] }
    const msgs = (res?.messages || []).filter(Boolean)
    if (!msgs.length) return []
    // delivery counters tell us how many times an entry was already tried
    let counts = new Map()
    try {
      const pend = await client.xPendingRange(STREAM, GROUP, msgs[0].id, msgs[msgs.length - 1].id, msgs.length)
      counts = new Map((pend || []).map(p => [p.id, p.deliveriesCounter]))
    } catch { /* treat as first retry */ }
    const out = []
    const dead = []
    for (const m of msgs) {
      if ((counts.get(m.id) || 1) > config.maxAttempts) { await deadLetter(m.id, m.message, `failed ${config.maxAttempts} times`); dead.push(m.id) }
      else out.push(m)
    }
    await ackAndDelete(dead)
    return out
  }

  // One pass: claim stale + read new, insertMany, ack. Returns how many entries were handled.
  async function drainOnce() {
    await ensureGroup()
    const claimed = await claimStale()
    const room = Math.max(0, config.batch - claimed.length)
    let fresh = []
    if (room > 0) {
      const r = await client.xReadGroup(GROUP, consumer, { key: STREAM, id: '>' }, { COUNT: room })
      fresh = (r && r[0] && r[0].messages) || []
    }
    const msgs = [...claimed, ...fresh]
    if (!msgs.length) return 0

    const docs = []
    const docIds = []
    const bad = []
    for (const m of msgs) {
      const d = toDoc(m.message)
      if (d) { docs.push(d); docIds.push(m.id) } else { await deadLetter(m.id, m.message, 'malformed entry'); bad.push(m.id) }
    }

    let ackIds = [...bad]
    if (docs.length) {
      try {
        await Model.insertMany(docs, { ordered: false })
        ackIds = ackIds.concat(docIds)
      } catch (err) {
        const writeErrors = err?.writeErrors || []
        if (!writeErrors.length) {
          log.error?.(`[answer-queue] insert failed for ${docs.length} answers (kept pending):`, err?.message)
        } else {
          // duplicates (E11000) are EXPECTED: the unique index dropped a repeat, same as the legacy path.
          const failed = new Set()
          let unknown = false
          for (const e of writeErrors) {
            const code = e.code ?? e.err?.code
            if (code === DUP) continue
            const idx = e.index ?? e.err?.index
            if (Number.isInteger(idx)) failed.add(idx); else unknown = true
          }
          if (unknown) log.error?.('[answer-queue] insert error without index — batch kept pending')
          docIds.forEach((id, i) => { if (!unknown && !failed.has(i)) ackIds.push(id) })
          if (failed.size) log.error?.(`[answer-queue] ${failed.size} answers failed to insert (kept pending)`)
        }
      }
    }
    await ackAndDelete(ackIds)
    return msgs.length
  }

  // Background loop. Keeps draining even after the flag is switched OFF, so nothing is stranded.
  function startWorker() {
    let stopped = false
    let timer = null
    let running = null
    const tick = async () => {
      if (stopped) return
      let handled = 0
      try { handled = await drainOnce() } catch (e) { log.error?.('[answer-queue] worker error:', e?.message) }
      if (stopped) return
      // a full batch means there is more waiting: go again at once, otherwise wait one flush interval
      timer = setTimeout(() => { running = tick() }, handled >= config.batch ? 0 : config.flushMs)
    }
    running = tick()
    return {
      async stop() {
        stopped = true
        if (timer) clearTimeout(timer)
        try { await running } catch { /* ignore */ }
        // final drain so a planned restart leaves nothing behind
        for (let i = 0; i < 20; i++) { let n = 0; try { n = await drainOnce() } catch { break } if (!n) break }
      }
    }
  }

  return { enqueue, depth, checkBackpressure, drainOnce, startWorker, consumer }
}

// ---- lazy singleton for the real server ----------------------------------------------------------
let singleton = null
export async function getAnswerQueue() {
  if (singleton) return singleton
  const { getRedisClient, isRedisReady } = await import('../config/redis.js')
  if (!isRedisReady()) return null
  const Model = (await import('../models/Response.js')).default
  singleton = createAnswerQueue({ client: getRedisClient(), Model })
  return singleton
}
