import { UtterancePicker, resampleTo16k, encodeWav } from '../lib/liveTranscriber.js'

const F = () => new Float32Array(2048)
const run = (p, pattern) => pattern.flatMap(r => p.push(F(), r)) // rms per 128 ms frame
const speak = (n) => Array(n).fill(0.1), quiet = (n) => Array(n).fill(0.001)

describe('UtterancePicker (live phrase detection)', () => {
  it('silence produces nothing', () => { expect(run(new UtterancePicker(), quiet(50))).toEqual([]) })
  it('a phrase followed by a pause becomes ONE final', () => {
    const ev = run(new UtterancePicker(), [...quiet(5), ...speak(12), ...quiet(6)])
    expect(ev.filter(e => e.type === 'final')).toHaveLength(1)
  })
  it('while speaking it gives live (interim) updates about every second, before the pause', () => {
    const p = new UtterancePicker()
    const ev = run(p, speak(40)) // 5 s of continuous speech, no pause yet
    expect(ev.filter(e => e.type === 'interim').length).toBeGreaterThanOrEqual(4)
    expect(ev.some(e => e.type === 'final')).toBe(false)
  })
  it('a click / cough (too short) is dropped', () => {
    expect(run(new UtterancePicker(), [...speak(1), ...quiet(8)]).filter(e => e.type === 'final')).toHaveLength(0)
  })
  it('non-stop speech is cut at the maximum length so text never waits for a pause', () => {
    expect(run(new UtterancePicker(), speak(140)).filter(e => e.type === 'final').length).toBeGreaterThanOrEqual(1)
  })
  it('finish() (stream ended) still returns the phrase being spoken: nothing is lost when sharing stops', () => {
    const p = new UtterancePicker(); run(p, speak(10))
    expect(p.finish().map(e => e.type)).toEqual(['final'])
  })
  it('the start of a phrase is not clipped (pre-roll)', () => {
    const p = new UtterancePicker(); run(p, quiet(5))
    const ev = run(p, [...speak(8), ...quiet(6)]).find(e => e.type === 'final')
    expect(ev.frames.length).toBeGreaterThan(8 + 6)
  })
})
describe('non-stop speech', () => {
  it('a short breath after 4.5 s ends the phrase (live text never lags behind a continuous lecturer)', () => {
    const ev = run(new UtterancePicker(), [...speak(40), ...quiet(3), ...speak(5)])
    expect(ev.filter(e => e.type === 'final')).toHaveLength(1)
  })
  it('no phrase is ever longer than 9 s', () => {
    const ev = run(new UtterancePicker(), speak(160)).filter(e => e.type === 'final')
    expect(ev.length).toBeGreaterThanOrEqual(2)
    expect(Math.max(...ev.map(e => e.frames.length * 128))).toBeLessThanOrEqual(9200)
  })
})
describe('audio helpers', () => {
  it('resample 48k -> 16k keeps a third of the samples', () => { expect(resampleTo16k(new Float32Array(4800), 48000).length).toBe(1600) })
  it('WAV is 44-byte header + 16-bit samples', async () => { const b = encodeWav([new Float32Array(100)]); expect(b.size).toBe(44 + 200) })
})
