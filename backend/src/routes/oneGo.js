// One Go routes (flag ONE_GO, ON by default; set ONE_GO=off to remove the feature).
//   POST /api/one-go              teacher  send a set of questions
//   POST /api/one-go/:id/end      teacher  close it now
//   GET  /api/one-go/current      student/teacher  the room's set (ETag, server time, my stored answers)
//   POST /api/one-go/generate     teacher  start generating questions (any enabled AI provider); answers at once with a jobId
//   GET  /api/one-go/generate/:jobId teacher  poll that job: running / done (questions, already saved) / failed
//   GET  /api/one-go/:id/status   teacher  live monitor: who joined / started / retry / submitted + per-question results
//   POST /api/one-go/:id/progress student  report reaching a phase (about 5 tiny calls per student in total)
//   POST /api/responses/batch     student  Final Submit: all answers in ONE request
import express from 'express'
import crypto from 'crypto'
import mongoose from 'mongoose'
import { authenticate, authorize } from '../middleware/auth.js'
import { isEnabled } from '../config/featureFlags.js'
import { getOneGoService, phaseOf, etagOf, validateRelease, isOpen } from '../services/oneGoService.js'
import { getAnswerQueue } from '../services/answerQueue.js'
import { scoreAnswer } from '../services/scoring.js'
import { checkRoomOwnership } from '../utils/roomOwnership.js'
import { isRedisReady, getRedisClient } from '../config/redis.js'

const notFound = (res) => res.status(404).json({ error: 'Endpoint not found' })
const flagGate = (req, res, next) => (isEnabled('oneGo') ? next() : notFound(res))

const questionCache = new Map()
async function loadQuestions(Question, ids) {
  const t = Date.now(), out = new Map(), miss = []
  for (const id of ids) { const h = questionCache.get(String(id)); if (h && h.exp > t) out.set(String(id), h.q); else miss.push(id) }
  if (miss.length) {
    const docs = await Question.find({ _id: mongoose.trusted({ $in: miss }) }).lean()
    if (questionCache.size > 5000) questionCache.clear()
    for (const q of docs) { questionCache.set(String(q._id), { q, exp: t + 30000 }); out.set(String(q._id), q) }
  }
  return out
}

// Close ONCE: nominal closeAt/timeToAnswer on the questions, socket event, single leaderboard fold.
// Called by a timer and lazily by any request that sees the window has ended.
export async function closeIfDue(app, svc, meta) {
  if (meta.closedAt || Date.now() < meta.closeAt) return meta
  const closed = await svc.claimClose(meta)
  if (!closed) return { ...meta, closedAt: meta.closedAt || Date.now() }
  try {
    const Question = (await import('../models/Question.js')).default
    const Room = (await import('../models/Room.js')).default
    await Promise.all(svc.nominalTimes(closed, closed.closedAt).map(n => Question.updateOne({ _id: n.questionId }, { $set: { closeAt: n.closeAt, timeToAnswer: n.timeToAnswer } })))
    const room = await Room.findById(closed.roomId).select('code').lean()
    if (room?.code) app.get('io')?.to(room.code).emit('one-go:closed', { setId: closed.setId })
    app.get('liveUpdates')?.scheduleSegmentFold(closed.roomId)
  } catch (e) { console.error('[one-go] close step failed:', e?.message) }
  return closed
}

export function scheduleClose(app, svc, meta) {
  const t = setTimeout(async () => {
    try { const cur = await svc.getById(meta.setId, meta.roomId); if (cur) await closeIfDue(app, svc, cur.meta) } catch { /* lazy close covers it */ }
  }, Math.min(Math.max(0, meta.closeAt - Date.now()) + 500, 2_147_000_000))
  t.unref?.()
}

const router = express.Router()
router.use(flagGate)
router.use(authenticate)

router.post('/', authorize('teacher'), async (req, res) => {
  try {
    const { roomId, questionIds, perQuestionSec, windowSec } = req.body || {}
    const leadSec = req.body?.leadSec === undefined ? undefined : Number(req.body.leadSec)
    if (!roomId) return res.status(400).json({ error: 'roomId required' })
    const svc = await getOneGoService()
    if (!svc) return notFound(res)
    const bad = validateRelease({ questionIds, perQuestionSec, windowSec, leadSec }, svc.config)
    if (bad) return res.status(400).json({ error: bad })
    const Room = (await import('../models/Room.js')).default
    const Question = (await import('../models/Question.js')).default
    const room = await Room.findById(roomId)
    const own = checkRoomOwnership(room, req.user._id)
    if (!own.ok) return res.status(own.status).json({ error: own.error })
    if (room.endedAt) return res.status(409).json({ error: 'room_ended' })
    const docs = await Question.find({ _id: mongoose.trusted({ $in: questionIds }), roomId, status: 'approved' }).lean()
    const byId = new Map(docs.map(q => [String(q._id), q]))
    const ordered = questionIds.map(id => byId.get(String(id)))
    if (ordered.some(q => !q)) return res.status(400).json({ error: 'every question must be an approved question of this room' })
    let set
    try { set = await svc.release({ roomId, teacherId: req.user._id, questions: ordered, perQuestionSec: Number(perQuestionSec), windowSec: Number(windowSec), leadSec }) }
    catch (e) { if (e.code === 'one_go_active') return res.status(409).json({ error: 'one_go_active' }); throw e }
    // tell the students FIRST (the set is already stored), then do the housekeeping
    req.app.get('io')?.to(room.code).emit('one-go:started', { setId: set.meta.setId, startAt: set.meta.startAt })
    scheduleClose(req.app, svc, set.meta)
    res.status(201).json({ success: true, set: set.meta })
  } catch (e) { console.error('[one-go] release failed:', e); res.status(500).json({ error: 'Failed to send the set' }) }
})

router.post('/:id/end', authorize('teacher'), async (req, res) => {
  try {
    const svc = await getOneGoService()
    const found = svc && await svc.getById(req.params.id)
    if (!found) return notFound(res)
    const Room = (await import('../models/Room.js')).default
    const own = checkRoomOwnership(await Room.findById(found.meta.roomId), req.user._id)
    if (!own.ok) return res.status(own.status).json({ error: own.error })
    res.json({ success: true, set: await closeIfDue(req.app, svc, await svc.end(found.meta)) })
  } catch (e) { console.error('[one-go] end failed:', e); res.status(500).json({ error: 'Failed to end the set' }) }
})

// ---- AI generation: teacher only. Uses the app's existing generation service (Gemini = provider "google").
// Questions are SAVED to MongoDB as approved questions of the room, so nothing is lost and they can be
// reused later. Generation happens BEFORE sending, so sending itself is instant for everyone.
const generating = new Set()

// Generation runs in the BACKGROUND. POST /generate answers at once with a jobId (no long-lived request that a
// proxy, a phone network or the 30 s API cap can cut -> that was the "Failed to fetch"); the wizard then asks
// GET /generate/:jobId every second or two. Job state lives in Redis when it is ready (works with 2 instances),
// otherwise in process memory. Questions are saved to MongoDB either way, so nothing is lost.
const GEN_JOB_TTL_SEC = 900
const genJobs = new Map() // jobId -> { job, exp }
const genKey = (id) => `onego:gen:${id}`
async function putGenJob(job) {
  const rc = isRedisReady() ? getRedisClient() : null
  if (rc) { try { await rc.set(genKey(job.id), JSON.stringify(job), { EX: GEN_JOB_TTL_SEC }); return } catch { /* fall back to memory */ } }
  if (genJobs.size > 500) { const t = Date.now(); for (const [k, v] of genJobs) if (v.exp < t) genJobs.delete(k) }
  genJobs.set(job.id, { job, exp: Date.now() + GEN_JOB_TTL_SEC * 1000 })
}
async function getGenJob(id) {
  const rc = isRedisReady() ? getRedisClient() : null
  if (rc) { try { const raw = await rc.get(genKey(id)); if (raw) return JSON.parse(raw) } catch { /* try memory */ } }
  const h = genJobs.get(id)
  return h && h.exp > Date.now() ? h.job : null
}

async function runGeneration(job, { roomId, sourceText, numQuestions, difficulty, preferred, userId, typeCounts, timeToAnswer = 30, points = 100 }) {
  const Question = (await import('../models/Question.js')).default
  try {
    const t0 = Date.now()
    // MiniMax first (the app's default), then Gemini, OpenAI, Anthropic: whichever has a key and works.
    const { generateQuizAny } = await import('../services/aiProviders.js')
    let out
    if (typeCounts) { // Room Settings decide how many of each type
      const { generateTypedSets } = await import('../services/questionService.js')
      const qs = await generateTypedSets(sourceText, { difficulty, provider: preferred, typeCounts, sets: 1 })
      out = { questions: qs, provider: preferred || 'minimax', model: '', tried: [] }
    } else out = await generateQuizAny({ sourceText, numQuestions, difficulty, preferred })
    const generated = out.questions
    if (!generated.length) throw Object.assign(new Error('The AI returned no usable questions. Try a clearer topic or more text.'), { status: 502 })
    const saved = []
    for (const g of generated) {
      const doc = new Question({
        roomId, type: g.type, question: String(g.question).replace(/<[^>]*>/g, ''), explanation: String(g.explanation || '').replace(/<[^>]*>/g, ''),
        options: (g.options || []).map(o => ({ text: String(o.text).replace(/<[^>]*>/g, ''), isCorrect: !!o.isCorrect })),
        status: 'approved', segmentIndex: 0, timeToAnswer, points, createdBy: userId
      })
      await doc.save()
      saved.push(doc)
    }
    await putGenJob({ ...job, status: 'done', provider: out.provider, model: out.model, tried: out.tried, ms: Date.now() - t0, questions: saved })
  } catch (e) {
    console.error('[one-go] generate failed:', e?.message)
    let status = 502
    try { status = (await import('../services/aiProviders.js')).httpStatusFor(e) } catch { /* keep 502 */ }
    await putGenJob({ ...job, status: 'failed', httpStatus: status, error: e?.userMessage || e?.message || 'Failed to generate questions' })
  } finally { generating.delete(String(roomId)) }
}

router.post('/generate', authorize('teacher'), async (req, res) => {
  const roomId = req.body?.roomId
  try {
    const { sourceText, difficulty = 'medium' } = req.body || {}
    const numQuestions = Number(req.body?.numQuestions ?? 5)
    if (!roomId) return res.status(400).json({ error: 'roomId required' })
    if (typeof sourceText !== 'string' || sourceText.trim().length < 10) return res.status(400).json({ error: 'Write a topic or paste some text (at least 10 characters).' })
    if (sourceText.length > 20000) return res.status(400).json({ error: 'Text is too long (max 20,000 characters).' })
    const tc = req.body?.typeCounts
    const tcTotal = tc ? ['MCQ', 'TF', 'MSQ'].reduce((a, k) => a + (Math.floor(Number(tc[k])) || 0), 0) : 0
    if (tc && (tcTotal < 1 || tcTotal > 10)) return res.status(400).json({ error: 'typeCounts must add up to 1 to 10 questions' })
    if (!tc && (!Number.isInteger(numQuestions) || numQuestions < 2 || numQuestions > 10)) return res.status(400).json({ error: 'numQuestions must be a whole number from 2 to 10' })
    if (!['easy', 'medium', 'hard'].includes(difficulty)) return res.status(400).json({ error: 'difficulty must be easy, medium or hard' })

    const Room = (await import('../models/Room.js')).default
    const room = await Room.findById(roomId)
    const own = checkRoomOwnership(room, req.user._id)
    if (!own.ok) return res.status(own.status).json({ error: own.error })
    if (room.endedAt) return res.status(409).json({ error: 'room_ended' })

    const preferred = typeof req.body?.provider === 'string' ? req.body.provider : undefined

    if (generating.has(String(roomId))) return res.status(409).json({ error: 'A generation is already running for this room.' })
    generating.add(String(roomId))
    const job = { id: crypto.randomBytes(12).toString('hex'), roomId: String(roomId), teacherId: String(req.user._id), status: 'running', startedAt: Date.now() }
    try { await putGenJob(job) } catch (e) { generating.delete(String(roomId)); throw e }
    // do NOT await: the answer below goes out right now, the work continues in the background
    runGeneration(job, { roomId, sourceText, numQuestions, difficulty, preferred, userId: req.user._id, typeCounts: tc ? { MCQ: Math.floor(Number(tc.MCQ)) || 0, TF: Math.floor(Number(tc.TF)) || 0, MSQ: Math.floor(Number(tc.MSQ)) || 0 } : undefined, timeToAnswer: Math.min(300, Math.max(5, Number(req.body?.timeToAnswer) || 30)), points: Math.min(500, Math.max(1, Number(req.body?.points) || 100)) }).catch(e => console.error('[one-go] generate crashed:', e?.message))
    res.status(202).json({ success: true, async: true, jobId: job.id })
  } catch (e) {
    console.error('[one-go] generate start failed:', e?.message)
    if (!res.headersSent) res.status(500).json({ error: 'Could not start the question generation. Please try again.' })
  }
})

// The wizard polls this: { status: 'running' } | { status:'done', provider, model, tried, ms, questions } | { status:'failed', error }
router.get('/generate/:jobId', authorize('teacher'), async (req, res) => {
  try {
    const job = await getGenJob(String(req.params.jobId))
    if (!job || job.teacherId !== String(req.user._id)) return res.status(404).json({ error: 'generation_not_found' })
    if (job.status === 'running') return res.json({ status: 'running', elapsedMs: Date.now() - job.startedAt })
    if (job.status === 'failed') return res.json({ status: 'failed', httpStatus: job.httpStatus, error: job.error })
    res.json({ status: 'done', success: true, provider: job.provider, model: job.model, tried: job.tried || [], ms: job.ms, questions: job.questions })
  } catch (e) { console.error('[one-go] generate status failed:', e?.message); res.status(500).json({ error: 'Could not read the generation status' }) }
})

// Teacher wizard calls this when it opens: "Gemini ready (model)" or exactly what is wrong.
router.get('/ai-check', authorize('teacher'), async (req, res) => {
  try {
    const { checkGemini, geminiConfigured } = await import('../services/geminiQuiz.js')
    const { checkMiniMax, minimaxConfigured } = await import('../services/minimaxQuiz.js')
    const providers = []
    if (minimaxConfigured()) providers.push({ id: 'minimax', name: 'MiniMax', ...(await checkMiniMax()) })
    if (geminiConfigured()) providers.push({ id: 'google', name: 'Gemini', ...(await checkGemini()) })
    const { isConfigured, PROVIDER_NAMES } = await import('../services/aiProviders.js')
    for (const id of ['sarvam', 'openai', 'anthropic']) if (isConfigured(id)) providers.push({ id, name: PROVIDER_NAMES[id], configured: true, ok: true, message: `${PROVIDER_NAMES[id]} key found (backup)` })
    if (!providers.length) return res.json({ configured: false, ok: false, providers, message: 'No AI key found. Add SARVAM_API_KEY, MINIMAX_API_KEY, GOOGLE_API_KEY (Gemini), OPENAI_API_KEY or ANTHROPIC_API_KEY to backend/.env and restart the backend.' })
    const good = providers.find(p => p.ok)
    res.json({ configured: true, ok: !!good, providers, message: (good || providers[0]).message })
  } catch (e) { res.json({ configured: false, ok: false, providers: [], message: 'Could not check the AI: ' + (e?.message || 'unknown error') }) }
})

// ---- live monitor for the teacher ----
const statusCache = new Map() // setId -> { at, perQuestion }
router.get('/:id/status', authorize('teacher'), async (req, res) => {
  try {
    const svc = await getOneGoService()
    const found = svc && await svc.getById(req.params.id)
    if (!found) return notFound(res)
    const Room = (await import('../models/Room.js')).default
    const own = checkRoomOwnership(await Room.findById(found.meta.roomId), req.user._id)
    if (!own.ok) return res.status(own.status).json({ error: own.error })
    const meta = await closeIfDue(req.app, svc, found.meta)
    const now = Date.now()
    const reached = await svc.getProgress(meta)

    let c = statusCache.get(meta.setId)
    if (!c || now - c.at > 2500) {
      const mongoose = (await import('mongoose')).default
      const Response = (await import('../models/Response.js')).default
      const RoomMember = (await import('../models/RoomMember.js')).default
      const rows = await Response.aggregate([
        { $match: { roomId: new mongoose.Types.ObjectId(meta.roomId), questionId: { $in: meta.questionIds.map(id => new mongoose.Types.ObjectId(id)) } } },
        { $group: { _id: '$questionId', answered: { $sum: 1 }, correct: { $sum: { $cond: ['$isCorrect', 1, 0] } } } }
      ])
      const by = new Map(rows.map(r => [String(r._id), r]))
      const students = await RoomMember.countDocuments({ roomId: meta.roomId })
      c = { at: now, students, perQuestion: found.payload.questions.map((q, i) => ({ number: i + 1, questionId: String(q._id), text: q.question, answered: by.get(String(q._id))?.answered || 0, correct: by.get(String(q._id))?.correct || 0 })) }
      if (statusCache.size > 200) statusCache.clear()
      statusCache.set(meta.setId, c)
    }
    res.json({
      serverTime: now,
      set: { setId: meta.setId, questionCount: meta.questionIds.length, perQuestionSec: meta.perQuestionSec, startAt: meta.startAt, closeAt: meta.closeAt, closedAt: meta.closedAt, phase: phaseOf(meta, now, svc.config) },
      students: c.students, reached, joinedAfterStart: await svc.getLate(meta), perQuestion: c.perQuestion,
      totalResponses: c.perQuestion.reduce((a, q) => a + q.answered, 0)
    })
  } catch (e) { console.error('[one-go] status failed:', e); res.status(500).json({ error: 'Failed to load status' }) }
})

// ---- student progress (tiny, token-checked, no database access) ----
router.post('/:id/progress', authorize('student'), async (req, res) => {
  try {
    const svc = await getOneGoService()
    const found = svc && await svc.getById(req.params.id)
    if (!found) return notFound(res)
    if (!svc.verify(String(req.user._id), req.body?.token, found.meta)) return res.status(403).json({ error: 'bad_token' })
    const r = await svc.reportProgress(found.meta, String(req.user._id), req.body?.phase)
    if (!r.ok) return res.status(400).json({ error: r.reason })
    res.json({ success: true })
  } catch (e) { console.error('[one-go] progress failed:', e); res.status(500).json({ error: 'Failed to record progress' }) }
})

async function storedIds(studentId, meta) {
  const Response = (await import('../models/Response.js')).default
  const rows = await Response.find({ roomId: meta.roomId, studentId, questionId: mongoose.trusted({ $in: meta.questionIds }) }).select('questionId').lean()
  return rows.map(r => String(r.questionId))
}

// Every student fetches the set at the same moment the teacher sends it. Room and membership lookups are
// remembered for a short time so 500 students do not mean 1000 database reads in one second.
const roomMemo = new Map()   // roomId -> { room, exp }
const memberMemo = new Map() // roomId:studentId -> exp
async function cachedRoom(Room, roomId) {
  const hit = roomMemo.get(String(roomId)); if (hit && hit.exp > Date.now()) return hit.room
  const room = await Room.findById(roomId).select('teacher endedAt').lean()
  if (roomMemo.size > 500) roomMemo.clear()
  if (room) roomMemo.set(String(roomId), { room, exp: Date.now() + 30000 })
  return room
}
async function cachedMember(RoomMember, roomId, studentId) {
  const key = `${roomId}:${studentId}`, hit = memberMemo.get(key)
  if (hit && hit > Date.now()) return true
  const m = await RoomMember.findOne({ roomId, studentId }).select('_id').lean()
  if (m) { if (memberMemo.size > 5000) memberMemo.clear(); memberMemo.set(key, Date.now() + 60000) }
  return !!m
}

router.get('/current', async (req, res) => {
  try {
    const { roomId } = req.query
    if (!roomId) return res.status(400).json({ error: 'roomId required' })
    const svc = await getOneGoService()
    if (!svc) return notFound(res)
    const Room = (await import('../models/Room.js')).default
    const RoomMember = (await import('../models/RoomMember.js')).default
    const room = await cachedRoom(Room, roomId)
    if (!room) return notFound(res)
    if (req.user.role === 'teacher') { const own = checkRoomOwnership(room, req.user._id); if (!own.ok) return res.status(own.status).json({ error: own.error }) }
    else if (!(await cachedMember(RoomMember, roomId, req.user._id))) return res.status(403).json({ error: 'You have not joined this room' })
    const found = await svc.getByRoom(roomId)
    const serverTime = Date.now()
    res.set('Cache-Control', 'no-store') // the body carries the server's time: it must never be replayed from a cache
    res.set('X-Server-Time', String(serverTime))
    res.set('Access-Control-Expose-Headers', 'X-Server-Time, ETag')
    if (!found) return res.json({ serverTime, set: null })
    const meta = await closeIfDue(req.app, svc, found.meta)
    const seen = req.user.role === 'student' && isOpen(meta, serverTime) ? await svc.noteSeen(meta, String(req.user._id)) : { skip: false, joinedAt: null }
    const skip = seen.skip
    const mine = req.user.role === 'student' ? await storedIds(req.user._id, meta) : []
    // ETag covers the set AND this student's stored answers, so a 304 never hides a change
    const etag = etagOf(meta).slice(0, -1) + `-${mine.length}${skip ? 's' : ''}"`
    res.set('ETag', etag)
    if (req.headers['if-none-match'] === etag) return res.status(304).end()
    if (skip) return res.json({ serverTime, set: { setId: meta.setId, phase: phaseOf(meta, serverTime, svc.config), skip: true } }) // too late: no poll, the student stays in the live session
    res.json({ serverTime, set: { ...meta, joinedAt: seen.joinedAt, phase: phaseOf(meta, serverTime, svc.config), questions: found.payload.questions, answeredQuestionIds: mine,
      ...(req.user.role === 'student' ? { token: svc.sign(String(req.user._id), meta) } : {}) } })
  } catch (e) { console.error('[one-go] current failed:', e); res.status(500).json({ error: 'Failed to load the set' }) }
})

// ---- POST /api/responses/batch — Final Submit ----
export const batchRouter = express.Router()
batchRouter.use(flagGate)
batchRouter.use(authenticate)

batchRouter.post('/', authorize('student'), async (req, res) => {
  try {
    const { setId, token, answers } = req.body || {}
    const svc = await getOneGoService()
    const found = svc && setId ? await svc.getById(String(setId)) : null
    if (!found) return res.status(404).json({ error: 'set_not_found' })
    const { meta, payload } = found
    const RoomMember = (await import('../models/RoomMember.js')).default
    const studentId = req.user._id
    if (!(await RoomMember.findOne({ roomId: meta.roomId, studentId }).select('_id').lean())) return res.status(403).json({ error: 'You have not joined this room' })
    const v = svc.validate({ meta, payload, studentId: String(studentId), token, answers, nowMs: Date.now() })
    if (!v.ok) return res.status(v.status).json({ error: v.reason })

    const Question = (await import('../models/Question.js')).default
    const Response = (await import('../models/Response.js')).default
    const qs = await loadQuestions(Question, meta.questionIds)
    const queue = isEnabled('answerQueue', { roomId: meta.roomId }) ? await getAnswerQueue() : null
    if (queue) {
      const bp = await queue.checkBackpressure()
      if (!bp.ok) { res.set('Retry-After', String(bp.retryAfterSec)); return res.status(503).json({ error: 'busy', retryAfterSec: bp.retryAfterSec }) }
    }
    const results = [], docs = []
    for (const it of v.items) {
      const q = qs.get(it.questionId)
      if (it.status === 'rejected' || !q) { results.push({ questionId: it.questionId, status: 'rejected', reason: it.reason || 'wrong_question' }); continue }
      // elapsedMs is client-supplied: same trust level as the legacy route (out of range = slowest)
      const { isCorrect, respTime, points } = scoreAnswer({ question: q, selectedOptions: it.selectedOptions, responseTime: Number(it.elapsedMs) / 1000, timeToAnswer: meta.perQuestionSec })
      docs.push({ it, doc: { roomId: meta.roomId, questionId: it.questionId, studentId, selectedOption: it.selectedOptions[0], selectedOptions: it.selectedOptions, isCorrect, responseTime: respTime, points } })
    }
    let storedAny = false
    for (const { it, doc } of docs) {
      if (queue) { try { await queue.enqueue(doc); results.push({ questionId: it.questionId, status: 'queued' }); storedAny = true; continue } catch { /* direct save below */ } }
      try { await new Response(doc).save(); results.push({ questionId: it.questionId, status: 'stored' }); storedAny = true }
      catch (e) {
        if (e.code === 11000) results.push({ questionId: it.questionId, status: 'duplicate' }) // first answer wins
        else { console.error('[one-go] save failed:', e?.message); results.push({ questionId: it.questionId, status: 'rejected', reason: 'server_error' }) }
      }
    }
    if (storedAny) req.app.get('liveUpdates')?.scheduleCounts(meta.roomId)
    res.status(202).json({ results })
  } catch (e) { console.error('[one-go] submit failed:', e); res.status(500).json({ error: 'Failed to save answers' }) }
})

export default router
