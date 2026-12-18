// Run:  node scripts/check-transcription.mjs      Tells you exactly why live transcription is not working.
import { spawnSync } from 'node:child_process'
const ok = (m) => console.log('  OK   ' + m), bad = (m) => console.log('  FAIL ' + m)
const url = process.env.TRANSCRIPTION_SERVICE_URL || 'http://127.0.0.1:3003'
const py = (process.platform === 'win32' ? ['python', 'py', 'python3'] : ['python3', 'python']).find(c => spawnSync(c, ['--version'], { stdio: 'ignore' }).status === 0)
console.log('1. Python');            py ? ok(`found: ${py}`) : bad('Python 3 not found. Install from python.org and tick "Add to PATH".')
if (py) { console.log('2. faster-whisper'); spawnSync(py, ['-c', 'import faster_whisper'], { stdio: 'ignore' }).status === 0 ? ok('installed') : bad(`missing. Run:  ${py} -m pip install -r backend/requirements.txt`) }
console.log(`3. Service at ${url}`)
try {
  const h = await (await fetch(`${url}/health`, { signal: AbortSignal.timeout(3000) })).json()
  ok(`reachable, model=${h.model}, loaded=${h.loaded}`)
  if (h.error) bad(`model failed to load: ${h.error}`)
  else if (!h.loaded) console.log('  ...  still loading the model (first start downloads it). Wait and run this again.')
} catch (e) { bad(`not reachable (${e.cause?.code || e.message}). Start it:  cd backend && ${py || 'python'} transcription_server.py`) }
console.log('4. Google backup');     (process.env.GOOGLE_API_KEY || '').trim() ? ok('GOOGLE_API_KEY set in this shell') : console.log('  info set GOOGLE_API_KEY in backend/.env: used automatically when Whisper is down')
