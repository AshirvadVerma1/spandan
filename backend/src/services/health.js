// PR-1 — health payloads. Pure builders: callers pass the state in, so they are unit-testable.
// /api/health keeps EVERY legacy field (status, version, timestamp, mongodb) and only adds new ones.
// /api/health/ready is for the deploy script: 503 when Mongo (or Redis, when configured) is not ready.

export function redisState({ configured, ready }) {
  if (!configured) return 'disabled'
  return ready ? 'connected' : 'down'
}

export function buildHealth({ version, mongoReadyState, redis, flags, commit, uptimeSec, queueDepth, now = new Date() }) {
  const body = {
    status: 'ok',
    version,
    timestamp: now.toISOString(),
    mongodb: mongoReadyState === 1 ? 'connected' : 'disconnected',
    redis,
    commit: commit || 'unknown',
    uptimeSec: Math.round(uptimeSec),
    flags
  }
  if (typeof queueDepth === 'number') body.answerQueueDepth = queueDepth
  return body
}

export function buildReadiness({ mongoReadyState, redis }) {
  const mongoOk = mongoReadyState === 1
  const redisOk = redis === 'disabled' || redis === 'connected'
  const ready = mongoOk && redisOk
  return {
    ready,
    statusCode: ready ? 200 : 503,
    body: {
      status: ready ? 'ready' : 'not_ready',
      mongodb: mongoOk ? 'connected' : 'disconnected',
      redis
    }
  }
}
