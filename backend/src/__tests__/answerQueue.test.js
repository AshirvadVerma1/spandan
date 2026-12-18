import { createAnswerQueue, toEntry, toDoc, STREAM, DEAD, queueConfig } from '../services/answerQueue.js'
import { fakeRedis } from './fakeRedis.js'

const doc = (i, over = {}) => ({ roomId: 'r1', questionId: 'q1', studentId: 's' + i, selectedOption: 1, selectedOptions: [1], isCorrect: true, responseTime: 3.5, points: 90, ...over })
const silent = { error: () => {}, log: () => {} }

// A fake Response model: unique (room,question,student) like the real index, E11000-style bulk errors.
function fakeModel() {
  const rows = new Map()
  return {
    rows, calls: 0, failNext: false,
    async insertMany(docs) {
      this.calls++
      if (this.failNext) { this.failNext = false; throw new Error('mongo down') }
      const writeErrors = []
      docs.forEach((d, index) => {
        const key = `${d.roomId}:${d.questionId}:${d.studentId}`
        if (rows.has(key)) writeErrors.push({ index, code: 11000 }); else rows.set(key, d)
      })
      if (writeErrors.length) { const e = new Error('dup'); e.writeErrors = writeErrors; throw e }
    }
  }
}

describe('answer queue entries', () => {
  it('round-trips a doc through an entry', () => {
    const d = toDoc(toEntry(doc(1), 123))
    expect(d).toEqual({ roomId: 'r1', questionId: 'q1', studentId: 's1', selectedOption: 1, selectedOptions: [1], isCorrect: true, responseTime: 3.5, points: 90 })
  })
  it('malformed entries become null', () => {
    expect(toDoc({ roomId: 'r', questionId: 'q', studentId: 's', selectedOptions: 'nope' })).toBeNull()
    expect(toDoc({ roomId: 'r', questionId: 'q', studentId: 's', selectedOption: 'x', selectedOptions: '[1]', responseTime: '1', points: '1' })).toBeNull()
  })
})

describe('answer queue worker', () => {
  it('500 answers in -> 500 documents out, in few bulk inserts', async () => {
    const client = fakeRedis(), Model = fakeModel()
    const q = createAnswerQueue({ client, Model, config: queueConfig({}), log: silent })
    for (let i = 0; i < 500; i++) await q.enqueue(doc(i))
    expect(await client.xLen(STREAM)).toBe(500)
    let handled = 0, n
    while ((n = await q.drainOnce())) handled += n
    expect(handled).toBe(500)
    expect(Model.rows.size).toBe(500)
    expect(Model.calls).toBe(1) // batch size 500
    expect(await client.xLen(STREAM)).toBe(0)
  })

  it('points are stored exactly as computed (no re-scoring)', async () => {
    const client = fakeRedis(), Model = fakeModel()
    const q = createAnswerQueue({ client, Model, log: silent })
    await q.enqueue(doc(1, { points: 37, isCorrect: false }))
    await q.drainOnce()
    expect([...Model.rows.values()][0].points).toBe(37)
    expect([...Model.rows.values()][0].isCorrect).toBe(false)
  })

  it('duplicates are dropped by the unique index and still acknowledged', async () => {
    const client = fakeRedis(), Model = fakeModel()
    const q = createAnswerQueue({ client, Model, log: silent })
    await q.enqueue(doc(1)); await q.enqueue(doc(1, { selectedOptions: [2], selectedOption: 2, points: 1 }))
    await q.drainOnce()
    expect(Model.rows.size).toBe(1)
    expect([...Model.rows.values()][0].points).toBe(90) // first answer wins
    expect(await client.xLen(STREAM)).toBe(0)
  })

  it('a crashed worker loses nothing: pending entries are claimed after the idle time', async () => {
    const client = fakeRedis(), Model = fakeModel()
    const cfg = queueConfig({})
    const a = createAnswerQueue({ client, Model, config: cfg, log: silent })
    const b = createAnswerQueue({ client, Model, config: cfg, log: silent })
    for (let i = 0; i < 5; i++) await a.enqueue(doc(i))
    Model.failNext = true
    await a.drainOnce()               // read by A, insert failed -> stays pending (A "crashes")
    expect(Model.rows.size).toBe(0)
    expect(await b.drainOnce()).toBe(0) // not idle long enough yet
    client.clock.now += 31_000
    expect(await b.drainOnce()).toBe(5) // B claims them
    expect(Model.rows.size).toBe(5)
    expect(await client.xLen(STREAM)).toBe(0)
  })

  it('an entry that keeps failing goes to the dead-letter stream after max attempts', async () => {
    const client = fakeRedis()
    const Model = { async insertMany() { throw new Error('always fails') } }
    const cfg = { ...queueConfig({}), maxAttempts: 2 }
    const q = createAnswerQueue({ client, Model, config: cfg, log: silent })
    await q.enqueue(doc(1))
    await q.drainOnce()                                  // delivery 1
    for (let i = 0; i < 3; i++) { client.clock.now += 31_000; await q.drainOnce() }
    expect(await client.xLen(DEAD)).toBe(1)
    expect(await client.xLen(STREAM)).toBe(0)
  })

  it('malformed entries are dead-lettered, not retried forever', async () => {
    const client = fakeRedis(), Model = fakeModel()
    const q = createAnswerQueue({ client, Model, log: silent })
    await client.xAdd(STREAM, '*', { roomId: 'r1' })
    await q.drainOnce()
    expect(await client.xLen(DEAD)).toBe(1)
    expect(await client.xLen(STREAM)).toBe(0)
  })
})

describe('backpressure', () => {
  it('says busy (503 + Retry-After 2..5 s) above the high-water mark, recovers when it drains', async () => {
    const client = fakeRedis(), Model = fakeModel()
    let t = 0
    const q = createAnswerQueue({ client, Model, config: { ...queueConfig({}), highWater: 3 }, log: silent, now: () => t })
    for (let i = 0; i < 3; i++) await q.enqueue(doc(i))
    t += 2000
    const bp = await q.checkBackpressure()
    expect(bp.ok).toBe(false)
    expect(bp.retryAfterSec).toBeGreaterThan(1)
    expect(bp.retryAfterSec).toBeLessThan(6)
    await q.drainOnce()
    t += 2000
    expect((await q.checkBackpressure()).ok).toBe(true)
  })

  it('caches the depth for one second', async () => {
    const client = fakeRedis()
    let calls = 0; const orig = client.xLen; client.xLen = async (k) => { calls++; return orig(k) }
    let t = 5000
    const q = createAnswerQueue({ client, Model: fakeModel(), log: silent, now: () => t })
    await q.checkBackpressure(); await q.checkBackpressure()
    expect(calls).toBe(1)
    t += 1500; await q.checkBackpressure()
    expect(calls).toBe(2)
  })
})
