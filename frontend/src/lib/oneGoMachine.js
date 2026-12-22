// One Go — the student's state machine (pure; the React component only renders it).
//
//   LOBBY: the set was sent with a start-together countdown; everybody's first question opens at startAt.
//   MAIN round: Q1..Qn one after another, each with its own timer. An answered question is done; a
//   question whose time ends (or that the student skips) is MISSED.
//   MAIN END: summary  (Q1 ✓  Q2 Missed  Q3 ✓ ...).  Missed questions can be retried once.
//   RETRY round: only the missed questions, again one by one with a timer.
//   FINAL: summary + "Final Submit": ALL answers go to the server in ONE request.
//
// Deadlines are ABSOLUTE server times, so a page refresh never gives extra time. The state is
// JSON-safe (it is kept in localStorage so a refresh or an accidental tab close loses nothing).
//
// phase: 'lobby' | 'main' | 'main_end' | 'retry' | 'final' | 'submitting' | 'submitted'
// state: { setId, phase, order: [qid], idx, deadline, answers: {qid: {selectedOptions, elapsedMs}}, missed: [qid], retried: bool }

export function initState(set, nowServerMs) {
  const done = new Set((set.answeredQuestionIds || []).map(String))
  const order = set.questionIds.map(String).filter(id => !done.has(id))
  const base = { setId: set.setId, order, idx: 0, deadline: null, answers: {}, missed: [], retried: false }
  if (!order.length) return { ...base, phase: 'submitted' } // the server already has everything from this student
  if (nowServerMs < (set.startAt || 0)) return { ...base, phase: 'lobby' }
  // the poll clock of this student started when they FIRST opened it (the server remembers that), so a
  // new tab, a reopened page or cleared storage never gives a fresh 30 s or sends them back to Q1
  const from = Math.max(set.startAt || 0, set.joinedAt && set.joinedAt < nowServerMs ? set.joinedAt : nowServerMs)
  const st = { ...base, phase: 'main', deadline: Math.min(set.closeAt || Infinity, from + set.perQuestionSec * 1000) }
  return from < nowServerMs ? tick(set, st, nowServerMs) : st
}

const per = (set) => set.perQuestionSec * 1000
const isRound = (s) => s.phase === 'main' || s.phase === 'retry'

// move to the next question of the round, or end the round. `openedAt` = the moment the next opens.
function next(set, s, openedAt) {
  const idx = s.idx + 1
  if (idx < s.order.length) return { ...s, idx, deadline: Math.min(set.closeAt, openedAt + per(set)) }
  if (s.phase === 'main') {
    const missed = s.order.filter(id => !s.answers[id])
    // strict set: no "Main Quiz End / Retry Round" screen, straight to the final submit
    return { ...s, idx, deadline: null, missed, phase: set.strict ? 'final' : 'main_end' }
  }
  return { ...s, idx, deadline: null, missed: s.order.filter(id => !s.answers[id]), phase: 'final' }
}

// Advance with the clock. Safe to call as often as you like. A sleeping tab catches up one question at
// a time (each missed question's deadline is absolute), and at closeAt the round stops.
export function tick(set, state, nowServerMs) {
  let s = state
  for (let guard = 0; guard <= s.order.length + 2; guard++) {
    if (s.phase === 'lobby') {
      if (nowServerMs < (set.startAt || 0)) return s
      // everyone's first question opens at startAt (a device that wakes up late starts from "now")
      const openedAt = nowServerMs - set.startAt < 2000 ? set.startAt : nowServerMs
      s = { ...s, phase: 'main', deadline: Math.min(set.closeAt, openedAt + per(set)) }
      continue
    }
    if (!isRound(s)) return s
    // One question never shows more than its own time: whatever put the deadline further away (a stale saved
    // state, a clock correction) is cut back to "now + the question's time".
    if (s.deadline != null && s.deadline > nowServerMs + per(set) + 1500) s = { ...s, deadline: nowServerMs + per(set) }
    if (nowServerMs >= set.closeAt) return { ...s, phase: 'final', deadline: null, missed: s.order.filter(id => !s.answers[id]) }
    if (s.deadline != null && nowServerMs >= s.deadline) { s = next(set, s, s.deadline); continue }
    return s
  }
  return s
}

export const currentId = (s) => (isRound(s) ? s.order[s.idx] : null)

// The student chose an option for the open question.
export function answer(set, state, selectedOptions, nowServerMs) {
  if (!isRound(state)) return state
  const qid = state.order[state.idx]
  if (state.answers[qid]) return state // can never be answered twice
  const left = Math.max(0, state.deadline - nowServerMs)
  const elapsedMs = Math.max(0, per(set) - left)
  return next(set, { ...state, answers: { ...state.answers, [qid]: { selectedOptions, elapsedMs } } }, nowServerMs)
}

// "Skip": counts as missed, the next question opens at once.
export function skip(set, state, nowServerMs) {
  if (!isRound(state) || set.strict) return state // strict set: there is no Skip
  return next(set, state, nowServerMs)
}

// MAIN END -> RETRY round with only the missed questions (once).
export function startRetry(set, state, nowServerMs) {
  if (state.phase !== 'main_end' || !state.missed.length || state.retried || set.strict) return state
  return { ...state, phase: 'retry', order: state.missed, idx: 0, retried: true, deadline: Math.min(set.closeAt, nowServerMs + per(set)) }
}

// MAIN END with nothing to retry (or the student does not want to) -> FINAL.
export function toFinal(state) {
  if (state.phase !== 'main_end') return state
  return { ...state, phase: 'final' }
}

export const markSubmitting = (s) => (s.phase === 'final' || s.phase === 'main_end' ? { ...s, phase: 'submitting' } : s)
export const markSubmitted = (s) => ({ ...s, phase: 'submitted' })
export const markSubmitFailed = (s) => (s.phase === 'submitting' ? { ...s, phase: 'final' } : s)

export const secondsLeft = (s, nowServerMs) => (isRound(s) && s.deadline != null ? Math.max(0, Math.ceil((s.deadline - nowServerMs) / 1000)) : 0)

// "Q1 ✓  Q2 Missed ..." in the teacher's question order. `pending` = not reached yet.
export function summary(set, state) {
  const inOrder = set.questionIds.map(String)
  const already = new Set((set.answeredQuestionIds || []).map(String))
  const reached = new Set(state.order.slice(0, state.idx))
  return inOrder.map((id, i) => ({
    n: i + 1, questionId: id,
    status: state.answers[id] || already.has(id) ? 'answered' : (isRound(state) && !reached.has(id) && state.order.includes(id) && state.phase === 'main') ? 'pending' : 'missed'
  }))
}

export const finalAnswers = (state) => Object.entries(state.answers).map(([questionId, a]) => ({ questionId, selectedOptions: a.selectedOptions, elapsedMs: a.elapsedMs }))

// Safety net: the set closes soon and the student has not submitted yet -> send what they have.
export const SUBMIT_BEFORE_CLOSE_MS = 0 // the poll is exactly questions x seconds long: no time is taken off the last question
export const shouldAutoSubmit = (set, state, nowServerMs) =>
  state.phase !== 'submitting' && state.phase !== 'submitted' && Object.keys(state.answers).length > 0 && nowServerMs >= set.closeAt - SUBMIT_BEFORE_CLOSE_MS
