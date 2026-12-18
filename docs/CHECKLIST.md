# Spandan: start-up checklist (only the API key is needed)

## 1. One-time setup
- [ ] `backend/.env` has `MONGODB_URI` and `JWT_SECRET` (as before)
- [ ] `backend/.env` has at least ONE AI key: `MINIMAX_API_KEY=...` or `GOOGLE_API_KEY=...` (Gemini) or `OPENAI_API_KEY=...` or `ANTHROPIC_API_KEY=...`
- [ ] Better: TWO keys. If one provider is out of quota, busy or has no key, the app switches to the next one by itself (order: MiniMax, Gemini, OpenAI, Anthropic)
- [ ] Nothing else is required: no model name, no port setting in the frontend, no Redis
- [ ] Optional: `frontend/.env` with `VITE_BASE_PATH=` (empty) for local development

## 2. Start
- [ ] Backend: `npm run dev` (in backend). The log must show:
  - `[flags] answerQueue=off oneGo=on`
  - `[ai] Gemini ready (gemini-...)`  <- if you see `[ai] WARNING: ...` the message says exactly what to fix
- [ ] Frontend: `npm run dev` (in frontend). The proxy finds the backend port from `backend/.env` by itself
- [ ] `http://localhost:<port>/api/health` shows `"ai": {"gemini": "key_found"}` and `"flags": {"oneGo": true}`

## 3. Feature check (about 5 minutes, one teacher and one student browser)
- [ ] Teacher: open a room, press **Send One Go**: the wizard shows **● Gemini ready (...)**
- [ ] Type a topic, choose 3 questions, **Generate**: question cards with the correct answer appear, green note "saved to your room"
- [ ] Old flow (Create Q / Paste & Generate) also generates questions now (no more "gemini-2.0-flash is no longer available")
- [ ] Tick the questions, set 20 s each and a 5 s countdown, **Send to all students**
- [ ] Student (joined the room): countdown, then Question 1 opens
- [ ] Let one question time out and press Skip on another: both show **Missed**
- [ ] Main Quiz End summary, **Retry Round** with only the missed ones, **Final Submit**
- [ ] "Quiz Completed Successfully", then back to the session screen after 2 s; Available Activities card is there
- [ ] Teacher live panel: Joined / Started / Main round done / Retry / Submitted bars move; per-question table fills; **End now** works
- [ ] After the set closes: live "Create Q" works again, leaderboard and results update
- [ ] Refresh the student page in the middle of a question: same question, timer not reset
- [ ] Dark and light theme both readable

## 4. If something fails
| Symptom | Meaning |
|---|---|
| `[ai] WARNING: no MINIMAX_API_KEY or GOOGLE_API_KEY` | add a key to `backend/.env`, restart backend |
| "Gemini free-tier daily limit reached (resets in about N hours)" | the free tier allows about 20 requests a day per model. Add a second provider key (it is used automatically), enable billing, or use a new key |
| "MiniMax key missing" / `MiniMax API key not configured` | `MINIMAX_API_KEY=` is empty in `backend/.env` |
| "Gemini rejected the API key" | key typed wrongly, has quotes/spaces, or the Generative Language API is not enabled for it |
| "Gemini quota reached" | wait a minute or use another key |
| "Could not reach Gemini" | the server has no internet access |
| Student never gets the questions | frontend proxy: restart `npm run dev` after any `.env` change |

## Where to get a key (about 2 minutes each)
- **Gemini:** https://aistudio.google.com/apikey -> Create API key -> paste into `GOOGLE_API_KEY=`. Free tier is small (about 20 requests a day per model); billing removes the limit.
- **MiniMax:** log in at https://platform.minimax.io -> API keys -> create key -> `MINIMAX_API_KEY=`. A key from the China platform (platform.minimaxi.com) also needs `MINIMAX_BASE_URL=https://api.minimaxi.com`. The account needs balance.
- **OpenAI:** https://platform.openai.com/api-keys -> `OPENAI_API_KEY=`
- **Anthropic:** https://console.anthropic.com -> API keys -> `ANTHROPIC_API_KEY=`
(Sites change their menus now and then; the .env variable names above are what the app reads.)
