// CONTRACT — pins today's scoring behaviour. These tests are kept forever: the legacy POST
// /api/responses and the block batch route both call services/scoring.js, so one set of golden
// examples proves both paths give the same points.
import { scoreAnswer, isAnswerCorrect } from '../../services/scoring.js'

const mcq = { type: 'MCQ', points: 100, timeToAnswer: 30, options: [{ isCorrect: false }, { isCorrect: true }, { isCorrect: false }] }
const msq = { type: 'MSQ', points: 100, timeToAnswer: 30, options: [{ isCorrect: true }, { isCorrect: false }, { isCorrect: true }] }

describe('scoring contract', () => {
  it('correct MCQ: full points at 0 s, linear decay, 10% floor', () => {
    expect(scoreAnswer({ question: mcq, selectedOptions: [1], responseTime: 0 }).points).toBe(100)
    expect(scoreAnswer({ question: mcq, selectedOptions: [1], responseTime: 15 }).points).toBe(50)
    expect(scoreAnswer({ question: mcq, selectedOptions: [1], responseTime: 30 }).points).toBe(10)
    expect(scoreAnswer({ question: mcq, selectedOptions: [1], responseTime: 27 }).points).toBe(10)
  })

  it('wrong answer scores 0', () => {
    const r = scoreAnswer({ question: mcq, selectedOptions: [0], responseTime: 1 })
    expect(r.isCorrect).toBe(false)
    expect(r.points).toBe(0)
  })

  it('forged or out-of-range time counts as the SLOWEST answer (never a bonus)', () => {
    for (const t of [-5, 31, NaN, undefined, 'abc', Infinity]) {
      const r = scoreAnswer({ question: mcq, selectedOptions: [1], responseTime: t })
      expect(r.respTime).toBe(30)
      expect(r.points).toBe(10)
    }
  })

  it('MSQ needs ALL correct and NO incorrect options', () => {
    expect(isAnswerCorrect(msq, [0, 2])).toBe(true)
    expect(isAnswerCorrect(msq, [0])).toBe(false)
    expect(isAnswerCorrect(msq, [0, 1, 2])).toBe(false)
  })

  it('defaults: 100 max points and 30 s when the question has none', () => {
    const q = { type: 'MCQ', options: [{ isCorrect: true }] }
    expect(scoreAnswer({ question: q, selectedOptions: [0], responseTime: 0 }).points).toBe(100)
  })

  it('timeToAnswer override (blocks) changes the decay window only', () => {
    expect(scoreAnswer({ question: mcq, selectedOptions: [1], responseTime: 10, timeToAnswer: 20 }).points).toBe(50)
    expect(scoreAnswer({ question: mcq, selectedOptions: [1], responseTime: 25, timeToAnswer: 20 }).respTime).toBe(20)
  })

  it('points never exceed the question maximum', () => {
    const q = { ...mcq, points: 7 }
    expect(scoreAnswer({ question: q, selectedOptions: [1], responseTime: 0 }).points).toBe(7)
  })
})
