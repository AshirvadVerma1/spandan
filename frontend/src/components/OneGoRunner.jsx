import React, { useCallback, useEffect, useRef, useState } from 'react'
import { initState, tick, answer, skip, startRetry, toFinal, summary, finalAnswers, shouldAutoSubmit, secondsLeft, currentId, markSubmitting, markSubmitted, markSubmitFailed } from '../lib/oneGoMachine.js'
import { submitAll, reportProgress } from '../lib/oneGoApi.js'

// One Go — the student screen. Main round -> summary -> Retry round (missed only) -> Final Submit.
// ALL answers are kept on the device and sent to the server in ONE request at Final Submit.
// Progress (answers, round, absolute deadline) lives in localStorage, so a refresh loses nothing and
// gives no extra time.
const storageKey = (setId, userId) => `spandan.onego.${setId}.${userId}`
const load = (k) => { try { return JSON.parse(localStorage.getItem(k)) } catch { return null } }
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)) } catch { /* storage full or blocked: keep going in memory */ } }

const card = { maxWidth: 640, margin: '16px auto', padding: 22 }
const fmt = (sec) => `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`
const letter = (i) => String.fromCharCode(65 + i)

function Summary({ set, state }) {
  return (
    <div style={{ display: 'grid', gap: 6, margin: '12px 0' }}>
      {summary(set, state).map(r => (
        <div key={r.questionId} className={`sp-row ${r.status === 'answered' ? 'ok' : r.status === 'missed' ? 'miss' : 'pending'}`}>
          <span>Q{r.n}</span>
          <b>{r.status === 'answered' ? '✓' : r.status === 'missed' ? 'Missed' : '…'}</b>
        </div>
      ))}
    </div>
  )
}

export default function OneGoRunner({ set, user, serverNow: liveServerNow, onExit }) {
  // The poll runs on ONE steady clock: the server time when this screen opened, then the device's own clock.
  // A later correction of the server-clock estimate can therefore never stretch or cut a question's timer.
  const anchorRef = useRef(null)
  if (!anchorRef.current) anchorRef.current = { server: liveServerNow(), local: Date.now() }
  const serverNow = useCallback(() => anchorRef.current.server + (Date.now() - anchorRef.current.local), [])
  const key = storageKey(set.setId, user._id)
  const [state, setState] = useState(() => load(key) || initState(set, serverNow()))
  const [selected, setSelected] = useState([])
  const [error, setError] = useState('')
  const [, force] = useState(0)
  const sendingRef = useRef(false)
  const lastAutoRef = useRef(0)
  const [redirectIn, setRedirectIn] = useState(2)
  const stateRef = useRef(state)
  stateRef.current = state

  const update = useCallback((next) => { stateRef.current = next; save(key, next); setState(next) }, [key])

  // clock tick (4 per second): expire questions, stop the round at closeAt
  useEffect(() => {
    const id = setInterval(() => {
      const cur = stateRef.current
      const nxt = tick(set, cur, serverNow())
      if (nxt !== cur && JSON.stringify(nxt) !== JSON.stringify(cur)) update(nxt)
      force(n => n + 1)
    }, 250)
    return () => clearInterval(id)
  }, [set, serverNow, update])

  // save the very first state too: leaving before touching anything must not reset the clock
  useEffect(() => { save(key, stateRef.current) }, [key])

  useEffect(() => { setSelected([]) }, [state.phase, state.idx])

  // ONE request with every answer. A small random delay (0-1.5 s) spreads a whole class out.
  const finalSubmit = useCallback(async () => {
    const cur = stateRef.current
    if (sendingRef.current || cur.phase === 'submitting' || cur.phase === 'submitted') return
    sendingRef.current = true
    setError('')
    update(markSubmitting(cur))
    await new Promise(r => setTimeout(r, Math.floor(Math.random() * 1500)))
    const answers = finalAnswers(stateRef.current)
    const res = answers.length ? await submitAll({ setId: set.setId, token: set.token, answers }) : { ok: true, results: [] }
    sendingRef.current = false
    if (res.ok) update(markSubmitted(stateRef.current))
    else {
      update(markSubmitFailed(stateRef.current))
      setError(res.reason === 'window_closed' ? 'This set has already closed, so your answers could not be saved.' : 'Could not send your answers. They are saved on this device. Check your internet and press Final Submit again.')
    }
  }, [set, update])

  // safety net: the set is about to close and the student has not submitted
  useEffect(() => {
    // at most one automatic attempt every 15 s, so a dead network is not hammered
    if (shouldAutoSubmit(set, state, serverNow()) && Date.now() - lastAutoRef.current > 15000) { lastAutoRef.current = Date.now(); finalSubmit() }
  })

  // tell the teacher's live monitor which phase this device reached (a handful of tiny calls in total)
  useEffect(() => {
    const phase = { lobby: 'joined', main: 'started', main_end: 'main_end', retry: 'retry', final: 'final', submitted: 'submitted' }[state.phase]
    if (phase && set.token) reportProgress({ setId: set.setId, token: set.token, phase })
  }, [state.phase, set.setId, set.token])

  // after a successful Final Submit: show "Quiz Completed" for 2 s, then go back to the session screen
  useEffect(() => {
    if (state.phase !== 'submitted') return
    setRedirectIn(2)
    const t1 = setTimeout(() => setRedirectIn(1), 1000)
    const t2 = setTimeout(() => onExit?.(), 2000)
    return () => { clearTimeout(t1); clearTimeout(t2) }
  }, [state.phase, onExit])

  const now = serverNow()
  const per = set.perQuestionSec

  if (state.phase === 'lobby') {
    const secs = Math.max(0, Math.ceil(((set.startAt || 0) - now) / 1000))
    return (
      <div className="sp-glass sp-slide-in" style={{ ...card, textAlign: 'center' }}>
        <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>Get ready, everyone starts together</div>
        <div className="sp-gradient-text" style={{ fontSize: 72, fontWeight: 800, lineHeight: 1.1, margin: '8px 0' }} aria-live="polite">{secs}</div>
        <p style={{ margin: 0 }}>{set.questionIds.length} questions · {set.perQuestionSec}s each. {set.strict ? 'Answer each question before its timer ends: there is no skip and no retry.' : 'You can skip a question and retry the missed ones at the end.'}</p>
      </div>
    )
  }
  if (state.phase === 'submitted') {
    const total = set.questionIds.length
    const answered = Math.max(Object.keys(state.answers).length, (set.answeredQuestionIds || []).length)
    return (
      <div className="sp-glass sp-slide-in" style={{ ...card, textAlign: 'center' }}>
        <div className="sp-check" aria-hidden="true">✓</div>
        <h2 style={{ margin: '0 0 4px' }}>Quiz Completed Successfully</h2>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', margin: '16px 0' }}>
          <div className="sp-stat"><div className="v">{total}</div><div className="l">Questions</div></div>
          <div className="sp-stat"><div className="v">{answered}</div><div className="l">Answered</div></div>
          <div className="sp-stat"><div className="v">{Math.round((answered / total) * 100)}%</div><div className="l">Participation</div></div>
        </div>
        <Summary set={set} state={state} />
        <p role="status" style={{ color: 'var(--text-secondary)', fontSize: 13 }}>Correct answers are shown after your teacher closes the set. Returning to Session in {redirectIn}…</p>
      </div>
    )
  }
  if (state.phase === 'submitting') {
    return <div className="sp-glass" style={{ ...card, textAlign: 'center' }}><h3 style={{ marginTop: 0 }}>Submitting…</h3><p role="status">Sending all your answers in one go.</p></div>
  }

  if (state.phase === 'main_end') {
    return (
      <div className="sp-glass sp-slide-in" style={card}>
        <h3 style={{ marginTop: 0 }}>Main Quiz End</h3>
        <Summary set={set} state={state} />
        {state.missed.length > 0 ? (
          <>
            <p>Retry Round: <b>{state.missed.map(id => 'Q' + (set.questionIds.map(String).indexOf(id) + 1)).join(', ')}</b></p>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <button className="sp-btn sp-btn-primary" onClick={() => update(startRetry(set, state, serverNow()))}>Start Retry Round</button>
              <button className="sp-btn" onClick={() => update(toFinal(state))}>Skip retry</button>
            </div>
          </>
        ) : <button className="sp-btn sp-btn-primary" onClick={() => update(toFinal(state))}>Go to Final Submit</button>}
      </div>
    )
  }

  if (state.phase === 'final') {
    return (
      <div className="sp-glass sp-slide-in" style={card}>
        <h3 style={{ marginTop: 0 }}>{state.retried ? 'Retry Round finished' : 'Ready to submit'}</h3>
        <Summary set={set} state={state} />
        {error && <p role="alert" style={{ color: 'var(--sp-danger)', fontSize: 13 }}>{error}</p>}
        <button className="sp-btn sp-btn-primary" onClick={finalSubmit}>Final Submit</button>
      </div>
    )
  }

  // 'main' or 'retry': one question at a time
  const qid = currentId(state)
  const q = set.questions.find(x => String(x._id) === qid)
  if (!q) return null
  const isMsq = q.type === 'MSQ'
  const number = set.questionIds.map(String).indexOf(qid) + 1
  const toggle = (i) => setSelected(p => isMsq ? (p.includes(i) ? p.filter(x => x !== i) : [...p, i].sort((a, b) => a - b)) : [i])
  const isLast = state.idx + 1 === state.order.length
  const left = secondsLeft(state, now)
  const danger = left <= 5 || left <= per * 0.25
  const pct = Math.round((state.idx / state.order.length) * 100)
  return (
    <div className={`sp-q-wrap ${danger ? 'is-danger' : ''}`}>
      <div className="sp-glass sp-q-card" style={card}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, fontSize: 13 }}>
          <span style={{ fontWeight: 700 }}>{state.phase === 'retry' ? 'Retry Round' : 'Main Quiz'} · Question {state.idx + 1} of {state.order.length}</span>
          <span className={`sp-timer ${danger ? 'is-danger' : ''}`} aria-label={`${left} seconds remaining`}>{fmt(left)}</span>
        </div>
        <div style={{ margin: '12px 0 4px' }}>
          <div className="sp-progress" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${pct}%` }} /></div>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>{pct}% complete · Q{number} of {set.questionIds.length} in the set</div>
        </div>
        <div key={`${state.phase}-${qid}`} className="sp-slide-in">
          <h3 style={{ margin: '16px 0 14px', fontSize: 20, lineHeight: 1.35 }}>{q.question}</h3>
          {isMsq && <p style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: -6 }}>Select all that apply</p>}
          <div style={{ display: 'grid', gap: 10 }}>
            {q.options.map((o, i) => (
              <button key={i} className={`sp-option ${selected.includes(i) ? 'is-selected' : ''}`} onClick={() => toggle(i)} aria-pressed={selected.includes(i)}>
                <span className="sp-letter">{letter(i)}</span><span>{o.text}</span>
              </button>
            ))}
          </div>
        </div>
        <div style={{ marginTop: 16, display: 'flex', gap: 10 }}>
          <button className="sp-btn sp-btn-primary" disabled={!selected.length} onClick={() => update(answer(set, state, selected, serverNow()))}>{isLast ? 'Finish round' : 'Next'}</button>
          {!set.strict && <button className="sp-btn" onClick={() => update(skip(set, state, serverNow()))}>Skip</button>}
        </div>
      </div>
    </div>
  )
}
