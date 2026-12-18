import React, { useEffect, useMemo, useState } from 'react'
import { releaseOneGo, fetchApprovedQuestions, generateWithAI, fetchFeatures, checkAI } from '../lib/oneGoApi.js'

// Teacher wizard:  1 Questions (generate with Gemini or pick existing)  ->  2 Timing  ->  3 Send.
// Generated questions are saved to the room first, so sending is instant and identical for everyone.
const STEPS = ['Questions', 'Timing', 'Send']
const box = { background: 'var(--bg-card, #fff)', color: 'var(--text-primary, inherit)', borderRadius: 18, padding: 22, width: 'min(640px, 94vw)', maxHeight: '88vh', overflow: 'auto' }
const field = { width: '100%', padding: '10px 12px', borderRadius: 10, border: '1px solid var(--border-color, #e5e7eb)', background: 'var(--input-bg, transparent)', color: 'inherit', fontSize: 14, boxSizing: 'border-box' }
const label = { fontSize: 12, fontWeight: 700, color: 'var(--text-secondary)', display: 'block', marginBottom: 4 }
const LOADING = ['The AI is writing your questions…', 'Checking answers and options…', 'Saving them to your room…']

export default function OneGoDialog({ roomId, onClose, onSent, preselectedIds = null }) {
  // preselectedIds: a set the teacher already chose (A/B chooser): open on the timing step with those ticked
  const [step, setStep] = useState(preselectedIds?.length ? 1 : 0)
  const [mode, setMode] = useState(preselectedIds?.length ? 'pick' : 'ai')
  const [questions, setQuestions] = useState([])
  const [picked, setPicked] = useState(preselectedIds || [])
  const [providers, setProviders] = useState(null)
  const [ai, setAi] = useState(null)
  const [source, setSource] = useState('')
  const [num, setNum] = useState(5)
  const [difficulty, setDifficulty] = useState('medium')
  const [provider, setProvider] = useState('')
  const [genBusy, setGenBusy] = useState(false)
  const [genStage, setGenStage] = useState(0)
  const [genInfo, setGenInfo] = useState(null)
  const [genSec, setGenSec] = useState(0)
  const [newIds, setNewIds] = useState([])
  const [per, setPer] = useState(20)
  const [windowMin, setWindowMin] = useState(0)
  const [lead, setLead] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [sent, setSent] = useState(null)

  useEffect(() => {
    let alive = true
    fetchApprovedQuestions(roomId).then(l => { if (alive) setQuestions(l) }).catch(e => alive && setError(e.message))
    checkAI().then(r => { if (alive) setAi(r) })
    fetchFeatures().then(f => { if (alive) { setProviders(f.aiProviders || []); setProvider(p => p || f.aiProviders?.[0]?.id || ''); if (!(f.aiProviders || []).length) setMode('pick') } })
    return () => { alive = false }
  }, [roomId])

  // the generation call is one request; the stages are just to show the teacher it is working
  useEffect(() => {
    if (!genBusy) return
    setGenSec(0)
    const t = setInterval(() => { setGenStage(s => Math.min(s + 1, LOADING.length - 1)); }, 3000)
    const c = setInterval(() => setGenSec(n => n + 1), 1000)
    return () => { clearInterval(t); clearInterval(c) }
  }, [genBusy])

  const minWindow = Math.max(1, Math.ceil((picked.length * Number(per) * 2) / 60))
  const window_ = windowMin || minWindow + 1   // default: main + retry round fits, plus a minute of slack
  const toggle = (id) => setPicked(p => p.includes(id) ? p.filter(x => x !== id) : p.length < 300 ? [...p, id] : p)
  const chosen = useMemo(() => picked.map(id => questions.find(q => q._id === id)).filter(Boolean), [picked, questions])

  const generate = async () => {
    setGenBusy(true); setGenStage(0); setError(''); setGenInfo(null)
    try {
      const r = await generateWithAI({ roomId, sourceText: source, numQuestions: Number(num), difficulty, provider: provider || undefined })
      setQuestions(q => [...r.questions, ...q.filter(x => !r.questions.some(n => n._id === x._id))])
      setPicked(r.questions.map(q => q._id).slice(0, 300))
      setNewIds(r.questions.map(q => q._id))
      setGenInfo({ n: r.questions.length, sec: (r.ms / 1000).toFixed(1), provider: r.provider, tried: r.tried || [] })
    } catch (e) { setError(e.message) } finally { setGenBusy(false) }
  }

  const send = async () => {
    setBusy(true); setError('')
    try {
      const set = await releaseOneGo({ roomId, questionIds: picked, perQuestionSec: Number(per), windowSec: Math.round(Number(window_) * 60), leadSec: Number(lead) })
      setSent(set); onSent?.(set)
    } catch (e) { setError(e.message === 'one_go_active' ? 'A One Go set is already open in this room. End it first.' : e.message) } finally { setBusy(false) }
  }

  const canNext1 = picked.length >= 2
  return (
    <div role="dialog" aria-modal="true" aria-label="Send One Go" style={{ position: 'fixed', inset: 0, background: 'rgba(2,6,23,.62)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}>
      <div className="sp-glass sp-slide-in" style={box}>
        {sent ? (
          <div style={{ textAlign: 'center' }}>
            <div className="sp-check" aria-hidden="true">✓</div>
            <h3 style={{ margin: '0 0 6px' }}>Sent to all students</h3>
            <p style={{ color: 'var(--text-secondary)' }}>{Number(lead) > 0 ? `Students see a ${lead}s countdown and start together.` : 'Students have the questions right now.'} Follow everything live on the One Go panel on your room page.</p>
            <button className="sp-btn sp-btn-primary" onClick={onClose}>Open live panel</button>
          </div>
        ) : (
          <>
            <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
              {STEPS.map((s, i) => (
                <div key={s} style={{ flex: 1 }}>
                  <div className="sp-progress" style={{ height: 6 }}><span style={{ width: i <= step ? '100%' : '0%' }} /></div>
                  <div style={{ fontSize: 11, marginTop: 4, fontWeight: i === step ? 800 : 500, color: i === step ? 'var(--accent)' : 'var(--text-secondary)' }}>{i + 1}. {s}</div>
                </div>
              ))}
            </div>

            {step === 0 && (
              <>
                <div className="sp-seg" role="tablist" style={{ marginBottom: 14 }}>
                  <button role="tab" aria-selected={mode === 'ai'} className={mode === 'ai' ? 'on' : ''} onClick={() => setMode('ai')}>✨ Generate with AI</button>
                  <button role="tab" aria-selected={mode === 'pick'} className={mode === 'pick' ? 'on' : ''} onClick={() => setMode('pick')}>📚 Pick existing</button>
                </div>

                {mode === 'ai' && (
                  (providers && providers.length === 0) || (ai && !ai.configured) ? (
                    <div className="sp-note warn">
                      <b>AI is not set up yet</b>
                      <ol style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                        <li>Open <code>backend/.env</code></li>
                        <li>Add <code>MINIMAX_API_KEY=your_key</code> or <code>GOOGLE_API_KEY=your_key</code> (Gemini)</li>
                        <li>Restart the backend, then reopen this window</li>
                      </ol>
                    </div>
                  ) : (
                    <div style={{ display: 'grid', gap: 12 }}>
                      {ai && (ai.providers || []).map(p => p.ok
                        ? <div key={p.id} className="sp-chip" style={{ justifySelf: 'start', color: 'var(--sp-success)' }}>● {p.message}</div>
                        : <div key={p.id} className="sp-note bad"><b>{p.name} needs attention</b><div>{p.message}</div></div>)}
                      <div>
                        <label style={label} htmlFor="og-src">What should the questions be about?</label>
                        <textarea id="og-src" style={{ ...field, minHeight: 96, resize: 'vertical' }} maxLength={20000} value={source} onChange={e => setSource(e.target.value)} placeholder="Type a topic, or paste your lecture notes" />
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', marginTop: 6 }}>
                          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                            {['Photosynthesis', 'Newton\u2019s laws of motion', 'Basics of machine learning', 'The Indian Constitution'].map(t => <button key={t} type="button" className="sp-chip-btn" onClick={() => setSource(t)}>{t}</button>)}
                          </div>
                          <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{source.length.toLocaleString()} / 20,000</span>
                        </div>
                      </div>

                      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'flex-end' }}>
                        <div>
                          <span style={label}>How many</span>
                          <div className="sp-stepper">
                            <button type="button" aria-label="fewer" disabled={num <= 2} onClick={() => setNum(n => Math.max(2, Number(n) - 1))}>−</button>
                            <b aria-live="polite">{num}</b>
                            <button type="button" aria-label="more" disabled={num >= 10} onClick={() => setNum(n => Math.min(10, Number(n) + 1))}>+</button>
                          </div>
                        </div>
                        <div>
                          <span style={label}>Difficulty</span>
                          <div className="sp-seg">{['easy', 'medium', 'hard'].map(d => <button key={d} type="button" className={difficulty === d ? 'on' : ''} onClick={() => setDifficulty(d)}>{d[0].toUpperCase() + d.slice(1)}</button>)}</div>
                        </div>
                        {providers && providers.length > 1 && (
                          <div><label style={label} htmlFor="og-ai">AI</label>
                            <select id="og-ai" style={{ ...field, width: 'auto' }} value={provider} onChange={e => setProvider(e.target.value)}>{providers.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>
                        )}
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                        <button className="sp-btn sp-btn-primary" disabled={genBusy || source.trim().length < 10} onClick={generate}>
                          {genBusy ? 'Generating…' : genInfo ? '🔄 Regenerate' : `✨ Generate ${num} questions`}
                        </button>
                        {source.trim().length > 0 && source.trim().length < 10 && <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Write at least 10 characters</span>}
                      </div>

                      {genBusy && (
                        <div role="status" aria-live="polite">
                          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: 6 }}><span>{LOADING[genStage]}</span><span style={{ color: 'var(--text-secondary)' }}>{genSec}s</span></div>
                          <div className="sp-progress"><span style={{ width: `${Math.min(92, 12 + genSec * 6)}%` }} /></div>
                          {[0, 1].map(i => <div key={i} className="sp-skeleton" style={{ height: 70, marginTop: 10 }} />)}
                        </div>
                      )}
                      {genInfo && !genBusy && genInfo.tried.length > 0 && (
                        <div role="status" className="sp-note warn">Switched automatically to <b>{(providers || []).find(p => p.id === genInfo.provider)?.name || genInfo.provider}</b>:
                          {genInfo.tried.map((t, i) => <div key={i} style={{ fontSize: 12.5 }}>• {t.name}: {t.reason}</div>)}</div>
                      )}
                      {genInfo && !genBusy && <div role="status" className="sp-note ok">✓ <b>{genInfo.n} questions</b> written by {(providers || []).find(p => p.id === genInfo.provider)?.name || genInfo.provider} in {genInfo.sec}s and <b>saved to your room</b>. Tick the ones you want to send.</div>}
                    </div>
                  )
                )}

                {error && (
                  <div role="alert" className="sp-note bad" style={{ marginTop: 12 }}>
                    <b>{/key|API_KEY|quota|permission|balance/i.test(error) ? 'The AI needs attention' : 'Something went wrong'}</b>
                    <div style={{ marginTop: 2 }}>{error}</div>
                    {mode === 'ai' && !genBusy && source.trim().length >= 10 && <button type="button" className="sp-chip-btn" style={{ marginTop: 8 }} onClick={generate}>Try again</button>}
                  </div>
                )}

                {questions.length > 0 && (
                  <>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: '16px 0 8px' }}>
                      <span style={{ fontSize: 13, fontWeight: 700 }}>{picked.length} selected <span style={{ fontWeight: 400, color: 'var(--text-secondary)' }}>(2 to 300)</span></span>
                      <span style={{ display: 'flex', gap: 6 }}>
                        <button type="button" className="sp-chip-btn" onClick={() => setPicked(questions.slice(0, 300).map(q => q._id))}>Select all</button>
                        <button type="button" className="sp-chip-btn" onClick={() => setPicked([])}>Clear</button>
                      </span>
                    </div>
                    <div style={{ display: 'grid', gap: 10, maxHeight: 320, overflow: 'auto', paddingRight: 2 }}>
                      {questions.map(q => {
                        const on = picked.includes(q._id)
                        return (
                          <div key={q._id} className={`sp-qcard ${on ? 'on' : ''}`}>
                            <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                              <input type="checkbox" aria-label="select question" checked={on} onChange={() => toggle(q._id)} style={{ marginTop: 4 }} />
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 4 }}>
                                  {on && <span className="sp-num">{picked.indexOf(q._id) + 1}</span>}
                                  <span className="sp-chip">{q.type}</span>
                                  {newIds.includes(q._id) && <span className="sp-chip" style={{ color: 'var(--sp-success)' }}>NEW</span>}
                                </div>
                                <div style={{ fontSize: 14.5, fontWeight: 600, lineHeight: 1.4 }}>{q.question}</div>
                                <div style={{ display: 'grid', gap: 4, marginTop: 8 }}>
                                  {(q.options || []).map((o, i) => (
                                    <div key={i} className={`sp-opt-prev ${o.isCorrect ? 'right' : ''}`}><b>{String.fromCharCode(65 + i)}</b><span>{o.text}</span>{o.isCorrect && <em>✓ correct</em>}</div>
                                  ))}
                                </div>
                                {q.explanation && (
                                  <details style={{ marginTop: 6, fontSize: 12.5, color: 'var(--text-secondary)' }}><summary style={{ cursor: 'pointer' }}>Why?</summary>{q.explanation}</details>
                                )}
                              </div>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  </>
                )}
                {mode === 'pick' && questions.length === 0 && !error && <p style={{ color: 'var(--text-secondary)' }}>No approved questions in this room yet. Switch to ✨ Generate with Gemini to create some.</p>}
              </>
            )}

            {step === 1 && (
              <div style={{ display: 'grid', gap: 12 }}>
                <div><label style={label} htmlFor="og-per">Seconds for each question</label><input id="og-per" type="number" min={5} max={300} style={field} value={per} onChange={e => { setPer(e.target.value); setWindowMin(0) }} /></div>
                <div><label style={label} htmlFor="og-win">Set stays open for (minutes), at least {minWindow}</label>
                  <input id="og-win" type="number" min={minWindow} max={360} style={field} value={window_} onChange={e => setWindowMin(Number(e.target.value))} /></div>
                <div><label style={label} htmlFor="og-lead">Start together countdown</label>
                  <select id="og-lead" style={field} value={lead} onChange={e => setLead(e.target.value)}>{[0, 3, 5, 10, 15, 30].map(n => <option key={n} value={n}>{n === 0 ? 'No countdown (start at once)' : `${n} seconds`}</option>)}</select>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>Every student sees the same countdown and the first question opens for everyone at the same moment.</div></div>
              </div>
            )}

            {step === 2 && (
              <div>
                <h3 style={{ marginTop: 0 }}>Ready to send</h3>
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
                  <div className="sp-stat"><div className="v">{chosen.length}</div><div className="l">Questions</div></div>
                  <div className="sp-stat"><div className="v">{per}s</div><div className="l">Per question</div></div>
                  <div className="sp-stat"><div className="v">{window_}m</div><div className="l">Open for</div></div>
                  <div className="sp-stat"><div className="v">{Number(lead) > 0 ? `${lead}s` : 'None'}</div><div className="l">Countdown</div></div>
                </div>
                <ol style={{ margin: 0, paddingLeft: 20, fontSize: 14, display: 'grid', gap: 4 }}>{chosen.map(q => <li key={q._id}>{q.question}</li>)}</ol>
                <p style={{ fontSize: 12, color: 'var(--text-secondary)' }}>All students get these at once. Live questions pause until the set ends. All questions and answers are saved.</p>
              </div>
            )}

            {error && <p role="alert" style={{ color: 'var(--sp-danger)', fontSize: 13 }}>{error}</p>}
            <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 16 }}>
              <button className="sp-btn" onClick={step === 0 ? onClose : () => setStep(step - 1)}>{step === 0 ? 'Cancel' : 'Back'}</button>
              {step < 2
                ? <button className="sp-btn sp-btn-primary" disabled={step === 0 && !canNext1} onClick={() => { setError(''); setStep(step + 1) }}>Next</button>
                : <button className="sp-btn sp-btn-primary" disabled={busy} onClick={send}>{busy ? 'Sending…' : 'Send to all students'}</button>}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
