import { buildSessionSummary } from '../services/sessionSummaryService.js'

const q = (n, correctRate, responses = 10) => ({ id: 'q' + n, n, correctRate, responses })
const ins = (rates, participationRate = 90, responders = 10) => ({ questions: rates.map((r, i) => q(i + 1, r)), totals: { participationRate, responders } })

describe('buildSessionSummary', () => {
  it('classifies strong / weak questions and names the hardest (the spec example)', () => {
    const s = buildSessionSummary(ins([88, 82, 21, 32]))
    expect(s.strengths.map((x) => `${x.label} ${x.correctRate}`)).toEqual(['Q1 88', 'Q2 82'])
    expect(s.struggles.map((x) => `${x.label} ${x.correctRate}`)).toEqual(['Q3 21', 'Q4 32'])
    expect(s.hardestQuestion).toMatchObject({ id: 'q3', n: 3, label: 'Q3', correctRate: 21 })
    expect(s.recommendation).toBe('Review weak questions before introducing new material.')
  })

  it('uses the inclusive thresholds: 75 is strong, 40 is weak, 41–74 is neither', () => {
    const s = buildSessionSummary(ins([75, 74, 41, 40]))
    expect(s.strengths.map((x) => x.n)).toEqual([1])
    expect(s.struggles.map((x) => x.n)).toEqual([4])
  })

  it('participation: >=80 high, <50 low, in between says nothing', () => {
    expect(buildSessionSummary(ins([60], 80)).participationHealth).toMatchObject({ level: 'high', message: 'High participation.' })
    expect(buildSessionSummary(ins([60], 49)).participationHealth).toMatchObject({ level: 'low', message: 'Low participation.' })
    expect(buildSessionSummary(ins([60], 65)).participationHealth).toMatchObject({ level: 'moderate', message: '' })
    expect(buildSessionSummary({ questions: [], totals: { participationRate: null } }).participationHealth).toBeNull()
  })

  it('recommendation priority: 2+ weak, then low participation, then no weak, then a single weak', () => {
    expect(buildSessionSummary(ins([10, 20], 10)).recommendation).toBe('Review weak questions before introducing new material.')
    expect(buildSessionSummary(ins([90, 60], 30)).recommendation).toBe('Increase engagement before presenting a new topic.')
    expect(buildSessionSummary(ins([90, 60], 90)).recommendation).toBe('Class appears ready to continue.')
    expect(buildSessionSummary(ins([90, 20], 90)).recommendation).toBe('Review Q2 before moving to the next topic.')
  })

  it('skips unanswered questions (correctRate null) and ignores a 1-answer outlier for "hardest"', () => {
    const s = buildSessionSummary({ questions: [q(1, null, 0), q(2, 0, 1), q(3, 30, 9), q(4, 85, 9)], totals: { participationRate: 90, responders: 10 } })
    expect(s.struggles.map((x) => x.n)).toEqual([2, 3])   // the 1-answer 0% still counts as weak …
    expect(s.hardestQuestion.n).toBe(3)                    // … but is too thin a sample to be "the hardest"
  })

  it('never throws and never mutates its input', () => {
    for (const bad of [undefined, null, 5, 'x', {}, { questions: 'no', totals: null }, { questions: [null, undefined, {}] }]) {
      expect(() => buildSessionSummary(bad)).not.toThrow()
    }
    expect(buildSessionSummary(null)).toEqual({ strengths: [], struggles: [], hardestQuestion: null, participationHealth: null, recommendation: '' })
    const input = ins([88, 21]); const copy = JSON.parse(JSON.stringify(input))
    buildSessionSummary(input)
    expect(input).toEqual(copy)
  })
})
