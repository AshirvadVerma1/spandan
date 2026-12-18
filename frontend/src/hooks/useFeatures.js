import { useEffect, useState } from 'react'
import { fetchFeatures } from '../lib/oneGoApi.js'

// Which new features are ON. Everything defaults to OFF until the server says otherwise.
export default function useFeatures(roomId) {
  const [features, setFeatures] = useState({ answerQueue: false, oneGo: false })
  useEffect(() => {
    if (!roomId) return
    let alive = true
    fetchFeatures().then(f => { if (alive) setFeatures(f) })
    return () => { alive = false }
  }, [roomId])
  return features
}
