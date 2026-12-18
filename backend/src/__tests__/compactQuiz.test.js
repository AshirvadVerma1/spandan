import { splitMissing, isComplete, topUp, normalizeCounts, totalOf, buildCompactPrompt, parseCompact, outputCap, trimTranscript, cacheKey, cacheGet, cachePut, MAX_PER_SET } from '../services/compactQuiz.js'

describe('question counts (1 to 8 per set)', () => {
  it('keeps a valid mix as it is', () => { expect(normalizeCounts({ TF: 2, MCQ: 3, MSQ: 1 })).toEqual({ TF: 2, MCQ: 3, MSQ: 1 }) })
  it('never more than 10 in total', () => { const c = normalizeCounts({ TF: 6, MCQ: 6, MSQ: 6 }); expect(totalOf(c)).toBe(MAX_PER_SET) })
  it('never fewer than 1: an empty or invalid mix becomes 1 MCQ', () => {
    expect(normalizeCounts({})).toEqual({ TF: 0, MCQ: 1, MSQ: 0 })
    expect(normalizeCounts({ TF: -4, MCQ: 'x' })).toEqual({ TF: 0, MCQ: 1, MSQ: 0 })
  })
})

describe('compact prompt', () => {
  const t = 'Parliament passed the bill after a long debate about federalism.'
  it('asks for exactly the chosen mix, two sets', () => {
    const p = buildCompactPrompt(t, { TF: 2, MCQ: 3, MSQ: 0 }, 'hard', 2)
    expect(p).toContain('2 TF, 3 MCQ'); expect(p).not.toContain('MSQ,'); expect(p).toContain('"A" and "B"'); expect(p).toContain(t)
  })
  it('the fixed instructions are short (about 350 tokens; the old prompt was about 1,500)', () => {
    const fixed = buildCompactPrompt('', { TF: 2, MCQ: 3, MSQ: 1 }, 'medium', 2).length
    expect(fixed).toBeLessThan(1500)
  })
  it('trims a long transcript and squashes whitespace', () => {
    expect(trimTranscript('a   b\n\n c', 100)).toBe('a b c')
    expect(trimTranscript('x'.repeat(10000), 6000)).toHaveLength(6000)
  })
  it('the output cap grows with the number of questions but stays modest', () => {
    expect(outputCap({ TF: 1, MCQ: 0, MSQ: 0 })).toBeLessThan(outputCap({ TF: 0, MCQ: 4, MSQ: 4 }))
    expect(outputCap({ TF: 0, MCQ: 4, MSQ: 4 })).toBeLessThan(6000)
  })
})

describe('compact answer parsing', () => {
  const counts = { TF: 1, MCQ: 1, MSQ: 1 }
  const set = (suffix) => [
    { t: 'MCQ', q: `Which one ${suffix}?`, o: ['a', 'b', 'c', 'd'], c: [1], e: 'because' },
    { t: 'TF', q: `Statement ${suffix}`, a: false, e: 'no' },
    { t: 'MSQ', q: `Pick all ${suffix}`, o: ['a', 'b', 'c', 'd'], c: [0, 2], e: 'two' }
  ]
  it('turns the short format into full questions and labels the sets', () => {
    const qs = parseCompact(JSON.stringify({ A: set('A'), B: set('B') }), counts, 2)
    expect(qs).toHaveLength(6)
    expect(qs.filter(q => q.setLabel === 'A')).toHaveLength(3)
    const mcq = qs.find(q => q.type === 'MCQ'); expect(mcq.options.map(o => o.isCorrect)).toEqual([false, true, false, false])
    const tf = qs.find(q => q.type === 'TF'); expect(tf.options).toEqual([{ text: 'True', isCorrect: false }, { text: 'False', isCorrect: true }])
    expect(qs.find(q => q.type === 'MSQ').options.filter(o => o.isCorrect)).toHaveLength(2)
  })
  it('works through markdown fences and drops broken items instead of failing', () => {
    const bad = [{ t: 'MCQ', q: 'two correct?', o: ['a', 'b'], c: [0, 1] }, { t: 'TF', q: 'no answer' }, { t: 'MSQ', q: 'one only', o: ['a', 'b', 'c'], c: [0] }, ...set('A')]
    const qs = parseCompact('```json\n' + JSON.stringify({ A: bad, B: set('B') }) + '\n```', counts, 2)
    expect(qs.filter(q => q.setLabel === 'A')).toHaveLength(3)
  })
  it('a set is trimmed to the asked total', () => {
    expect(parseCompact(JSON.stringify({ A: [...set('1'), ...set('2')], B: [] }), counts, 2)).toHaveLength(3)
  })
  it('garbage gives an empty list (the next provider is tried)', () => { expect(parseCompact('sorry, cannot', counts)).toEqual([]) })
})

describe('cache (same request = zero tokens)', () => {
  it('returns copies with fresh ids', () => {
    const k = cacheKey('prompt-1'); expect(cacheGet(k)).toBeNull()
    cachePut(k, [{ id: 'x', question: 'q?', type: 'TF', options: [], setLabel: 'A' }])
    const hit = cacheGet(k); expect(hit[0].question).toBe('q?'); expect(hit[0].id).not.toBe('x')
  })
})

describe('exact counts', () => {
  const q = (type, question, setLabel = 'A') => ({ type, question, setLabel, id: question })
  it('fills only what is missing, by type', () => {
    const counts = { TF: 2, MCQ: 0, MSQ: 0 }
    const out = topUp([q('TF', 'one')], [q('TF', 'one'), q('MCQ', 'x'), q('TF', 'two'), q('TF', 'three')], counts, 1)
    expect(out.map(x => x.question)).toEqual(['one', 'two'])
    expect(isComplete(out, counts, 1)).toBe(true)
  })
})

describe('big requests', () => {
  it('splits 100 of each type into calls of at most 10 per set', () => {
    const batches = splitMissing([], { TF: 100, MCQ: 100, MSQ: 100 }, 2)
    expect(batches).toHaveLength(30)
    expect(batches.every(b => totalOf(b) === 10)).toBe(true)
  })
})
