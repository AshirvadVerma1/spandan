import React from 'react'

// Teacher: a compact live overview of the session. Numbers come from state the page already has.
export default function SessionOverview({ students, activePolls, responses }) {
  const Stat = ({ v, l }) => <div className="sp-stat"><div className="v">{v}</div><div className="l">{l}</div></div>
  return (
    <div data-tour="session-overview" style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 20 }}>
      <Stat v={students} l="Students in session" />
      <Stat v={activePolls} l="Active polls" />
      <Stat v={responses} l="Responses" />
      <Stat v={<span style={{ fontSize: 16 }}><span className="sp-live-dot" />Live</span>} l="Leaderboard updates" />
    </div>
  )
}
