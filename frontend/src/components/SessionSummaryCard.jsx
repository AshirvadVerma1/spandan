import React from 'react'
import { CircleCheck, Lightbulb, Mountain, Sparkles, TriangleAlert } from 'lucide-react'
import { COLORS, textTone } from './InsightCharts'
import { SectionHeader, cardStyle } from './InsightUI'

// "Classroom Copilot" — teacher-only plain-language reading of the numbers below it. Purely
// presentational: `summary` is built server-side (services/sessionSummaryService.js) and arrives
// inside the teacher insights payload. Renders nothing without it.

const sub = { margin: '0 0 8px', fontSize: '13px', fontWeight: 700, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em' }
const none = { margin: 0, fontSize: '13px', color: 'var(--text-secondary)' }

function Chips({ items, color, empty }) {
  if (!items?.length) return <p style={none}>{empty}</p>
  return (
    <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
      {items.map((q) => (
        <li key={q.id ?? q.label} style={{ padding: '5px 12px', borderRadius: 999, fontSize: '13px', fontWeight: 700, color: textTone(color), background: `color-mix(in srgb, ${color} 12%, transparent)`, border: `1px solid color-mix(in srgb, ${color} 30%, transparent)` }}>
          {q.label} ({q.correctRate}%)
        </li>
      ))}
    </ul>
  )
}

export default function SessionSummaryCard({ summary, isMobile }) {
  if (!summary) return null
  const { strengths = [], struggles = [], hardestQuestion, participationHealth, recommendation } = summary
  const two = { display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: '20px', marginBottom: '18px' }
  return (
    <div data-testid="session-summary" className="insight-card" style={cardStyle(isMobile)}>
      <SectionHeader icon={Sparkles} tint="#8b5cf6" title="Classroom Copilot" hint="A quick read of this session, worked out from the numbers below." />
      <div style={two}>
        <div>
          <h3 style={sub}><CircleCheck size={14} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 6 }} />Students understood</h3>
          <Chips items={strengths} color={COLORS.good} empty="No question reached 75% correct." />
        </div>
        <div>
          <h3 style={sub}><TriangleAlert size={14} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 6 }} />Students struggled</h3>
          <Chips items={struggles} color={COLORS.critical} empty="No question was at or below 40% correct." />
        </div>
      </div>
      <div style={two}>
        <div>
          <h3 style={sub}><Mountain size={14} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 6 }} />Most difficult question</h3>
          {hardestQuestion
            ? <p style={{ margin: 0, fontSize: '15px', fontWeight: 600, color: 'var(--text-primary)' }}>{hardestQuestion.label} · {hardestQuestion.correctRate}% correct</p>
            : <p style={none}>Not enough answers yet.</p>}
        </div>
        {participationHealth?.message && (
          <div>
            <h3 style={sub}>Participation</h3>
            <p style={{ margin: 0, fontSize: '15px', fontWeight: 600, color: 'var(--text-primary)' }}>{participationHealth.message} <span style={{ fontWeight: 400, color: 'var(--text-secondary)' }}>({participationHealth.rate}% answered)</span></p>
          </div>
        )}
      </div>
      {recommendation && (
        <div style={{ display: 'flex', gap: '10px', alignItems: 'flex-start', padding: '12px 14px', borderRadius: 12, background: 'color-mix(in srgb, var(--accent) 8%, transparent)', border: '1px solid color-mix(in srgb, var(--accent) 22%, transparent)' }}>
          <Lightbulb size={18} aria-hidden="true" style={{ flexShrink: 0, marginTop: 1, color: 'var(--accent)' }} />
          <div>
            <h3 style={{ ...sub, margin: '0 0 2px' }}>Recommendation</h3>
            <p style={{ margin: 0, fontSize: '15px', color: 'var(--text-primary)' }}>{recommendation}</p>
          </div>
        </div>
      )}
    </div>
  )
}
