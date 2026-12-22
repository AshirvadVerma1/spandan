// Room Settings: "Questions / Segment" is the total; the MCQ / TF / MSQ percentages split it.
const TYPES = ['MCQ', 'TF', 'MSQ']

export function countsFromSettings(settings = {}) {
  const total = Math.min(10, Math.max(1, Number(settings.questionsPerSegment) || 2))
  let weights = TYPES.map(t => Math.max(0, Number(settings.questionTypeMix?.[t]) || 0))
  if (!weights.some(Boolean)) weights = [0, 100, 0] // nothing set: all True/False, the app default
  const sum = weights.reduce((a, b) => a + b, 0)
  const exact = weights.map(w => (w * total) / sum)
  const counts = exact.map(Math.floor)
  const order = [0, 1, 2].sort((a, b) => (exact[b] - counts[b]) - (exact[a] - counts[a]) || weights[b] - weights[a])
  for (let i = 0, left = total - counts.reduce((a, b) => a + b, 0); i < left; i++) counts[order[i]]++
  return { MCQ: counts[0], TF: counts[1], MSQ: counts[2] }
}
