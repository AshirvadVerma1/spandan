# One Go: AI-generated live quiz for the whole class

## Purpose
The teacher generates questions with an AI model (Gemini), reviews them and sends them to every student at the same moment. Students work on their own device, retry missed questions and press **Final Submit** once. The teacher sees exactly what is happening, live. Everything is saved.

## Teacher flow
1. **Send One Go** (room page) opens a 3-step wizard.
2. **Questions:** *Generate with Gemini* (type a topic or paste text, choose 2-10 questions and difficulty) or *Pick existing* approved questions. Generated questions are **saved to the room immediately** as approved questions, so they can be reused later.
3. **Timing:** seconds per question, how long the set stays open, and the **start-together countdown** (0-30 s).
4. **Send:** summary, then *Send to all students*.
5. The **One Go live panel** on the room page shows, refreshed every 3 s:
   - status (Starting / Live / Closing / Closed), a countdown and an **End now** button;
   - one plain sentence, e.g. "38 of 87 students started. 12 finished the main round, 3 are retrying, 5 submitted. Closes in 07:42.";
   - the student funnel: Joined, Started, Main round done, Retry round, Submitted;
   - per question: how many answered and the % correct;
   - an activity log (sent, countdown finished, first submission, half submitted, all submitted, closed).

## Student flow
Lobby countdown (everyone's first question opens at the same server moment) -> Main Quiz (one question at a time with its own timer; time over or Skip = Missed) -> Main Quiz End summary -> Retry Round (missed questions only, once) -> Final Submit (all answers in one request) -> "Quiz Completed Successfully" -> back to the session screen after 2 s.

## Why there is no timing lag
- Questions are generated and saved **before** sending; sending is only a small socket message plus one cached fetch.
- A server-clock offset is measured on every device, so all devices unlock at the same `startAt`.
- Deadlines are absolute server times: a refresh or a sleeping tab never gives extra time.
- Answers go to the server once, with a small random delay and retry/backoff; optional Redis queue + backpressure absorbs the burst.

## What is saved
| Data | Where |
|---|---|
| Generated questions (text, options, correct answer, explanation) | MongoDB `questions` (approved, room's questions) |
| Every student answer, points and time | MongoDB `responses` (unique per room, question, student; first answer wins) |
| The set itself and live progress counters | Temporary (Redis, or process memory without Redis); expires automatically |

## API
| Method and path | Who | Purpose |
|---|---|---|
| `POST /api/one-go/generate` | teacher (room owner) | `{roomId, sourceText, numQuestions 2-10, difficulty, provider?}` -> generates with the existing question service (Gemini = `google`), saves, returns questions |
| `POST /api/one-go` | teacher | `{roomId, questionIds, perQuestionSec, windowSec, leadSec}` -> sends the set (`201`), socket `one-go:started {setId, startAt}` |
| `POST /api/one-go/:id/end` | teacher | closes now |
| `GET /api/one-go/current?roomId=` | member | the room's set (ETag/304, server time, own stored answers, own token) |
| `POST /api/one-go/:id/progress` | student | `{token, phase}`, phase is one of joined, started, main_end, retry, final, submitted |
| `GET /api/one-go/:id/status` | teacher | live monitor data (counters, per-question answered/correct) |
| `POST /api/responses/batch` | student | Final Submit: `{setId, token, answers:[{questionId, selectedOptions, elapsedMs}]}` |
| `GET /api/features` | any user | `{answerQueue, oneGo, aiProviders}` |

## Configuration
| Variable | Default | Meaning |
|---|---|---|
| `MINIMAX_API_KEY` / `GOOGLE_API_KEY` (or `GEMINI_API_KEY`) / `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` | none | Any ONE works; more than one gives automatic fallback (MiniMax, Gemini, OpenAI, Anthropic). Details below for Gemini: |
| `GOOGLE_API_KEY` (or `GEMINI_API_KEY`) | none | Gemini key. **Put it in `backend/.env` and restart: that is all.** Without any AI key the wizard shows setup steps and *Pick existing* only |
| `GEMINI_MODEL` | none | optional. Normally leave it empty: the server asks Google which Flash models this key can use, picks the newest, remembers the one that works, and skips any that were retired (no code change when Google renames models) |
| `ONE_GO` | on | `ONE_GO=off` removes the feature |
| `ONE_GO_MAX_QUESTIONS` | 300 | maximum questions per set (never lower than 300) |
| `ONE_GO_SUBMIT_GRACE_MS` | 30000 | a Final Submit is still accepted this long after closing |
| `ANSWER_QUEUE` | off | Redis queue for answer writes (needs `REDIS_URL`) |

## Security
Correct answers and explanations are never sent to students before the set closes. Students can only submit for their own room (member check), for questions of the set (signed token bound to student and set), once per question. Only the room's owning teacher can generate into a room, send, end or monitor. Generated text has HTML stripped. One generation at a time per room.

## Automatic AI fallback
`services/aiProviders.js` tries the provider the teacher asked for, then the others that have a key. A missing key, a quota limit (Gemini free tier: about 20 requests a day per model), a busy service, a timeout or an unusable answer all move on to the next provider; only when every provider fails does the teacher see one message that says why for each. The wizard tells the teacher which provider answered and why the first one was skipped. The old Create-Question "Generate" button uses the same logic.
