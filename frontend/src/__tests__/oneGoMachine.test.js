import { initState, tick, answer, skip, startRetry, toFinal, summary, finalAnswers, shouldAutoSubmit, markSubmitting, markSubmitFailed, markSubmitted, currentId, secondsLeft } from '../lib/oneGoMachine.js'

const set = { setId: 'g1', questionIds: ['q1', 'q2', 'q3', 'q4', 'q5'], perQuestionSec: 20, closeAt: 1_000_000 }
const T0 = 100_000

describe('start-together lobby', () => {
  const lobbySet = { ...set, startAt: T0 + 5_000 }
  it('waits in the lobby, then every device opens Q1 at startAt', () => {
    let s = initState(lobbySet, T0)
    expect(s.phase).toBe('lobby')
    expect(tick(lobbySet, s, T0 + 4_999).phase).toBe('lobby')
    s = tick(lobbySet, s, T0 + 5_100)
    expect(s.phase).toBe('main'); expect(currentId(s)).toBe('q1')
    expect(s.deadline).toBe(T0 + 5_000 + 20_000) // measured from startAt, not from when this device ticked
  })
  it('a device that wakes up late starts from now', () => {
    const s = tick(lobbySet, initState(lobbySet, T0), T0 + 60_000)
    expect(s.deadline).toBe(T0 + 60_000 + 20_000)
  })
  it('joining after startAt skips the lobby', () => {
    expect(initState(lobbySet, T0 + 9_000).phase).toBe('main')
  })
})

describe('One Go state machine', () => {
  it('starts in the MAIN round with Q1 open and an absolute deadline', () => {
    const s = initState(set, T0)
    expect(s.phase).toBe('main'); expect(currentId(s)).toBe('q1'); expect(s.deadline).toBe(T0 + 20_000)
    expect(secondsLeft(s, T0)).toBe(20)
  })

  it('the flow from the brief: Q1 ok, Q2 missed, Q3 ok, Q4 missed, Q5 ok -> Main Quiz End -> Retry Q2 Q4 -> Final Submit', () => {
    let s = initState(set, T0)
    s = answer(set, s, [1], T0 + 5_000)                 // Q1 answered
    s = tick(set, s, T0 + 5_000 + 20_000)               // Q2 time ends -> missed
    expect(currentId(s)).toBe('q3')
    s = answer(set, s, [0], T0 + 26_000)                // Q3 answered
    s = skip(set, s, T0 + 27_000)                       // Q4 skipped -> missed
    s = answer(set, s, [0], T0 + 30_000)                // Q5 answered
    expect(s.phase).toBe('main_end')
    expect(s.missed).toEqual(['q2', 'q4'])
    expect(summary(set, s).map(x => `Q${x.n} ${x.status}`)).toEqual(['Q1 answered', 'Q2 missed', 'Q3 answered', 'Q4 missed', 'Q5 answered'])
    s = startRetry(set, s, T0 + 31_000)
    expect(s.phase).toBe('retry'); expect(s.order).toEqual(['q2', 'q4']); expect(currentId(s)).toBe('q2')
    s = answer(set, s, [0], T0 + 35_000)                // Q2 now answered
    s = tick(set, s, T0 + 35_000 + 20_000)              // Q4 missed again
    expect(s.phase).toBe('final')
    expect(summary(set, s).map(x => x.status)).toEqual(['answered', 'answered', 'answered', 'missed', 'answered'])
    expect(finalAnswers(s).map(a => a.questionId).sort()).toEqual(['q1', 'q2', 'q3', 'q5'])
  })

  it('no missed question: Main End goes straight to Final, there is nothing to retry', () => {
    let s = initState(set, T0)
    for (let i = 0; i < 5; i++) s = answer(set, s, [0], T0 + 1000 * (i + 1))
    expect(s.phase).toBe('main_end'); expect(s.missed).toEqual([])
    expect(startRetry(set, s, T0 + 9_000).phase).toBe('main_end')
    expect(toFinal(s).phase).toBe('final')
  })

  it('only ONE retry round', () => {
    let s = initState(set, T0)
    s = skip(set, s, T0 + 1000)
    for (let i = 0; i < 4; i++) s = answer(set, s, [0], T0 + 2000 + i)
    s = startRetry(set, s, T0 + 9_000)
    s = skip(set, s, T0 + 10_000)
    expect(s.phase).toBe('final')
    expect(startRetry(set, s, T0 + 11_000).phase).toBe('final')
  })

  it('a question can never be answered twice and the timer is not reset by a refresh', () => {
    let s = initState(set, T0)
    s = answer(set, s, [0], T0 + 2_000)
    expect(answer(set, { ...s, idx: 0 }, [1], T0 + 3_000)).toEqual({ ...s, idx: 0 })
    const restored = JSON.parse(JSON.stringify(s))
    expect(secondsLeft(restored, T0 + 12_000)).toBe(10)
  })

  it('a sleeping tab catches up question by question', () => {
    let s = initState(set, T0)
    s = tick(set, s, T0 + 45_000)
    expect(currentId(s)).toBe('q3')
  })

  it('answer time is measured from when the question opened', () => {
    let s = initState(set, T0)
    s = answer(set, s, [0], T0 + 7_000)
    expect(s.answers.q1.elapsedMs).toBe(7_000)
  })

  it('stops at closeAt and moves to FINAL so the student can still submit', () => {
    let s = initState({ ...set, closeAt: T0 + 30_000 }, T0)
    s = answer({ ...set, closeAt: T0 + 30_000 }, s, [0], T0 + 5_000)
    s = tick({ ...set, closeAt: T0 + 30_000 }, s, T0 + 30_000)
    expect(s.phase).toBe('final')
  })

  it('auto-submit near closeAt only when there is something to send', () => {
    let s = initState(set, T0)
    expect(shouldAutoSubmit(set, s, set.closeAt - 5000)).toBe(false)
    s = answer(set, s, [0], T0 + 1000)
    expect(shouldAutoSubmit(set, s, set.closeAt - 1_000)).toBe(false)   // the last question keeps its full time
    expect(shouldAutoSubmit(set, s, set.closeAt)).toBe(true)
    expect(shouldAutoSubmit(set, markSubmitting({ ...s, phase: 'final' }), set.closeAt)).toBe(false)
  })

  it('a failed Final Submit goes back to FINAL with every answer kept', () => {
    let s = initState(set, T0)
    s = answer(set, s, [0], T0 + 1000)
    s = { ...s, phase: 'final' }
    const sending = markSubmitting(s)
    expect(sending.phase).toBe('submitting')
    const back = markSubmitFailed(sending)
    expect(back.phase).toBe('final'); expect(Object.keys(back.answers)).toEqual(['q1'])
    expect(markSubmitted(sending).phase).toBe('submitted')
  })

  it('questions the server already stored are not asked again', () => {
    const s = initState({ ...set, answeredQuestionIds: ['q1', 'q2'] }, T0)
    expect(s.order).toEqual(['q3', 'q4', 'q5'])
    expect(initState({ ...set, answeredQuestionIds: set.questionIds }, T0).phase).toBe('submitted')
  })
})

describe('strict set (One Go: no skip, no retry round)', () => {
  const strict = { ...set, strict: true }
  it('Skip does nothing', () => {
    const s = initState(strict, T0)
    expect(skip(strict, s, T0 + 1000)).toBe(s)
  })
  it('an unanswered question (timer ran out) is missed and the round goes straight to final: no Main End / Retry', () => {
    let s = initState(strict, T0)
    s = answer(strict, s, [0], T0 + 1000)            // Q1 answered
    s = tick(strict, s, T0 + 1000 + 20_000 * 4 + 500) // Q2..Q5 expire with no answer
    expect(s.phase).toBe('final')
    expect(s.missed).toEqual(['q2', 'q3', 'q4', 'q5'])
    expect(startRetry(strict, s, T0)).toBe(s)
  })
  it('a normal (non-strict) set still has skip + retry', () => {
    let s = initState(set, T0)
    s = skip(set, s, T0 + 1000)
    expect(s.idx).toBe(1)
  })
})
