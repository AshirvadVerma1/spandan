// The MCQ / TF / MSQ boxes in Room Settings are exact question counts for each option.
export const MAX_PER_TYPE = 100
export const MAX_TOTAL = 300
const TYPES = ['MCQ', 'TF', 'MSQ']

export function countsFromSettings(settings = {}) {
  const raw = TYPES.map(t => Math.max(0, Math.floor(Number(settings.questionTypeMix?.[t]) || 0)))
  const sum = raw.reduce((a, b) => a + b, 0)
  const asObject = ([MCQ, TF, MSQ]) => ({ MCQ, TF, MSQ })
  // saved by the current Settings screen: "Questions / Segment" equals the sum. Old percentages add to 100.
  const legacy = sum === 100 && Number(settings.questionsPerSegment) !== 100
  if (sum >= 1 && !legacy) return asObject(raw.map(n => Math.min(n, MAX_PER_TYPE)))

  // Rooms saved earlier hold percentages (e.g. TF 100): convert them using "Questions / Segment".
  const total = Math.min(10, Math.max(1, Number(settings.questionsPerSegment) || 2))
  if (!sum) return { MCQ: 0, TF: total, MSQ: 0 }
  const exact = raw.map(w => (w * total) / sum)
  const counts = exact.map(Math.floor)
  const order = [0, 1, 2].sort((a, b) => (exact[b] - counts[b]) - (exact[a] - counts[a]))
  for (let i = 0, left = total - counts.reduce((a, b) => a + b, 0); i < left; i++) counts[order[i]]++
  return asObject(counts)
}
