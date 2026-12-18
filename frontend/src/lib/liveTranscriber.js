// LIVE transcription engine. Replaces "record a 10 s file, then convert and send it" with real streaming:
//   * the audio is read straight from the stream as PCM (no MediaRecorder file, no decode step)
//   * a small voice detector finds where each spoken phrase starts and ends
//   * WHILE a phrase is being spoken, everything said so far is re-transcribed about once a second and shown
//     as grey "interim" text, so words appear as they are spoken
//   * when the speaker pauses, the phrase is transcribed once more as FINAL text, in order
// Nothing waits for "stop sharing": it runs for as long as the stream does.

export const TARGET_RATE = 16000
const FRAME = 2048 // samples per processing step (~128 ms at 16 kHz)

// ---------- pure: where do phrases start and end (testable without any audio hardware) ----------
export class UtterancePicker {
  // A phrase is cut at a real pause (600 ms), or - so a non-stop lecturer never makes the live text lag - at a SHORT
  // pause (250 ms) once it has run 4.5 s, or at 9 s whatever happens. Short phrases = every transcription is quick.
  constructor({ frameMs = 128, endSilenceMs = 600, minSpeechMs = 250, maxUtteranceMs = 9000, interimEveryMs = 700, prerollFrames = 3, minInterimSpeechMs = 400, softCutAfterMs = 4500, softSilenceMs = 250 } = {}) {
    Object.assign(this, { frameMs, endSilenceMs, minSpeechMs, maxUtteranceMs, interimEveryMs, prerollFrames, minInterimSpeechMs, softCutAfterMs, softSilenceMs })
    this.noise = 0.004
    this.preroll = []
    this.reset()
  }
  reset() { this.inUtt = false; this.frames = []; this.speechMs = 0; this.silenceMs = 0; this.uttMs = 0; this.sinceInterimMs = 0 }
  get threshold() { return Math.max(0.012, this.noise * 3) }
  // returns [] or [{ type: 'interim' | 'final', frames }]
  push(frame, rms) {
    const speech = rms > this.threshold
    if (!this.inUtt) {
      if (!speech) { // learn the background level, keep a short pre-roll so the first syllable is not clipped
        this.noise = 0.95 * this.noise + 0.05 * rms
        this.preroll.push(frame); if (this.preroll.length > this.prerollFrames) this.preroll.shift()
        return []
      }
      this.inUtt = true; this.frames = [...this.preroll]; this.preroll = []
      this.uttMs = this.frames.length * this.frameMs; this.speechMs = 0; this.silenceMs = 0; this.sinceInterimMs = 0
    }
    this.frames.push(frame); this.uttMs += this.frameMs; this.sinceInterimMs += this.frameMs
    if (speech) { this.speechMs += this.frameMs; this.silenceMs = 0 } else this.silenceMs += this.frameMs
    const softPause = this.uttMs >= this.softCutAfterMs && this.silenceMs >= this.softSilenceMs
    if (this.silenceMs >= this.endSilenceMs || softPause || this.uttMs >= this.maxUtteranceMs) return this.finish()
    if (this.speechMs >= this.minInterimSpeechMs && this.sinceInterimMs >= this.interimEveryMs) { this.sinceInterimMs = 0; return [{ type: 'interim', frames: this.frames.slice() }] }
    return []
  }
  // end of the current phrase (pause, max length, or the stream ended). Too short = a click or cough: dropped.
  finish() {
    const out = this.inUtt && this.speechMs >= this.minSpeechMs ? [{ type: 'final', frames: this.frames }] : []
    this.reset()
    return out
  }
}

// ---------- audio helpers ----------
export function rmsOf(f) { let s = 0; for (let i = 0; i < f.length; i++) s += f[i] * f[i]; return Math.sqrt(s / (f.length || 1)) }

export function resampleTo16k(input, inRate) {
  if (inRate === TARGET_RATE) return input
  const ratio = inRate / TARGET_RATE, n = Math.floor(input.length / ratio), out = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const pos = i * ratio, i0 = Math.floor(pos), i1 = Math.min(i0 + 1, input.length - 1), t = pos - i0
    out[i] = input[i0] * (1 - t) + input[i1] * t
  }
  return out
}

export function encodeWav(frames) { // Float32 frames (16 kHz mono) -> 16-bit PCM WAV Blob
  const total = frames.reduce((n, f) => n + f.length, 0)
  const buf = new ArrayBuffer(44 + total * 2), v = new DataView(buf)
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)) }
  str(0, 'RIFF'); v.setUint32(4, 36 + total * 2, true); str(8, 'WAVE'); str(12, 'fmt '); v.setUint32(16, 16, true)
  v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, TARGET_RATE, true); v.setUint32(28, TARGET_RATE * 2, true)
  v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, total * 2, true)
  let o = 44
  for (const f of frames) for (let i = 0; i < f.length; i++) { const x = Math.max(-1, Math.min(1, f[i])); v.setInt16(o, x < 0 ? x * 0x8000 : x * 0x7fff, true); o += 2 }
  return new Blob([buf], { type: 'audio/wav' })
}

// ---------- the engine ----------
// transcribe(blob, { context, fast }) -> { text }   onFinal(seq, text)   onInterim(text)   onError(err)
export function createLiveTranscriber({ stream, transcribe, allocSequence, onFinal, onInterim = () => {}, onError = () => {}, getContext = () => '' }) {
  const picker = new UtterancePicker()
  let ctx = null, source = null, proc = null, mute = null
  let chain = Promise.resolve(), interimBusy = false, uttId = 0, running = false

  const finalize = (frames, id) => {
    const seq = allocSequence()
    const wav = encodeWav(frames)
    chain = chain.then(async () => {
      let text = ''
      try { text = (await transcribe(wav, { context: getContext(), fast: false }))?.text || '' } catch (e) { onError(e) }
      onFinal(seq, text)
      if (id === uttId && !picker.inUtt) onInterim('') // the live (grey) text is replaced by the final text
    })
  }
  const handle = (events) => {
    for (const ev of events) {
      if (ev.type === 'final') { const id = uttId; uttId++; finalize(ev.frames, id) }
      else if (!interimBusy) { // one interim request at a time, always the latest audio: never a backlog
        interimBusy = true
        const id = uttId
        transcribe(encodeWav(ev.frames), { context: getContext(), fast: true })
          .then(r => { if (running && id === uttId && picker.inUtt && r?.text) onInterim(r.text.trim()) })
          .catch(() => {}) // interim is a bonus: failures are silent, the final text still comes
          .finally(() => { interimBusy = false })
      }
    }
  }

  return {
    stream,
    async start() {
      const AC = window.AudioContext || window.webkitAudioContext
      try { ctx = new AC({ sampleRate: TARGET_RATE }) } catch { ctx = new AC() }
      if (ctx.state === 'suspended') await ctx.resume().catch(() => {})
      const audio = new MediaStream(stream.getAudioTracks())
      source = ctx.createMediaStreamSource(audio)
      proc = ctx.createScriptProcessor(FRAME, 1, 1)
      mute = ctx.createGain(); mute.gain.value = 0 // the processor only runs when connected; muted = no echo
      running = true
      proc.onaudioprocess = (e) => {
        if (!running) return
        const f = resampleTo16k(new Float32Array(e.inputBuffer.getChannelData(0)), ctx.sampleRate)
        handle(picker.push(f, rmsOf(f)))
      }
      source.connect(proc); proc.connect(mute); mute.connect(ctx.destination)
    },
    // Finish the phrase being spoken and wait (at most capMs) for the text still being converted.
    async stop(capMs = 20000) {
      if (running) handle(picker.finish())
      running = false
      try { proc && (proc.onaudioprocess = null); source?.disconnect(); proc?.disconnect(); mute?.disconnect(); await ctx?.close() } catch { /* already closed */ }
      let timer
      const done = await Promise.race([chain.then(() => true), new Promise(r => { timer = setTimeout(() => r(false), capMs) })])
      clearTimeout(timer)
      onInterim('')
      return { done }
    }
  }
}
