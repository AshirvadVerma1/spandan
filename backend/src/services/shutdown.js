// PR-1 — ordered graceful shutdown.
//   SIGTERM/SIGINT → stop accepting connections → let in-flight requests finish (max timeoutMs)
//   → run cleanup steps (flush buffers / queue, close Socket.IO, close Mongo) → exit 0.
// A hard timer exits anyway, so a shutdown can never hang a deploy.

export function createShutdown({ server, onClosing, steps = [], timeoutMs = 10000, exit = (c) => process.exit(c), log = console.log }) {
  let started = false
  return async function shutdown(signal = 'SIGTERM') {
    if (started) return
    started = true
    log(`[shutdown] ${signal} received — draining (max ${timeoutMs} ms)`)
    const hard = setTimeout(() => { log('[shutdown] time limit reached — forcing exit'); exit(0) }, timeoutMs)
    if (typeof hard.unref === 'function') hard.unref()
    try {
      // 1+2. stop accepting new connections; the callback fires once in-flight requests are done.
      await new Promise((resolve) => {
        if (!server || typeof server.close !== 'function') return resolve()
        server.close(() => resolve())
        if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections()
        // long-lived connections (WebSockets) would keep close() waiting until the hard timer, so the
        // caller disconnects them here; in-flight plain HTTP requests are still allowed to finish.
        try { onClosing?.() } catch (e) { log(`[shutdown] onClosing failed: ${e?.message}`) }
      })
      // 3. cleanup steps, in order. A failing step is logged but never blocks the next one.
      for (const [name, fn] of steps) {
        try { await fn() } catch (e) { log(`[shutdown] step "${name}" failed: ${e?.message}`) }
      }
    } finally {
      clearTimeout(hard)
      log('[shutdown] done')
      exit(0)
    }
  }
}
