// Token-lean question generation: Type A + Type B with a teacher-chosen mix of True/False, MCQ and MSQ.
//   * a short prompt (the old one was ~1,500 tokens before the transcript even started)
//   * a compact answer format (short keys, options are plain strings, correct answers are indexes), roughly a
//     third of the output tokens of the verbose { text, isCorrect } format
//   * ONE call returns both sets; the transcript is trimmed; identical requests are answered from a small cache
import { createHash } from 'node:crypto'

export const MAX_PER_SET = 10 // same limit as "Questions / Segment" in Room Settings
const KINDS = ['TF', 'MCQ', 'MSQ']

// {TF, MCQ, MSQ} -> whole numbers, total between 1 and MAX_PER_SET (trimmed from the end if too many).
export function normalizeCounts(raw, max = MAX_PER_SET) {
  const c = {}
  let left = max
  for (const k of KINDS) { const n = Math.max(0, Math.floor(Number(raw?.[k]) || 0)); c[k] = Math.min(n, left); left -= c[k] }
  if (c.TF + c.MCQ + c.MSQ === 0) c.MCQ = 1
  return c
}
export const totalOf = (c) => c.TF + c.MCQ + c.MSQ

// the transcript is what costs input tokens: squash whitespace, keep the most recent part
export function trimTranscript(t, max = Number(process.env.MAX_TRANSCRIPT_CHARS) || 6000) {
  const s = String(t || '').replace(/\s+/g, ' ').trim()
  return s.length > max ? s.slice(-max) : s
}

export function buildCompactPrompt(transcript, counts, difficulty = 'medium', sets = 2) {
  const mix = KINDS.filter(k => counts[k]).map(k => `${counts[k]} ${k}`).join(', ')
  return `Write quiz questions using ONLY the content below. No outside facts.
CONTENT:
${transcript}

Return ${sets === 2 ? 'TWO different sets, "A" and "B", with no repeated question or idea between them' : 'one set "A"'}. Each set has exactly ${mix}.
Difficulty: ${String(difficulty).toLowerCase()}. Test understanding and inference, not recall. One sentence each, answerable in 15 seconds. Wrong options must be plausible misconceptions.
Never use the words transcript, source, passage, text, speaker, audio or recording.
TF: statement + "a" (true/false); about half true, half false. MCQ: 4 options "o", one correct index in "c". MSQ: 4-5 options "o", 2 or more correct indexes in "c". "e" = why, max 12 words.
JSON only, no markdown:
{"A":[{"t":"MCQ","q":"...","o":["..","..","..",".."],"c":[1],"e":".."},{"t":"TF","q":"...","a":true,"e":".."},{"t":"MSQ","q":"...","o":["..","..","..",".."],"c":[0,2],"e":".."}],"B":[...]}`
}

// A generous output cap (a runaway answer cannot burn tokens), scaled to what was asked for.
export function outputCap(counts, sets = 2) {
  const need = 200 + sets * (counts.TF * 55 + counts.MCQ * 95 + counts.MSQ * 105)
  return Math.round(need * 1.6)
}

const toQuestion = (q, label, i) => {
  const type = String(q?.t || q?.type || '').toUpperCase()
  const text = String(q?.q || q?.question || '').trim()
  if (!text) return null
  const base = { id: `q_${Date.now()}_${label}${i}`, type, question: text, explanation: String(q?.e || q?.explanation || '').trim(), segmentIndex: 0, createdAt: new Date().toISOString(), setLabel: label }
  if (type === 'TF') {
    const a = q.a ?? q.answer
    if (a !== true && a !== false && a !== 'true' && a !== 'false') return null
    const yes = a === true || a === 'true'
    return { ...base, options: [{ text: 'True', isCorrect: yes }, { text: 'False', isCorrect: !yes }] }
  }
  if (type !== 'MCQ' && type !== 'MSQ') return null
  const o = (Array.isArray(q.o) ? q.o : q.options || []).map(x => String(x?.text ?? x).trim()).filter(Boolean)
  const c = [...new Set((Array.isArray(q.c) ? q.c : [q.c]).map(Number).filter(n => Number.isInteger(n) && n >= 0 && n < o.length))]
  if (o.length < 2) return null
  if (type === 'MCQ' && c.length !== 1) return null
  if (type === 'MSQ' && c.length < 2) return null
  return { ...base, options: o.map((text, idx) => ({ text, isCorrect: c.includes(idx) })) }
}

// -> questions with setLabel 'A' | 'B' (invalid items are dropped; each set keeps at most the asked number of each type)
export function parseCompact(responseText, counts, sets = 2) {
  const raw = String(responseText || '')
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)\s*```/)
  const body = (fenced ? fenced[1] : raw).match(/\{[\s\S]*\}/)
  if (!body) return []
  let data
  try { data = JSON.parse(body[0]) } catch { return [] }
  const out = []
  for (const label of ['A', 'B'].slice(0, sets)) {
    const list = Array.isArray(data[label]) ? data[label] : Array.isArray(data[label.toLowerCase()]) ? data[label.toLowerCase()] : []
    const left = { ...counts }
    list.map((q, i) => toQuestion(q, label, i)).filter(q => q && left[q.type] > 0 && left[q.type]--).forEach(q => out.push(q))
  }
  return out
}

// ---- small result cache: pressing Generate again (or an automatic + a manual run) on the same text costs nothing
const cache = new Map()
const TTL_MS = Number(process.env.GEN_CACHE_MS) || 10 * 60 * 1000
export const cacheKey = (prompt) => createHash('sha1').update(prompt).digest('hex')
export function cacheGet(key) {
  const hit = cache.get(key)
  if (!hit || Date.now() - hit.at > TTL_MS) { cache.delete(key); return null }
  return hit.questions.map(q => ({ ...q, id: `q_${Date.now()}_${Math.random().toString(36).slice(2, 7)}` }))
}
export function cachePut(key, questions) {
  if (cache.size >= 50) cache.delete(cache.keys().next().value)
  cache.set(key, { at: Date.now(), questions })
}

export const isComplete = (questions, counts, sets = 2) => questions.length === sets * totalOf(counts)

// fill what is still missing in each set from a second answer, type by type, without repeating a question
export function topUp(first, second, counts, sets = 2) {
  const out = []
  for (const label of ['A', 'B'].slice(0, sets)) {
    const left = { ...counts }, seen = new Set()
    for (const q of [...first, ...second]) {
      if (q.setLabel !== label || seen.has(q.question) || !(left[q.type] > 0)) continue
      left[q.type]--; seen.add(q.question); out.push({ ...q, id: `${q.id}_${out.length}` })
    }
  }
  return out
}

// what is still missing, cut into calls of at most MAX_PER_SET questions per set
export function splitMissing(questions, counts, sets = 2) {
  const need = {}
  for (const k of KINDS) {
    need[k] = Math.max(...['A', 'B'].slice(0, sets).map(l => counts[k] - questions.filter(q => q.setLabel === l && q.type === k).length))
  }
  const batches = []
  while (KINDS.some(k => need[k] > 0)) {
    const batch = {}
    let room = MAX_PER_SET
    for (const k of KINDS) { batch[k] = Math.min(need[k], room); need[k] -= batch[k]; room -= batch[k] }
    batches.push(batch)
  }
  return batches
}
