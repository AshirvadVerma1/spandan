# Release runbook

## What the deploy job does (PR-1)
1. Remembers the running commit (`PREV`).
2. `git pull`, install, build, `pm2 reload all --update-env` with `GIT_SHA` set (shown in `/api/health`).
3. Polls `GET /api/health/ready` for up to 60 s (503 until MongoDB — and Redis, when `REDIS_URL` is set — are ready).
4. If the build, the reload or the health check fails: checks out `PREV`, rebuilds, reloads and **fails the job**.

`pm2 reload` is zero-downtime only in **cluster** mode; in fork mode it behaves like a restart. The health check and rollback protect the release either way.

## Manual rollback
```bash
cd /var/www/spandan
git log --oneline -5            # pick the last good commit
git checkout -f <good-commit>
npm install --no-audit --no-fund && npm run build
GIT_SHA=$(git rev-parse --short HEAD) npx pm2 reload all --update-env
curl -fsS http://127.0.0.1:3001/api/health/ready
```

## Feature flags
| Flag | Default | Needs | Switch off with |
|---|---|---|---|
| `ANSWER_QUEUE` | OFF | Redis | `ANSWER_QUEUE=off` + reload. The worker keeps draining entries already queued. |
| `ONE_GO` | ON | nothing (uses process memory without Redis; with `REDIS_URL` set it needs Redis ready) | `ONE_GO=off` + reload. The One Go endpoints answer 404; the live poll is unchanged. |

`/api/health` shows the state of each flag (`flags`) and the queue depth (`answerQueueDepth`, queue on only).

## Per-PR checklist
- [ ] All tests green, including the **Contract Tests** job.
- [ ] After deploy, `/api/health` shows the flag as `false`.
- [ ] Staging rehearsal done (and the rollback tried at least once for PR-1).
- [ ] Canary room ON, watched for one full class, then widened.

## Redis requirements (decision D-1)
Streams need Redis >= 5; `XAUTOCLAIM` needs >= 6.2. Recommended: AOF `everysec` and a `noeviction` policy.
