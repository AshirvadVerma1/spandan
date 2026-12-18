// Classroom Copilot — rule-based, teacher-facing summary of the results page.
//
// Built ONLY from numbers computeInsights() already produces (per-question correctRate / responses,
// totals.participationRate / responders). Pure function: no DB access, no I/O, never throws, and it
// never mutates its input.
//
// Output: { strengths, struggles, hardestQuestion, participationHealth, recommendation }
//   strengths / struggles : [{ id, n, label, correctRate, responses }]  (launch order)
//   hardestQuestion       : the same shape, or null
//   participationHealth   : { level: 'high' | 'moderate' | 'low', rate, message } | null
//   recommendation        : string

export const STRONG_MIN = 75        // correctRate >= 75  → "Students understood"
export const WEAK_MAX = 40          // correctRate <= 40  → "Students struggled"
export const HIGH_PARTICIPATION = 80 // participationRate >= 80 → high
export const LOW_PARTICIPATION = 50  // participationRate <  50 → low

const isNum = (v) => typeof v === 'number' && Number.isFinite(v)

export function buildSessionSummary(insights) {
  const out = { strengths: [], struggles: [], hardestQuestion: null, participationHealth: null, recommendation: '' }
  if (!insights || typeof insights !== 'object') return out

  const totals = insights.totals || {}
  const rated = (Array.isArray(insights.questions) ? insights.questions : [])
    .filter((q) => q && isNum(q.correctRate)) // a question nobody answered has correctRate null → not classified
    .map((q) => ({ id: q.id ?? null, n: q.n ?? null, label: `Q${q.n ?? '?'}`, correctRate: q.correctRate, responses: q.responses ?? 0 }))

  out.strengths = rated.filter((q) => q.correctRate >= STRONG_MIN)
  out.struggles = rated.filter((q) => q.correctRate <= WEAK_MAX)

  // Hardest = lowest correctRate. Same minimum-sample rule as the page's "Hardest question" highlight
  // (RoomInsights), so the two never name different questions because of a 1-answer outlier.
  const minN = Math.max(3, Math.ceil((totals.responders || 0) * 0.2))
  const eligible = rated.filter((q) => q.responses >= Math.min(minN, Math.max(1, totals.responders || 0)))
  if (eligible.length) out.hardestQuestion = eligible.reduce((a, q) => (q.correctRate < a.correctRate ? q : a))

  if (isNum(totals.participationRate)) {
    const rate = totals.participationRate
    out.participationHealth = rate >= HIGH_PARTICIPATION ? { level: 'high', rate, message: 'High participation.' }
      : rate < LOW_PARTICIPATION ? { level: 'low', rate, message: 'Low participation.' }
      : { level: 'moderate', rate, message: '' }
  }

  // Recommendation, in the spec's priority order.
  if (out.struggles.length >= 2) out.recommendation = 'Review weak questions before introducing new material.'
  else if (out.participationHealth?.level === 'low') out.recommendation = 'Increase engagement before presenting a new topic.'
  else if (out.struggles.length === 0) out.recommendation = 'Class appears ready to continue.'
  else out.recommendation = `Review ${out.struggles[0].label} before moving to the next topic.` // exactly one weak question: the spec's three cases don't cover it
  return out
}
