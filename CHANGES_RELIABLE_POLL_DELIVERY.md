# Spandan changes

## Live poll
Unchanged. The teacher launches one question, students answer it, exactly as before.

## One Go (new, replaces the earlier "block mode", which is removed)
Teacher: **Send One Go** button (room page) -> pick 2..10 approved questions, seconds per question, how long the set stays open.
Student flow (all on the device, nothing is sent until the end):
```
Main Quiz:   Q1 ✓   Q2 Missed   Q3 ✓   Q4 Missed   Q5 ✓
Main Quiz End  (summary)
Retry Round:  Q2, Q4   (only the missed ones, once)
Final Submit  -> ALL answers in ONE request
```
- A question is Missed when its timer ends or the student presses Skip.
- Answers, round and the absolute deadline are kept in localStorage: a refresh gives no extra time and loses nothing.
- Final Submit has a small random delay and retries with backoff; if the network is down the answers stay on the device and the student presses Final Submit again. If the set is about to close, answers are sent automatically.
- Server load: one request per student instead of one per question; with ANSWER_QUEUE=on (Redis) they are also written to MongoDB in groups.
- While a set is open, live questions are paused (one mode at a time). Teacher: End now.
- Backend: routes/oneGo.js (`/api/one-go`, `/api/one-go/current`, `/api/one-go/:id/end`, `POST /api/responses/batch`), services/oneGoService.js. Flag `ONE_GO` (ON by default, `ONE_GO=off` removes it). Works without Redis (single-instance mode).
- Frontend: OneGoRunner.jsx, OneGoDialog.jsx, lib/oneGoMachine.js, lib/oneGoApi.js, hooks/useOneGo.js.

## Kept from the earlier work
Feature flags, /api/health + /api/health/ready, graceful shutdown, CI contract job, health-checked deploy with rollback (docs/RELEASE.md), the answer queue + backpressure + client retry (ANSWER_QUEUE), shared scoring (services/scoring.js).

## Removed
Block mode (timed one-by-one blocks, same-time open, order lock), the offline outbox / late-sync window, BLOCK_MODE / OFFLINE_SYNC / BLOCK_MODE_ROOMS flags.

## Dev fix
vite.config.js proxies /api and /socket.io (and the /spandan/... forms) to http://localhost:7001 (VITE_PROXY_TARGET to change); socketStore builds its path from VITE_BASE_PATH. Local dev: `VITE_BASE_PATH=` (empty).

## Tests
Backend: featureFlags, health, shutdown, scoring contract, answerQueue, oneGoService, flagsOff smoke. Frontend: oneGoMachine, postWithRetry.

## UI / UX enhancement
- `frontend/src/ui-enhance.css` (imported last in main.jsx; delete the import to revert): new Dark theme (#0B0F19 / #111827 / #1E293B, blue/purple accents, white text) and Light theme (#F8FAFC / #FFFFFF / #E2E8F0), glass cards, rounded corners, soft shadows, gradient accents, animations (slide on question change, pulse on selection, soft red when the timer is ending; all disabled for prefers-reduced-motion).
- Question screen: "Question 3 of 5", progress bar with % complete, mm:ss timer, lettered option cards (A, B, C, D) instead of radio buttons.
- Completion flow: Final Submit -> "Quiz Completed Successfully" (Questions, Answered, Participation, per-question summary) -> auto redirect after 2 s -> student session screen. Correct counts are NOT shown at that moment on purpose (the server never sends correct answers before the set closes).
- Student session screen: "Available Activities" card: Polls (n), Results (jumps to Past Questions), Leaderboard (jumps to the leaderboard).
- Teacher page: Session Overview strip (students in session, active polls, responses, leaderboard live).

## AI generation + live monitor (this round)
- Teacher wizard (Questions, Timing, Send) with **Generate with Gemini**; questions are saved to MongoDB before sending. See docs/ONE_GO.md.
- Start-together countdown (`leadSec`), so every device opens Q1 at the same server moment.
- Teacher **One Go live panel**: plain-language status, student funnel (joined, started, main done, retry, submitted), per-question answered/correct, activity log, End now.
- New endpoints: `POST /api/one-go/generate`, `GET /api/one-go/:id/status`, `POST /api/one-go/:id/progress`.

## Gemini fix round
- New `backend/src/services/geminiQuiz.js`: reads the key at call time, works from a short topic or notes, tries several Gemini models (retired models no longer break it), forces JSON output, validates every question, and returns readable errors (missing key, rejected key, quota, timeout, no network). Only `GOOGLE_API_KEY` in `backend/.env` is needed.
- `unhandledRejection` is logged instead of crashing the server.
- Wizard question-generation UI: topic chips, count stepper, difficulty switch, generating skeletons with a timer, question preview cards with the correct answer and "Why?", Select all / Clear, Regenerate, and clear setup / error panels.

## Model-retirement fix (screenshot: "gemini-2.0-flash is no longer available")
- The old Generate flow had `gemini-2.0-flash` hard-coded. It now uses the shared `callGemini` helper in `services/geminiQuiz.js`.
- Models are discovered from Google (`ListModels`) for the key in use, newest Flash first, with static fallbacks; the last working model is remembered; GEMINI_MODEL is optional.
- `GEMINI_API_KEY` is accepted as well as `GOOGLE_API_KEY`.
- Wizard shows "Gemini ready (model)" or the exact problem; backend logs `[ai] ...` at start; `/api/health` has `ai.gemini`.
- Vite dev proxy reads the backend PORT from `backend/.env` (no manual port setting).
- See docs/CHECKLIST.md.

## Quota / fallback / delivery / transcription round
- **AI fallback** (`services/aiProviders.js`): MiniMax, Gemini, OpenAI, Anthropic are tried in turn (asked-for first); one failure no longer stops generation. Used by One Go and by the old Generate button. A missing provider key is skipped, not an error.
- **Gemini daily quota** (free tier, 20 requests/day/model): not retried on the same model (that wasted 6 requests); the next model, which has its own quota, is tried; the message says when it resets.
- **MiniMax** (`services/minimaxQuiz.js`): errors reported inside HTTP 200, `<think>` text, token limit, region (`MINIMAX_BASE_URL`), model fallback.
- **Instant delivery**: One Go default has no countdown (optional 3-30 s); the four Redis writes run in parallel; students are told BEFORE housekeeping; room/membership lookups are cached for the moment all students fetch together; the live-launch "is a set open" check is memoised so a live poll never waits on it.
- **Transcription** (`transcription_server.py`): language auto-detect (was fixed to English, so Hindi/Hinglish failed), silence skipped (no invented sentences), proper WAV parsing + resampling, errors returned as HTTP errors (was 200 with an error field), Node timeout 30 s -> 120 s, audio limit 10 MB -> 60 MB, frontend retries a failed chunk 3 times. See backend/.env.example.
- 401/403 from an AI provider are never forwarded to the browser (they looked like a logout).
