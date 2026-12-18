import React, { useState } from 'react'

// Student session screen: one card with everything the student can open.
//   Polls (n)  -> the active One Go set (or "No active polls")
//   Results    -> scrolls to Past Questions     Leaderboard -> scrolls to the Leaderboard
const jump = (sel) => document.querySelector(sel)?.scrollIntoView({ behavior: 'smooth', block: 'start' })

export default function ActivitiesCard({ pollCount, set, completed }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="sp-glass" data-tour="activities" style={{ padding: 18, marginBottom: 16 }}>
      <div style={{ fontWeight: 800, fontSize: 16, marginBottom: 12 }}>Available Activities</div>
      <div style={{ display: 'grid', gap: 10 }}>
        <button className="sp-activity" onClick={() => setOpen(o => !o)} aria-expanded={open}>
          <span>🎯 Polls ({pollCount})</span><span className="sp-chip">{open ? 'Hide' : 'Open'}</span>
        </button>
        {open && (
          <div className="sp-slide-in" style={{ padding: '4px 4px 8px' }}>
            {set ? (
              <div style={{ padding: 14, borderRadius: 14, border: '1px solid var(--border-color)' }}>
                <b>One Go</b> · {set.questionIds.length} questions · {set.perQuestionSec}s each
                <div style={{ marginTop: 8 }}>{completed ? <span className="sp-chip" style={{ color: 'var(--sp-success)' }}>✓ Completed</span> : <span className="sp-chip">In progress</span>}</div>
              </div>
            ) : <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: 14 }}>No active polls right now. You will see them here as soon as your teacher sends one.</p>}
          </div>
        )}
        <button className="sp-activity" onClick={() => jump('[data-tour="past-questions"]')}><span>📊 Results</span><span className="sp-chip">View</span></button>
        <button className="sp-activity" onClick={() => jump('[data-tour="leaderboard"]')}><span>🏆 Leaderboard</span><span className="sp-chip">View</span></button>
      </div>
    </div>
  )
}
