// Small in-memory fake of the node-redis v4 calls used by answerQueue and blockService.
// Not a test file (no .test.js suffix); imported by the tests.
export function fakeRedis() {
  const kv = new Map()
  const streams = new Map() // key -> { entries: [{id, message}], groups: Map(name -> { pending: Map(id -> {consumer, at, count}), lastIdx }) }
  let seq = 0
  const clock = { now: 1_000_000 }
  const st = (key, make = true) => { if (!streams.has(key) && make) streams.set(key, { entries: [], groups: new Map() }); return streams.get(key) }
  const c = {
    clock, kv, streams, isReady: true,
    async get(k) { return kv.has(k) ? kv.get(k) : null },
    async set(k, v, o = {}) { if (o.NX && kv.has(k)) return null; kv.set(k, v); return 'OK' },
    async del(k) { kv.delete(k); return 1 },
    async incrBy(k, n) { const v = (Number(kv.get(k)) || 0) + n; kv.set(k, String(v)); return v },
    async expire() { return 1 },
    async xAdd(key, id, message) { const s = st(key); const nid = `${clock.now}-${++seq}`; s.entries.push({ id: nid, message: { ...message } }); return nid },
    async xLen(key) { return st(key, false)?.entries.length || 0 },
    async xGroupCreate(key, group) { const s = st(key); if (s.groups.has(group)) throw new Error('BUSYGROUP Consumer Group name already exists'); s.groups.set(group, { pending: new Map(), lastIdx: 0 }) },
    async xReadGroup(group, consumer, { key }, { COUNT }) {
      const s = st(key, false); if (!s) return null
      const g = s.groups.get(group)
      const out = []
      while (g.lastIdx < s.entries.length && out.length < COUNT) {
        const e = s.entries[g.lastIdx++]
        g.pending.set(e.id, { consumer, at: clock.now, count: 1 })
        out.push(e)
      }
      return out.length ? [{ name: key, messages: out }] : null
    },
    async xAck(key, group, ids) { const g = st(key).groups.get(group); for (const id of ids) g.pending.delete(id); return ids.length },
    async xDel(key, ids) { const s = st(key); const set = new Set(ids); const before = s.entries.length; const removedBefore = s.entries.slice(0, st(key).groups.get('writers')?.lastIdx || 0).filter(e => set.has(e.id)).length; s.entries = s.entries.filter(e => !set.has(e.id)); const g = s.groups.get('writers'); if (g) g.lastIdx -= removedBefore; return before - s.entries.length },
    async xAutoClaim(key, group, consumer, minIdle, start, { COUNT }) {
      const s = st(key); const g = s.groups.get(group); const messages = []
      for (const [id, p] of g.pending) {
        if (messages.length >= COUNT) break
        if (clock.now - p.at >= minIdle) { p.consumer = consumer; p.at = clock.now; p.count++; const e = s.entries.find(x => x.id === id); if (e) messages.push(e) }
      }
      return { nextId: '0-0', messages }
    },
    async xPendingRange(key, group, a, b, count) { const g = st(key).groups.get(group); return [...g.pending].slice(0, count).map(([id, p]) => ({ id, owner: p.consumer, deliveriesCounter: p.count })) }
  }
  return c
}
