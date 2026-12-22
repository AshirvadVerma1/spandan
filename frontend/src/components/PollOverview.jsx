import React from 'react'

// After a segment: ONE card. What the poll is made of, a preview of every question, one Launch button.
const TYPES = [['MCQ', 'MCQ', '#2563eb'], ['TF', 'True / False', '#0d9488'], ['MSQ', 'MSQ', '#7c3aed']]
const css = `
.po-back{position:fixed;inset:0;background:rgba(15,23,42,.6);backdrop-filter:blur(4px);display:flex;align-items:center;justify-content:center;z-index:1000;padding:16px}
.po-card{width:min(680px,100%);max-height:92vh;display:flex;flex-direction:column;background:var(--bg-card,#fff);color:var(--text-primary,#111827);border-radius:24px;box-shadow:0 30px 80px rgba(2,6,23,.4);overflow:hidden}
.po-head{background:linear-gradient(135deg,#1e3a8a,#3b82f6);color:#fff;padding:18px 22px;display:flex;justify-content:space-between;align-items:center}
.po-x{border:1px solid rgba(255,255,255,.5);background:transparent;color:#fff;border-radius:999px;width:34px;height:34px;cursor:pointer}
.po-mix{display:flex;gap:10px;flex-wrap:wrap;padding:14px 22px 6px}
.po-pill{display:flex;align-items:center;gap:8px;border:1px solid var(--border-color,#e5e7eb);border-radius:14px;padding:8px 14px;font-size:14px}
.po-list{overflow:auto;padding:6px 22px 4px;flex:1}
.po-q{border-top:1px solid var(--border-color,#e5e7eb);padding:11px 0;font-size:14px}
.po-opt{margin:3px 0 0 22px;font-size:13px;color:var(--text-secondary,#6b7280)}
.po-opt.ok{color:#059669;font-weight:600}
.po-foot{padding:14px 22px 20px}
.po-go{width:100%;padding:14px;border:0;border-radius:12px;background:linear-gradient(135deg,#1e3a8a,#3b82f6);color:#fff;font-weight:700;font-size:16px;cursor:pointer}
.po-go:disabled{opacity:.6;cursor:wait}
`
const duration = (s) => s < 60 ? `${s} sec` : `${Math.ceil(s / 60)} min`

export default function PollOverview({ questions, onLaunch, onClose, busy = false, error = '', seconds = 30 }) {
  const label = Object.fromEntries(TYPES.map(([k, n]) => [k, n]))
  return (
    <div className="po-back" role="dialog" aria-modal="true" aria-label="Poll overview">
      <style>{css}</style>
      <div className="po-card">
        <div className="po-head">
          <div>
            <div style={{ fontWeight: 800, fontSize: 20 }}>New poll is ready</div>
            <div style={{ fontSize: 13, opacity: .9 }}>{questions.length} {questions.length === 1 ? 'question' : 'questions'} · about {duration(questions.length * seconds)} to answer</div>
          </div>
          <button className="po-x" disabled={busy} onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="po-mix">
          {TYPES.map(([key, name, color]) => {
            const n = questions.filter(q => q.type === key).length
            return n ? <div className="po-pill" key={key}><span style={{ width: 10, height: 10, borderRadius: 10, background: color }} />{name}<b>{n}</b></div> : null
          })}
        </div>
        <div className="po-list">
          {questions.map((q, i) => (
            <div className="po-q" key={q.id || i}>
              <div><b>{i + 1}.</b> <span style={{ fontSize: 11, opacity: .7 }}>{label[q.type]}</span><br />{q.question}</div>
              {(q.options || []).map((o, j) => <div key={j} className={`po-opt${o.isCorrect ? ' ok' : ''}`}>{o.isCorrect ? '✓' : '•'} {o.text}</div>)}
            </div>
          ))}
        </div>
        <div className="po-foot">
          {busy && <p role="status" style={{ fontSize: 13, margin: '0 0 8px' }}>Launching…</p>}
          {error && <p role="alert" style={{ color: '#dc2626', fontSize: 13, margin: '0 0 8px' }}>{error}</p>}
          <button className="po-go" disabled={busy} onClick={onLaunch}>Launch poll</button>
        </div>
      </div>
    </div>
  )
}
