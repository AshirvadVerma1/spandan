// Starts the optional local Whisper service (backend/transcription_server.py, port 3003) next to the API and the
// frontend, ONLY if Python and faster-whisper are already installed. Nothing is downloaded or installed here.
// Without it the app still transcribes through Sarvam / Google when SARVAM_API_KEY / GOOGLE_API_KEY is set.
// To install Whisper once:  python -m pip install -r backend/requirements.txt
import { spawn, spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const backend = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), 'backend')
const tag = '[transcription]'
const python = (process.platform === 'win32' ? ['python', 'py', 'python3'] : ['python3', 'python'])
  .find(c => spawnSync(c, ['--version'], { stdio: 'ignore' }).status === 0)

if (!python || spawnSync(python, ['-c', 'import faster_whisper'], { stdio: 'ignore' }).status !== 0) {
  console.log(`${tag} local Whisper is not installed: skipped (Sarvam / Google transcription still works). To add it: python -m pip install -r backend/requirements.txt`)
  process.exit(0)
}

const child = spawn(python, [path.join(backend, 'transcription_server.py')], { cwd: backend, stdio: 'inherit', env: { ...process.env, PYTHONUNBUFFERED: '1' } })
child.on('exit', code => { console.log(`${tag} service stopped (code ${code})`); process.exit(0) })
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { child.kill(); process.exit(0) })
