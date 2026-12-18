// PR-3 — the ONE scoring function, shared by the legacy POST /responses and the block batch route.
// Extracted verbatim from routes/responses.js so both paths give identical points (PR-1 scoring
// contract tests pin this). Do not change the formula without changing the contract tests.

export function isAnswerCorrect(question, selectedOptions) {
  if (question.type === 'MSQ') {
    // MSQ: ALL correct options must be selected AND NO incorrect options selected
    const correctIndices = question.options
      .map((opt, idx) => (opt.isCorrect ? idx : -1))
      .filter(idx => idx !== -1)
    const selectedSet = new Set(selectedOptions)
    const correctSet = new Set(correctIndices)
    const allCorrectSelected = correctIndices.every(idx => selectedSet.has(idx))
    const noIncorrectSelected = selectedOptions.every(idx => correctSet.has(idx))
    return allCorrectSelected && noIncorrectSelected
  }
  // MCQ/TF: single correct answer
  const selectedOptionData = question.options[selectedOptions[0]]
  return selectedOptionData?.isCorrect || false
}

// responseTime is client-supplied. A genuine value lies in [0, tta]; anything else (negative,
// NaN, > tta) is forged or untrusted and is treated as the slowest answer (respTime = tta, 10%
// floor for a correct answer). We never clamp a negative to 0 — that would award full points.
// `timeToAnswer` overrides the question's own value (blocks use the block's per-question time).
export function scoreAnswer({ question, selectedOptions, responseTime, timeToAnswer }) {
  const isCorrect = isAnswerCorrect(question, selectedOptions)
  const maxPoints = question.points || 100
  const tta = timeToAnswer || question.timeToAnswer || 30
  const raw = Number(responseTime)
  const respTime = (Number.isFinite(raw) && raw >= 0 && raw <= tta) ? raw : tta
  let points = 0
  if (isCorrect) {
    const timeRemaining = Math.max(0, tta - respTime)
    const factor = Math.max(0.1, timeRemaining / tta)
    points = Math.round(maxPoints * factor)
  }
  points = Math.max(0, Math.min(points, maxPoints))
  return { isCorrect, respTime, points }
}
