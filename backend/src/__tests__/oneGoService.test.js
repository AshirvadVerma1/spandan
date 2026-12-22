import { createOneGoService, memoryClient, validateRelease, validateSubmit, signToken, verifyToken, sanitizeQuestion, phaseOf, oneGoConfig } from '../services/oneGoService.js'
import { fakeRedis } from './fakeRedis.js'

const SECRET = 'test-secret'
const Q = (i, type = 'MCQ') => ({ _id: 'q' + i, type, question: 'Q' + i, explanation: 'secret', points: 10, options: [{ text: 'a', isCorrect: true }, { text: 'b', isCorrect: false }, { text: 'c', isCorrect: false }] })
const questions = [1, 2, 3].map(i => Q(i))

async function released(now = { t: 1_000_000 }) {
  const client = fakeRedis()
  const svc = createOneGoService({ client, secret: SECRET, now: () => now.t })
  const set = await svc.release({ roomId: 'room1', teacherId: 't1', questions, perQuestionSec: 20, windowSec: 600, leadSec: 5 })
  return { client, svc, set, now }
}

describe('release rules', () => {
  it('lead time (start-together countdown) must be 0 to 30 s', () => {
    const cfg = oneGoConfig({})
    expect(validateRelease({ questionIds: ['a', 'b'], perQuestionSec: 20, windowSec: 80, leadSec: 31 }, cfg)).toContain('leadSec')
    expect(validateRelease({ questionIds: ['a', 'b'], perQuestionSec: 20, windowSec: 80, leadSec: 0 }, cfg)).toBeNull()
    expect(validateRelease({ questionIds: ['a', 'b'], perQuestionSec: 20, windowSec: 80 }, cfg)).toBeNull()
  })

  it('validates question count, time per question and window (strict: one pass; with retries: twice)', () => {
    const cfg = oneGoConfig({})
    expect(validateRelease({ questionIds: ['a'], perQuestionSec: 20, windowSec: 600 }, cfg)).toContain('2 to 300')
    expect(validateRelease({ questionIds: ['a', 'a'], perQuestionSec: 20, windowSec: 600 }, cfg)).toContain('unique')
    expect(validateRelease({ questionIds: ['a', 'b'], perQuestionSec: 2, windowSec: 600 }, cfg)).toContain('perQuestionSec')
    expect(validateRelease({ questionIds: ['a', 'b'], perQuestionSec: 20, windowSec: 39 }, cfg)).toContain('windowSec')
    expect(validateRelease({ questionIds: ['a', 'b'], perQuestionSec: 20, windowSec: 60 }, oneGoConfig({ ONE_GO_STRICT: '0' }))).toContain('windowSec')
    expect(validateRelease({ questionIds: ['a', 'b'], perQuestionSec: 20, windowSec: 80 }, cfg)).toBeNull()
  })

  it('the stored payload never contains the correct answers or the explanation', async () => {
    const s = JSON.stringify(sanitizeQuestion(Q(1)))
    expect(s).not.toContain('isCorrect'); expect(s).not.toContain('explanation')
    const { client } = await released()
    expect(JSON.stringify([...client.kv.values()])).not.toContain('isCorrect')
  })

  it('only one open set per room; a new one is allowed after it closed', async () => {
    const { svc, now } = await released()
    let err
    try { await svc.release({ roomId: 'room1', teacherId: 't1', questions, perQuestionSec: 20, windowSec: 600 }) } catch (e) { err = e }
    expect(err.code).toBe('one_go_active')
    now.t += 700_000
    expect((await svc.release({ roomId: 'room1', teacherId: 't1', questions, perQuestionSec: 20, windowSec: 600 })).meta.setId).toBeTruthy()
  })

  it('fetch by room and by id', async () => {
    const { svc, set } = await released()
    expect((await svc.getByRoom('room1')).meta.setId).toBe(set.meta.setId)
    expect((await svc.getById(set.meta.setId)).meta.roomId).toBe('room1')
    expect(await svc.getByRoom('other')).toBeNull()
  })
})

describe('token', () => {
  it('is bound to the student and the set, and survives a teacher End', async () => {
    const { svc, set, now } = await released()
    const tok = svc.sign('s1', set.meta)
    expect(verifyToken(SECRET, tok, 's1', set.meta)).toBe(true)
    expect(verifyToken(SECRET, tok, 's2', set.meta)).toBe(false)
    expect(verifyToken('other', tok, 's1', set.meta)).toBe(false)
    expect(verifyToken(SECRET, '', 's1', set.meta)).toBe(false)
    now.t += 10_000
    expect(verifyToken(SECRET, tok, 's1', await svc.end(set.meta))).toBe(true)
  })
})

describe('Final Submit validation', () => {
  const ans = (qid, sel = [0], ms = 5000) => ({ questionId: qid, selectedOptions: sel, elapsedMs: ms })
  const run = (ctx, answers, over = {}) => validateSubmit({ meta: ctx.set.meta, payload: ctx.set.payload, studentId: 's1', token: ctx.svc.sign('s1', ctx.set.meta), answers, nowMs: ctx.set.meta.createdAt + 60_000, secret: SECRET, ...over })

  it('accepts answers in ANY order (retry-round answers come last)', async () => {
    const r = run(await released(), [ans('q1'), ans('q3'), ans('q2')])
    expect(r.items.map(i => i.status)).toEqual(['accepted', 'accepted', 'accepted'])
  })

  it('a missed question is simply not in the batch', async () => {
    const r = run(await released(), [ans('q1'), ans('q3')])
    expect(r.ok).toBe(true); expect(r.items).toHaveLength(2)
  })

  it('a bad token rejects the whole request (403)', async () => {
    expect(run(await released(), [ans('q1')], { token: 'nope' })).toEqual({ ok: false, status: 403, reason: 'bad_token' })
  })

  it('accepted until closeAt + grace, not after', async () => {
    const ctx = await released()
    expect(run(ctx, [ans('q1')], { nowMs: ctx.set.meta.closeAt + 29_000 }).ok).toBe(true)
    expect(run(ctx, [ans('q1')], { nowMs: ctx.set.meta.closeAt + 31_000 }).reason).toBe('window_closed')
  })

  it('one bad answer does not fail the others', async () => {
    const r = run(await released(), [ans('q1'), ans('zzz'), ans('q2', [9]), ans('q1'), ans('q3')])
    expect(r.items.map(i => i.status + ':' + (i.reason || ''))).toEqual(['accepted:', 'rejected:wrong_question', 'rejected:bad_answer', 'rejected:duplicate_in_request', 'accepted:'])
  })

  it('an MCQ may not carry several options; an MSQ may', async () => {
    const ctx = await released()
    expect(run(ctx, [ans('q1', [0, 1])]).items[0].reason).toBe('bad_answer')
    ctx.set.payload.questions[0].type = 'MSQ'
    expect(run(ctx, [ans('q1', [0, 1])]).items[0].status).toBe('accepted')
  })

  it('empty or oversized requests are a 400', async () => {
    const ctx = await released()
    expect(run(ctx, []).status).toBe(400)
    expect(run(ctx, Array.from({ length: 301 }, () => ans('q1'))).status).toBe(400)
  })
})

describe('start together + live progress', () => {
  it('with a countdown everyone starts at startAt; the window counts from startAt', async () => {
    const { set } = await released()
    expect(set.meta.startAt).toBe(set.meta.createdAt + 5000)
    expect(set.meta.closeAt).toBe(set.meta.startAt + 600_000)
    expect(phaseOf(set.meta, set.meta.createdAt + 1000)).toBe('lobby')
    expect(phaseOf(set.meta, set.meta.startAt)).toBe('open')
  })

  it('default is immediate: students get the set right away, no countdown', async () => {
    const svc = createOneGoService({ client: fakeRedis(), secret: SECRET, now: () => 1_000_000 })
    const s = await svc.release({ roomId: 'r', teacherId: 't', questions, perQuestionSec: 20, windowSec: 600 })
    expect(s.meta.startAt).toBe(1_000_000)
    expect(phaseOf(s.meta, 1_000_000)).toBe('open')
  })

  it('lead 0 means start immediately', async () => {
    const client = fakeRedis()
    const svc = createOneGoService({ client, secret: SECRET, now: () => 1_000_000 })
    const s = await svc.release({ roomId: 'r', teacherId: 't', questions, perQuestionSec: 20, windowSec: 600, leadSec: 0 })
    expect(s.meta.startAt).toBe(1_000_000)
  })

  it('counts every phase a student passed exactly once, forward moves only', async () => {
    const { svc, set } = await released()
    await svc.reportProgress(set.meta, 's1', 'joined')
    await svc.reportProgress(set.meta, 's1', 'started')
    await svc.reportProgress(set.meta, 's1', 'started')     // repeat: ignored
    await svc.reportProgress(set.meta, 's1', 'joined')      // step back: ignored
    await svc.reportProgress(set.meta, 's2', 'main_end')    // jumped ahead: joined+started+main_end counted
    expect(await svc.getProgress(set.meta)).toEqual({ joined: 2, started: 2, main_end: 1, retry: 0, final: 0, submitted: 0 })
    await svc.reportProgress(set.meta, 's1', 'submitted')
    const p = await svc.getProgress(set.meta)
    expect(p.submitted).toBe(1); expect(p.final).toBe(1); expect(p.joined).toBe(2)
  })

  it('rejects an unknown phase', async () => {
    const { svc, set } = await released()
    expect((await svc.reportProgress(set.meta, 's1', 'hacked')).ok).toBe(false)
  })

  it('progress works on the in-memory client too', async () => {
    const svc = createOneGoService({ client: memoryClient(), secret: SECRET })
    const s = await svc.release({ roomId: 'r', teacherId: 't', questions, perQuestionSec: 20, windowSec: 600 })
    await svc.reportProgress(s.meta, 'a', 'started')
    expect((await svc.getProgress(s.meta)).started).toBe(1)
  })
})

describe('room busy memo (live launches never wait on Redis)', () => {
  it('is busy while a set is open, free after End, and answers from memory within 2 s', async () => {
    const client = fakeRedis(); const now = { t: 1_000_000 }
    const svc = createOneGoService({ client, secret: SECRET, now: () => now.t })
    expect(await svc.isRoomBusy('room1')).toBe(false)
    const s = await svc.release({ roomId: 'room1', teacherId: 't', questions, perQuestionSec: 20, windowSec: 600 })
    let reads = 0; const orig = client.get; client.get = async (k) => { reads++; return orig(k) }
    expect(await svc.isRoomBusy('room1')).toBe(true)
    expect(await svc.isRoomBusy('room1')).toBe(true)
    expect(reads).toBe(0) // served from memory
    await svc.end(s.meta)
    now.t += 5
    expect(await svc.isRoomBusy('room1')).toBe(false)
  })
})

describe('close', () => {
  it('only one caller wins the close (SET NX)', async () => {
    const { svc, set, now } = await released()
    now.t += 700_000
    expect(!!(await svc.claimClose(set.meta))).toBe(true)
    expect(await svc.claimClose(set.meta)).toBeNull()
  })

  it('nominal times keep insights working and are never in the future', async () => {
    const { svc, set, now } = await released()
    now.t += 700_000
    const nom = svc.nominalTimes(set.meta, now.t)
    expect(nom.every(n => n.closeAt.getTime() < now.t)).toBe(true)
    expect(nom[0].timeToAnswer).toBe(20)
    const early = svc.nominalTimes(set.meta, set.meta.createdAt + 5000)
    expect(early.every(n => n.closeAt.getTime() < set.meta.createdAt + 5000)).toBe(true)
  })

  it('phases', async () => {
    const { set } = await released()
    expect(phaseOf(set.meta, set.meta.createdAt)).toBe('lobby')
    expect(phaseOf(set.meta, set.meta.startAt)).toBe('open')
    expect(phaseOf(set.meta, set.meta.closeAt)).toBe('closing')
    expect(phaseOf(set.meta, set.meta.closeAt + 31_000)).toBe('closed')
  })
})

describe('in-memory client (no Redis)', () => {
  it('runs the whole flow and keys expire', async () => {
    const now = { t: 1_000_000 }
    const svc = createOneGoService({ client: memoryClient(() => now.t), secret: SECRET, now: () => now.t })
    const s = await svc.release({ roomId: 'room1', teacherId: 't1', questions, perQuestionSec: 20, windowSec: 600 })
    expect((await svc.getByRoom('room1')).meta.setId).toBe(s.meta.setId)
    now.t += 5_000_000
    expect(await svc.getByRoom('room1')).toBeNull()
  })
})

describe('students who arrive late', () => {
  it('counts a student after the start, and hides the poll after 60% of its time', async () => {
    let t = 1_000_000
    const svc = createOneGoService({ client: memoryClient(() => t), secret: 's', now: () => t })
    const { meta } = await svc.release({ roomId: 'r', teacherId: 't', questions: [{ _id: 'a' }, { _id: 'b' }], perQuestionSec: 30, windowSec: 70, leadSec: 0 })
    expect((await svc.noteSeen(meta, 'early')).skip).toBe(false)           // at the start: not late
    t += 20_000
    expect((await svc.noteSeen(meta, 'mid')).skip).toBe(false)             // 20 s of 60 s: poll shown, counted late
    t += 20_000
    expect((await svc.noteSeen(meta, 'late')).skip).toBe(true)             // 40 s of 60 s: past 60%, no poll
    expect((await svc.noteSeen(meta, 'late')).skip).toBe(true)             // the answer stays the same
    expect((await svc.noteSeen(meta, 'mid')).joinedAt).toBe(1_020_000) // the first-open time is remembered
    expect(await svc.getLate(meta)).toBe(2)
  })
})
