import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchCurrentSet } from '../lib/oneGoApi.js'
import { betterSample } from '../lib/clockOffset.js'

// Keeps the device in step with the server: fetches the room's current One Go set (ETag => repeated
// calls are cheap 304s) when the teacher sends it (socket), after a reconnect, when the tab becomes
// visible again and every 15 s, so a missed socket message never loses the set. Also estimates the
// server clock offset (fastest round trip wins) so deadlines are the same for everyone.
export const POLL_MS = 15000

export default function useOneGo({ roomId, socket, enabled }) {
  const [set, setSet] = useState(null)
  const [ready, setReady] = useState(false)
  const offsetRef = useRef(0), bestRef = useRef(null), etagRef = useRef(null)
  const serverNow = useCallback(() => Date.now() + offsetRef.current, [])

  const refresh = useCallback(async () => {
    if (!enabled || !roomId) return
    try {
      const r = await fetchCurrentSet(roomId, etagRef.current)
      if (r.disabled) return
      // A 304 carries no fresh body, so its time can be stale; never let it move the clock by seconds.
      const cur = bestRef.current
      if (r.sample && (!cur || !r.notModified || Math.abs(r.sample.offset - cur.offset) < 2000)) { bestRef.current = betterSample(cur, r.sample); offsetRef.current = bestRef.current.offset }
      if (!r.notModified) { etagRef.current = r.etag || null; setSet(r.set) }
      setReady(true)
    } catch { /* offline: keep what we already have */ }
  }, [enabled, roomId])

  useEffect(() => {
    if (!enabled) return
    refresh()
    const id = setInterval(refresh, POLL_MS)
    const onVisible = () => { if (document.visibilityState === 'visible') refresh() }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('online', refresh)
    socket?.on('one-go:started', refresh); socket?.on('one-go:closed', refresh); socket?.on('connect', refresh)
    return () => {
      clearInterval(id)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('online', refresh)
      socket?.off('one-go:started', refresh); socket?.off('one-go:closed', refresh); socket?.off('connect', refresh)
    }
  }, [enabled, refresh, socket])

  return { set, ready, serverNow, refresh }
}
