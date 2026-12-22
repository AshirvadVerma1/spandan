import React from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import PollOverview from '../components/PollOverview'
import { countsFromSettings } from '../lib/typeCounts'

const q = (type, i) => ({ type, question: `Q ${type} ${i}`, options: [] })
const counts = (questionsPerSegment, MCQ, TF, MSQ) => countsFromSettings({ questionsPerSegment, questionTypeMix: { MCQ, TF, MSQ } })

describe('countsFromSettings', () => {
  it('splits Questions / Segment by the percentages', () => {
    expect(counts(10, 50, 50, 0)).toEqual({ MCQ: 5, TF: 5, MSQ: 0 })
    expect(counts(10, 50, 30, 20)).toEqual({ MCQ: 5, TF: 3, MSQ: 2 })
  })
  it('always adds up to the total', () => {
    for (let n = 1; n <= 10; n++) { const c = counts(n, 40, 40, 40); expect(c.MCQ + c.TF + c.MSQ).toBe(n) }
  })
})

describe('PollOverview', () => {
  it('shows the mix and the questions, and launches in one tap', () => {
    const onLaunch = jest.fn()
    render(<PollOverview questions={[q('MCQ', 1), q('TF', 2), q('TF', 3)]} onLaunch={onLaunch} onClose={() => {}} />)
    expect(screen.getByText('Q TF 2')).toBeTruthy()
    fireEvent.click(screen.getByText('Launch poll'))
    expect(onLaunch).toHaveBeenCalled()
  })
})

import { initState, tick, answer, currentId } from '../lib/oneGoMachine'
describe('time away counts against the poll', () => {
  const set = { setId: 's', questionIds: ['q1', 'q2', 'q3', 'q4', 'q5', 'q6', 'q7', 'q8', 'q9', 'q10'], startAt: 0, closeAt: 1e9, perQuestionSec: 30, strict: true }
  it('10 questions, Q1 answered, away 90 s: the student returns to Q5', () => {
    let s = initState(set, 0)
    s = answer(set, s, [0], 5000)                // Q1 done at 5 s, Q2 opens
    expect(currentId(s)).toBe('q2')
    s = tick(set, s, 5000 + 90000)               // back after 90 s
    expect(currentId(s)).toBe('q5')              // Q2, Q3, Q4 ran out while away
    expect(s.answers.q1).toBeTruthy()            // nothing restarted, Q1 is kept
  })
})

describe('coming back', () => {
  const set = { setId: 's', questionIds: ['q1', 'q2', 'q3', 'q4', 'q5'], startAt: 0, closeAt: 1e9, perQuestionSec: 30, strict: true }
  it('with nothing saved on the device, the clock still counts from the first open', () => {
    const s = initState({ ...set, joinedAt: 1000 }, 1000 + 70000)  // opened at 1 s, back at 71 s
    expect(currentId(s)).toBe('q3')                                // 70 s = Q1 and Q2 gone, Q3 is open
  })
  it('a first visit still gets the full 30 s', () => {
    const s = initState({ ...set, joinedAt: 5000 }, 5000)
    expect(currentId(s)).toBe('q1')
    expect(s.deadline).toBe(35000)
  })
})

import { secondsLeft } from '../lib/oneGoMachine'
test('a question never shows more than its own 30 s', () => {
  const set = { setId: 's', questionIds: ['q1', 'q2'], startAt: 0, closeAt: 1e9, perQuestionSec: 30, strict: true }
  const stale = { ...initState(set, 1000), deadline: 1000 + 98000 }   // e.g. a saved state with 98 s left
  expect(secondsLeft(tick(set, stale, 1000), 1000)).toBe(30)
})
