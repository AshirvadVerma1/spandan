import React, { useEffect, useRef, useState } from 'react'
import { fetchOneGoStatus, endOneGo } from '../lib/oneGoApi.js'

// Teacher: exactly what is happening in the One Go set, refreshed every 3 s.
// Says it in plain words, shows the student funnel, per-question results and an activity log.
const mmss = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` }
const clock = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
const PHASE = { lobby: ['Starting', '#8B5CF6'], open: ['Live', '#059669'], closing: ['Closing', '#d97706'], closed: ['Closed', '#64748B'] }

function Bar({ label, n, of, tone }) {
  const pct = of ? Math.min(100, Math.round((n / of) * 100)) : 0
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '150px 1fr 74px', gap: 10, alignItems: 'center', fontSize: 13, margin: '6px 0' }}>
      <span>{label}</span>
      <div className="sp-progress" style={{ height: 9 }}><span style={{ width: `${pct}%`, background: tone || undefined }} /></div>
      <b style={{ textAlign: 'right' }}>{n} <span style={{ fontWeight: 400, color: 'var(--text-secondary)' }}>/ {of}</span></b>
    </div>
  )
}

export default function OneGoLivePanel({ setId, onDismiss, onEnded }) {
  const [st, setSt] = useState(null)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [log, setLog] = useState([])
  const offset = useRef(0)
  const seen = useRef(new Set())
  const [, tick] = useState(0)

  const add = (key, text) => { if (seen.current.has(key)) return; seen.current.add(key); setLog(l => [{ t: Date.now(), text }, ...l].slice(0, 14)) }

  useEffect(() => {
    let alive = true, timer
    const load = async () => {
      try {
        const d = await fetchOneGoStatus(setId)
        if (!alive) return
        offset.current = d.serverTime - Date.now(); setSt(d); setErr('')
        const r = d.reached, joined = r.joined
        add('sent', `Set sent: ${d.set.questionCount} questions, ${d.set.perQuestionSec}s each`)
        if (d.set.phase !== 'lobby') add('live', 'Countdown finished, students are answering')
        if (r.submitted >= 1) add('first', 'First student submitted')
        if (joined >= 4 && r.submitted * 2 >= joined) add('half', 'Half of the joined students have submitted')
        if (joined >= 1 && r.submitted >= joined && d.set.phase !== 'lobby') add('all', 'Every joined student has submitted')
        if (d.set.phase === 'closed') add('closed', `Set closed: ${d.totalResponses} answers saved`)
        if (d.set.phase === 'closed') return // stop polling once closed (this was the final read)
      } catch { if (alive) setErr('Could not refresh. Retrying…') }
      if (alive) timer = setTimeout(load, 3000)
    }
    load()
    const clockTick = setInterval(() => tick(n => n + 1), 500)
    return () => { alive = false; clearTimeout(timer); clearInterval(clockTick) }
  }, [setId])

  const end = async () => { setBusy(true); try { await endOneGo(setId); onEnded?.() } catch (e) { setErr(e.message) } finally { setBusy(false) } }

  if (!st) return <div className="sp-glass" style={{ padding: 18, marginBottom: 20 }}>Loading One Go…{err && <div style={{ color: 'var(--sp-danger)' }}>{err}</div>}</div>

  const now = Date.now() + offset.current
  const { set, reached: r, students } = st
  const [phaseName, tone] = PHASE[set.phase] || PHASE.open
  const joined = r.joined
  const left = set.phase === 'lobby' ? set.startAt - now : set.closeAt - now
  let say
  if (set.phase === 'lobby') say = `Starting in ${mmss(set.startAt - now)}. ${joined} of ${students} students are waiting in the lobby.`
  else if (set.phase === 'closed') say = `Closed. ${r.submitted} of ${students} students submitted, ${st.totalResponses} answers saved.`
  else if (joined >= 1 && r.submitted >= joined) say = `Every student who joined (${joined}) has submitted. You can end the set now.`
  else say = `${r.started} of ${students} students started. ${r.submitted} submitted. Closes in ${mmss(set.closeAt - now)}.`

  return (
    <div className="sp-glass" data-tour="one-go-panel" style={{ padding: 20, marginBottom: 20 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <b style={{ fontSize: 17 }}>One Go</b>
          <span className="sp-chip" style={{ color: tone, background: `color-mix(in srgb, ${tone} 15%, transparent)` }}>{set.phase === 'open' && <span className="sp-live-dot" />}{phaseName}</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          {set.phase !== 'closed' && <span className="sp-timer" aria-label="time left">{set.phase === 'lobby' ? 'starts in ' : 'closes in '}{mmss(left)}</span>}
          {set.phase !== 'closed' ? <button className="sp-btn" disabled={busy} onClick={end}>End now</button> : <button className="sp-btn" onClick={onDismiss}>Dismiss</button>}
        </div>
      </div>
      <p role="status" style={{ margin: '12px 0 4px', fontSize: 15, lineHeight: 1.45 }}>{say}</p>
      {err && <p style={{ color: 'var(--sp-danger)', fontSize: 12, margin: 0 }}>{err}</p>}

      <div style={{ marginTop: 10 }}>
        <Bar label="Joined" n={r.joined} of={students} />
        <Bar label="Joined after start" n={st.joinedAfterStart || 0} of={students} tone="#d97706" />
        <Bar label="Started answering" n={r.started} of={students} />
        <Bar label="Finished answering" n={Math.max(r.main_end, r.final || 0, r.submitted)} of={students} />
        <Bar label="Submitted" n={r.submitted} of={students} tone="var(--sp-success)" />
      </div>

      <div style={{ marginTop: 14, fontWeight: 700, fontSize: 13 }}>Questions</div>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, marginTop: 6 }}>
          <thead><tr style={{ textAlign: 'left', color: 'var(--text-secondary)' }}><th style={{ padding: '4px 6px' }}>#</th><th>Question</th><th style={{ textAlign: 'right' }}>Answered</th><th style={{ width: 120 }}>Correct</th></tr></thead>
          <tbody>
            {st.perQuestion.map(q => (
              <tr key={q.questionId} style={{ borderTop: '1px solid var(--border-color)' }}>
                <td style={{ padding: '6px' }}>{q.number}</td>
                <td style={{ maxWidth: 260, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={q.text}>{q.text}</td>
                <td style={{ textAlign: 'right' }}>{q.answered}</td>
                <td>{q.answered ? <div className="sp-progress" style={{ height: 8 }}><span style={{ width: `${Math.round((q.correct / q.answered) * 100)}%` }} /></div> : <span style={{ color: 'var(--text-secondary)' }}>—</span>}
                  {q.answered > 0 && <span style={{ fontSize: 11 }}>{Math.round((q.correct / q.answered) * 100)}%</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p style={{ fontSize: 11, color: 'var(--text-secondary)', margin: '6px 0 0' }}>Answer numbers appear as students press Final Submit (answers are sent once at the end to keep the server fast).</p>

      <div style={{ marginTop: 12, fontWeight: 700, fontSize: 13 }}>Activity</div>
      <ul style={{ listStyle: 'none', padding: 0, margin: '6px 0 0', fontSize: 12.5, display: 'grid', gap: 3 }}>
        {log.map((e, i) => <li key={i}><span style={{ color: 'var(--text-secondary)' }}>{clock(e.t)}</span> · {e.text}</li>)}
      </ul>
    </div>
  )
}
