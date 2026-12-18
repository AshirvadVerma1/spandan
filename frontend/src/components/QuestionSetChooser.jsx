import React from 'react'

// After Generate Q: show only the two options. One tap launches that set to students.
const TYPES = [['MCQ', 'MCQ', '#2563eb'], ['TF', 'True / False', '#0d9488'], ['MSQ', 'MSQ', '#7c3aed']]
const THEME = { A: ['#1e3a8a', '#3b82f6'], B: ['#5b21b6', '#a855f7'] }
const css = `
.qs-back{position:fixed;inset:0;background:rgba(15,23,42,.6);backdrop-filter:blur(4px);display:flex;align-items:center;justify-content:center;z-index:1000;padding:16px}
.qs-card{width:min(600px,100%);max-height:92vh;overflow:auto;background:var(--bg-card,#fff);color:var(--text-primary,#111827);border-radius:24px;padding:22px;box-shadow:0 30px 80px rgba(2,6,23,.4)}
.qs-grid{display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(230px,1fr))}
.qs-set{border:1px solid var(--border-color,#e5e7eb);border-radius:20px;overflow:hidden;display:flex;flex-direction:column;transition:transform .15s,box-shadow .15s}
.qs-set:hover{transform:translateY(-3px);box-shadow:0 14px 30px rgba(15,23,42,.16)}
.qs-head{color:#fff;padding:16px 18px;display:flex;justify-content:space-between;align-items:center}
.qs-row{display:flex;align-items:center;gap:10px;padding:7px 0;font-size:14px}
.qs-row b{margin-left:auto;font-size:16px}
.qs-pick{margin:0 16px 16px;padding:13px;border:0;border-radius:12px;color:#fff;font-weight:700;font-size:15px;cursor:pointer}
.qs-pick:disabled{opacity:.6;cursor:wait}
.qs-x{border:1px solid var(--border-color,#e5e7eb);background:transparent;color:inherit;border-radius:999px;width:34px;height:34px;cursor:pointer}
`
const duration = (s) => s < 60 ? `${s} sec` : `${Math.ceil(s / 60)} min`

export default function QuestionSetChooser({ sets, onLaunch, onClose, busy = false, error = '', seconds = 30 }) {
  return (
    <div className="qs-back" role="dialog" aria-modal="true" aria-label="Choose an option">
      <style>{css}</style>
      <div className="qs-card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
          <h3 style={{ margin: 0, fontSize: 19 }}>Launch a set</h3>
          <button className="qs-x" disabled={busy} onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="qs-grid">
          {['A', 'B'].filter(t => sets[t]?.length).map(t => {
            const gradient = `linear-gradient(135deg, ${THEME[t][0]}, ${THEME[t][1]})`
            return (
              <div className="qs-set" key={t}>
                <div className="qs-head" style={{ background: gradient }}>
                  <div style={{ fontWeight: 800, fontSize: 20 }}>Option {t}</div>
                  <div style={{ textAlign: 'right', fontSize: 12 }}>
                    <div style={{ fontWeight: 800, fontSize: 24, lineHeight: 1 }}>{sets[t].length}</div>
                    {sets[t].length === 1 ? 'question' : 'questions'}
                  </div>
                </div>
                <div style={{ padding: '10px 18px 14px' }}>
                  {TYPES.map(([key, name, color]) => (
                    <div className="qs-row" key={key}>
                      <span style={{ width: 10, height: 10, borderRadius: 10, background: color }} />{name}
                      <b>{sets[t].filter(q => q.type === key).length}</b>
                    </div>
                  ))}
                  <div style={{ fontSize: 12, color: 'var(--text-secondary,#6b7280)', marginTop: 6 }}>About {duration(sets[t].length * seconds)} to answer</div>
                </div>
                <button className="qs-pick" style={{ background: gradient, marginTop: 'auto' }} disabled={busy} onClick={() => onLaunch(t)}>Launch Option {t}</button>
              </div>
            )
          })}
        </div>
        {busy && <p role="status" style={{ fontSize: 13 }}>Launching…</p>}
        {error && <p role="alert" style={{ color: '#dc2626', fontSize: 13 }}>{error}</p>}
      </div>
    </div>
  )
}
