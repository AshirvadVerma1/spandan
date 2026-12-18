import React from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import QuestionSetChooser from '../components/QuestionSetChooser'
import { countsFromSettings } from '../lib/typeCounts'

const q = (type, i) => ({ type, question: `Q ${type} ${i}`, options: [] })
const counts = (questionsPerSegment, MCQ, TF, MSQ) => countsFromSettings({ questionsPerSegment, questionTypeMix: { MCQ, TF, MSQ } })

describe('countsFromSettings', () => {
  it('uses the boxes as exact counts', () => {
    expect(counts(2, 0, 10, 0)).toEqual({ MCQ: 0, TF: 10, MSQ: 0 })
    expect(counts(2, 3, 2, 1)).toEqual({ MCQ: 3, TF: 2, MSQ: 1 })
  })
  it('allows 100 of each type', () => {
    expect(counts(300, 100, 100, 100)).toEqual({ MCQ: 100, TF: 100, MSQ: 100 })
  })
  it('converts percentages saved by older rooms', () => {
    expect(counts(2, 0, 100, 0)).toEqual({ MCQ: 0, TF: 2, MSQ: 0 })
    expect(counts(10, 50, 30, 20)).toEqual({ MCQ: 5, TF: 3, MSQ: 2 })
  })
})

describe('QuestionSetChooser', () => {
  it('shows the two options and launches in one tap', () => {
    const onLaunch = jest.fn()
    render(<QuestionSetChooser sets={{ A: [q('MCQ', 1), q('TF', 2)], B: [q('TF', 3), q('TF', 4)] }} onLaunch={onLaunch} onClose={() => {}} />)
    expect(screen.getAllByText('True / False')).toHaveLength(2)
    fireEvent.click(screen.getByText('Launch Option B'))
    expect(onLaunch).toHaveBeenCalledWith('B')
  })
})
