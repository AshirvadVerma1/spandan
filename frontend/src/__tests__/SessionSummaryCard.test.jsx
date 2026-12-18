import React from 'react'
import { render, screen } from '@testing-library/react'
import SessionSummaryCard from '../components/SessionSummaryCard'

const item = (n, correctRate) => ({ id: 'q' + n, n, label: 'Q' + n, correctRate, responses: 10 })
const full = {
  strengths: [item(1, 88), item(2, 82)], struggles: [item(3, 21), item(4, 32)], hardestQuestion: item(3, 21),
  participationHealth: { level: 'high', rate: 90, message: 'High participation.' },
  recommendation: 'Review weak questions before introducing new material.'
}

describe('SessionSummaryCard', () => {
  it('renders the four sections with the spec example', () => {
    render(<SessionSummaryCard summary={full} isMobile={false} />)
    expect(screen.getByRole('heading', { name: 'Classroom Copilot' })).toBeInTheDocument()
    for (const h of ['Students understood', 'Students struggled', 'Most difficult question', 'Recommendation']) expect(screen.getByRole('heading', { name: h })).toBeInTheDocument()
    for (const t of ['Q1 (88%)', 'Q2 (82%)', 'Q3 (21%)', 'Q4 (32%)']) expect(screen.getByText(t)).toBeInTheDocument()
    expect(screen.getByText('Q3 · 21% correct')).toBeInTheDocument()
    expect(screen.getByText('Review weak questions before introducing new material.')).toBeInTheDocument()
    expect(screen.getByText(/High participation\./)).toBeInTheDocument()
  })

  it('shows friendly empty states', () => {
    render(<SessionSummaryCard summary={{ strengths: [], struggles: [], hardestQuestion: null, participationHealth: null, recommendation: '' }} />)
    expect(screen.getByText('No question reached 75% correct.')).toBeInTheDocument()
    expect(screen.getByText('No question was at or below 40% correct.')).toBeInTheDocument()
    expect(screen.getByText('Not enough answers yet.')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Recommendation' })).toBeNull()
  })

  it('renders nothing without a summary', () => {
    const { container } = render(<SessionSummaryCard summary={undefined} />)
    expect(container).toBeEmptyDOMElement()
  })
})
