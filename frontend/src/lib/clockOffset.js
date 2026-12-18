// PR-3 S4 — same-time open. The device estimates the server clock from one round trip:
//   offset = serverTime - (t0 + t1) / 2      (server time ~ client time + offset)
// The screen unlocks when clientNow + offset reaches openAt. The error is at most half the round trip.
export function computeOffset(t0, serverTime, t1) {
  return serverTime - (t0 + t1) / 2
}

// Keep the estimate from the FASTEST round trip seen so far (smallest error bound).
export function betterSample(best, sample) {
  if (!best || sample.rtt < best.rtt) return sample
  return best
}

export const serverNow = (offset, clientNow = Date.now()) => clientNow + offset
