import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// The dev proxy must point at the port the backend really listens on. Read PORT from backend/.env so
// nothing has to be configured twice (the backend itself defaults to 3001 when PORT is not set).
function backendPort() {
  try {
    const m = /^\s*PORT\s*=\s*["']?(\d+)/m.exec(readFileSync(resolve(process.cwd(), '../backend/.env'), 'utf8'))
    if (m) return m[1]
  } catch { /* no backend/.env next to this folder */ }
  return '3001'
}

export default defineConfig(({ mode }) => {
  // Resolve the base path from .env (loadEnv) OR the shell env (process.env, for CI overrides).
  // NOTE: the config previously read only `process.env.VITE_BASE_PATH`, but Vite does NOT load
  // .env files into process.env for the config — only into import.meta.env for the app. So the
  // base silently fell back to './' (relative), and deep-link hard-refresh (e.g.
  // /spandan/student/session/XXXX) broke with a "MIME type text/html" error because relative
  // asset URLs resolved to a nested path nginx served index.html for. loadEnv fixes it.
  const env = loadEnv(mode, process.cwd(), '')
  const rawBase = process.env.VITE_BASE_PATH || env.VITE_BASE_PATH
  const base = rawBase
    ? '/' + rawBase.replace(/^\//, '').replace(/\/+$/, '') + '/'
    : './'

  return {
    plugins: [react()],
    root: '.',
    base,
    build: {
      outDir: '../dist',
      emptyOutDir: true
    },
    server: {
      port: 5173,
      // Dev proxy. The backend port is read from backend/.env (PORT); override with VITE_PROXY_TARGET. Both the plain paths (VITE_BASE_PATH empty) and the
      // base-path forms (VITE_BASE_PATH=/spandan) are forwarded, with the base path stripped, so the
      // REST calls AND the WebSocket reach the backend whichever way .env is set.
      proxy: (() => {
        const target = process.env.VITE_PROXY_TARGET || env.VITE_PROXY_TARGET || `http://localhost:${backendPort()}`
        const bp = rawBase ? '/' + rawBase.replace(/^\//, '').replace(/\/+$/, '') : ''
        const strip = (path) => (bp && path.startsWith(bp + '/') ? path.slice(bp.length) : path)
        const rules = {
          '/api': { target, changeOrigin: true },
          '/socket.io': { target, ws: true, changeOrigin: true }
        }
        if (bp) {
          rules[bp + '/api'] = { target, changeOrigin: true, rewrite: strip }
          rules[bp + '/socket.io'] = { target, ws: true, changeOrigin: true, rewrite: strip }
        }
        return rules
      })()
    }
  }
})
