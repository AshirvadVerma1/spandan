import dotenv from 'dotenv'
dotenv.config()
import Question from '../models/Question.js'
import Response from '../models/Response.js'
import Room from '../models/Room.js'
import { config, AI_PROVIDERS } from '../config.js'

// Re-export for convenience
export { AI_PROVIDERS }

export const createQuestion = async (data, createdBy) => {
  const question = new Question({
    roomId: data.roomId,  // Use roomId to match Question model
    question: data.question,
    options: data.options,
    type: data.type || 'MCQ',
    status: data.status || 'pending',  // pending for manual, approved for AI
    segmentIndex: data.segmentIndex || 0,
    timeToAnswer: data.timer || data.timeToAnswer || 30,
    points: data.points || 100,
    createdBy
  })

  await question.save()
  return question
}

export const getQuestionById = async (id) => {
  const question = await Question.findById(id).populate('createdBy', 'name email')
  
  if (!question) {
    throw new Error('Question not found')
  }
  
  return question
}

export const getQuestionsByRoom = async (roomId) => {
  return Question.find({ roomId: roomId }).sort({ createdAt: 1 })
}

export const updateQuestion = async (questionId, updates, userId) => {
  const question = await Question.findById(questionId)
  
  if (!question) {
    throw new Error('Question not found')
  }
  
  // Check ownership
  if (question.createdBy.toString() !== userId.toString()) {
    throw new Error('Not authorized to update this question')
  }
  
  Object.assign(question, updates)
  await question.save()
  
  return question
}

export const deleteQuestion = async (questionId, userId) => {
  const question = await Question.findById(questionId)
  
  if (!question) {
    throw new Error('Question not found')
  }
  
  if (question.createdBy.toString() !== userId.toString()) {
    throw new Error('Not authorized to delete this question')
  }
  
  await Question.findByIdAndDelete(questionId)
  
  // Also delete related responses
  await Response.deleteMany({ question: questionId })
  
  return true
}

export const setActiveQuestion = async (roomId, questionId) => {
  // Deactivate all questions in the room
  await Question.updateMany(
    { roomId: roomId },
    { $set: { isActive: false } }
  )
  
  // Activate the specified question
  const question = await Question.findByIdAndUpdate(
    questionId,
    { $set: { isActive: true } },
    { new: true }
  )
  
  if (!question) {
    throw new Error('Question not found')
  }
  
  // Update room's currentQuestion
  await Room.findByIdAndUpdate(roomId, { currentQuestion: questionId })
  
  return question
}

export const submitResponse = async (data, studentId) => {
  const { questionId, selectedOption, responseTime } = data
  
  // Get the question to check correct answer
  const question = await Question.findById(questionId)
  
  if (!question) {
    throw new Error('Question not found')
  }
  
  const isCorrect = selectedOption === question.correctOptionIndex
  
  const response = new Response({
    question: questionId,
    roomId: question.roomId,
    studentId: studentId,
    selectedOption,
    isCorrect,
    responseTime
  })

  await response.save()
  
  return response
}

export const getResponsesByQuestion = async (questionId) => {
  return Response.find({ question: questionId })
    .populate('student', 'name email')
    .sort({ createdAt: -1 })
}

export const getResponsesByRoom = async (roomId) => {
  return Response.find({ roomId: roomId })
    .populate('studentId', 'name email')
    .sort({ createdAt: -1 })
}

export const getQuestionResults = async (questionId) => {
  const responses = await Response.find({ question: questionId })
  
  const totalResponses = responses.length
  
  if (totalResponses === 0) {
    return {
      totalResponses: 0,
      results: {},
      correctPercentage: 0
    }
  }
  
  const results = {}
  let correctCount = 0
  
  responses.forEach(response => {
    const option = response.selectedOption
    results[option] = (results[option] || 0) + 1
    
    if (response.isCorrect) {
      correctCount++
    }
  })
  
  return {
    totalResponses,
    results,
    correctPercentage: Math.round((correctCount / totalResponses) * 100)
  }
}

// Question Type Mix helper
function getQuestionTypeMix(numQuestions) {
  const types = []
  
  if (numQuestions === 1) {
    types.push('MCQ')
  } else if (numQuestions === 2) {
    types.push('MCQ', 'TF')
  } else if (numQuestions === 3) {
    types.push('MCQ', 'TF', 'MSQ')
  } else {
    const mcqCount = Math.round(numQuestions * 0.5)
    const tfCount = Math.round(numQuestions * 0.3)
    const msqCount = numQuestions - mcqCount - tfCount
    
    for (let i = 0; i < mcqCount; i++) types.push('MCQ')
    for (let i = 0; i < tfCount; i++) types.push('TF')
    for (let i = 0; i < msqCount; i++) types.push('MSQ')
  }
  
  return types.slice(0, numQuestions)
}

// Generate question types from provided mix percentages
function generateFromMix(questionTypeMix, numQuestions) {
  const { MCQ = 0, TF = 100, MSQ = 0 } = questionTypeMix
  const total = MCQ + TF + MSQ

  // Guard against an all-zero mix (avoids divide-by-zero → NaN counts)
  if (total <= 0) {
    return getQuestionTypeMix(numQuestions)
  }

  const mcqCount = Math.round((MCQ / total) * numQuestions)
  const tfCount = Math.round((TF / total) * numQuestions)
  const msqCount = numQuestions - mcqCount - tfCount
  
  const types = []
  for (let i = 0; i < mcqCount; i++) types.push('MCQ')
  for (let i = 0; i < tfCount; i++) types.push('TF')
  for (let i = 0; i < msqCount; i++) types.push('MSQ')
  
  // Shuffle to mix them up nicely
  for (let i = types.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [types[i], types[j]] = [types[j], types[i]]
  }
  
  return types.slice(0, numQuestions)
}

// Sarvam (sarvam-105b): see services/sarvam.js
async function generateWithSarvam(prompt, { maxTokens } = {}) {
  const { callSarvamChat } = await import('./sarvam.js')
  const { text, model } = await callSarvamChat({ prompt, ...(maxTokens ? { maxTokens } : {}) })
  console.log(`[gen:sarvam] model=${model} chars=${text.length}`)
  return text
}

// MiniMax API call: shared robust client (handles errors reported inside HTTP 200, <think> text,
// model fallback). See services/minimaxQuiz.js.
async function generateWithMiniMax(prompt, { maxTokens } = {}) {
  const { callMiniMax } = await import('./minimaxQuiz.js')
  // MiniMax "thinks" first and those tokens count against the cap: give it room (it stops by itself when done)
  const { text, model } = await callMiniMax({ prompt, ...(maxTokens ? { maxTokens: Math.max(maxTokens * 3, 6000) } : {}) })
  console.log(`[gen:minimax] model=${model} chars=${text.length}`)
  return text
}

// OpenAI API call
async function generateWithOpenAI(prompt, { maxTokens, model = 'gpt-4o-mini' } = {}) {
  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${config.openaiApiKey}`
    },
    body: JSON.stringify({
      model,
      messages: [
        {
          role: 'user',
          content: prompt
        }
      ],
      temperature: 0.7,
      max_tokens: maxTokens || 4096,
      response_format: { type: 'json_object' }
    }),
    signal: AbortSignal.timeout(Number(process.env.AI_REQUEST_TIMEOUT_MS) || 45000)
  })

  if (!response.ok) {
    const errorData = await response.text()
    throw new Error(`OpenAI API error: ${response.status} - ${errorData}`)
  }

  const data = await response.json()
  return data.choices?.[0]?.message?.content || ''
}

// Anthropic (Claude) API call
async function generateWithAnthropic(prompt, { maxTokens, model = process.env.ANTHROPIC_MODEL || 'claude-haiku-4-5' } = {}) {
  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': config.anthropicApiKey,
      'anthropic-version': '2023-06-01'
    },
    body: JSON.stringify({
      model,
      messages: [
        {
          role: 'user',
          content: prompt
        }
      ],
      max_tokens: maxTokens || 4096,
      temperature: 0.7
    }),
    signal: AbortSignal.timeout(Number(process.env.AI_REQUEST_TIMEOUT_MS) || 45000)
  })

  if (!response.ok) {
    const errorData = await response.text()
    throw new Error(`Anthropic API error: ${response.status} - ${errorData}`)
  }

  const data = await response.json()
  return data.content?.[0]?.text || ''
}

// Google Gemini API call. Uses the shared helper, which finds a model this key can use (Google retires
// old ones, e.g. gemini-2.0-flash) and returns readable errors.
async function generateWithGoogle(prompt, { maxTokens } = {}) {
  const { callGemini } = await import('./geminiQuiz.js')
  const { text } = await callGemini({ prompt, generationConfig: { temperature: 0.7, ...(maxTokens ? { maxOutputTokens: Math.max(maxTokens * 2, 4096) } : {}) } })
  return text
}

// Text from one specific provider (used by the fallback logic).
export async function callProviderText(provider, prompt, opts = {}) {
  switch (provider) {
    case 'sarvam': return generateWithSarvam(prompt, opts)
    case 'minimax': return generateWithMiniMax(prompt, opts)
    case 'openai': return generateWithOpenAI(prompt, opts)
    case 'anthropic': return generateWithAnthropic(prompt, opts)
    case 'google': return generateWithGoogle(prompt, opts)
    default: throw new Error(`Unknown provider: ${provider}`)
  }
}

// Main question generation function
export async function generateQuestions(transcript, cfg) {
  const { numQuestions = 2, difficulty = 'medium', provider = 'minimax', questionTypeMix = null } = cfg || {}

  if (!transcript || transcript.trim().length === 0) {
    throw new Error('Transcript is required')
  }
  if (cfg?.typeCounts) return generateTypedSets(transcript, cfg) // Type A / Type B with the teacher's TF/MCQ/MSQ mix
  // "N questions" callers (Paste & Generate): same short prompt and compact answer, one set
  const types = questionTypeMix ? generateFromMix(questionTypeMix, numQuestions) : getQuestionTypeMix(numQuestions)
  const counts = { TF: 0, MCQ: 0, MSQ: 0 }
  types.forEach(t => { counts[t] += 1 })
  const out = await generateTypedSets(transcript, { difficulty, provider, typeCounts: counts, sets: 1, maxPerSet: 20 })
  return out.map(({ setLabel, ...q }) => q)
}

// Type A + Type B in ONE call with the teacher's mix (see compactQuiz.js for why this uses few tokens).
// Big requests (up to 100 per type, 300 per set) are made in small batches: one answer cannot hold them.
export async function generateTypedSets(transcript, cfg) {
  const C = await import('./compactQuiz.js')
  const sets = cfg.sets === 1 ? 1 : 2
  const counts = {}
  for (const t of ['TF', 'MCQ', 'MSQ']) counts[t] = Math.min(100, Math.max(0, Math.floor(Number(cfg.typeCounts?.[t]) || 0)))
  let out = [], lastError
  // Keep going until every set has exactly the asked number (up to 6 rounds). From round 2 on the AI may use
  // general knowledge about the same topic when the spoken content has run out, so a short transcript still fills 60/60.
  for (let round = 0; round < 4; round++) {
    const batches = C.splitMissing(out, counts, sets)
    if (!batches.length) break
    const avoid = out.slice(-40).map(q => String(q.question).slice(0, 60))
    for (let i = 0; i < batches.length; i += 4) { // 4 calls at a time, to stay inside provider rate limits
      const results = await Promise.allSettled(batches.slice(i, i + 4).map((typeCounts, j) =>
        generateBatch(transcript, { ...cfg, typeCounts: withBuffer(typeCounts), maxPerSet: C.MAX_PER_SET + 2, part: `${round + 1}.${i + j + 1}`, relax: round >= 1, avoid })))
      for (const r of results) {
        if (r.status === 'fulfilled') out = C.topUp(out, r.value, counts, sets)
        else lastError = r.reason
      }
      if (!out.length && lastError) throw lastError // nothing works (no key / quota): stop early
    }
  }
  return out
}

// Ask for up to 2 extra questions: if the AI returns a broken one, the exact number still arrives in the same call.
function withBuffer(counts) {
  const out = { ...counts }
  let extra = 2
  for (const k of ['MCQ', 'MSQ', 'TF']) if (out[k] > 0 && extra > 0) { out[k]++; extra-- }
  return out
}

async function generateBatch(transcript, cfg) {
  const { difficulty = 'medium', provider = 'minimax' } = cfg
  const C = await import('./compactQuiz.js')
  const counts = C.normalizeCounts(cfg.typeCounts, cfg.maxPerSet || C.MAX_PER_SET)
  const sets = cfg.sets === 1 ? 1 : 2
  let prompt = C.buildCompactPrompt(C.trimTranscript(transcript), counts, difficulty, sets)
  if (cfg.part) prompt += `\nThis is batch ${cfg.part}: cover different facts and angles from other batches.`
  if (cfg.relax) prompt = prompt.replace('using ONLY the content below. No outside facts.', 'using the content below first.')
  if (cfg.relax) prompt += `\nIf the content above has no more new facts, write the remaining questions from general knowledge about the same topic. Always write the full number asked.`
  if (cfg.avoid?.length) prompt += `\nDo NOT repeat these questions: ${cfg.avoid.join(' | ')}`
  const key = C.cacheKey(prompt)
  const cached = C.cacheGet(key)
  if (cached) { console.log('[gen] same request as a moment ago: answered from the cache, 0 tokens used'); return cached }

  const maxTokens = C.outputCap(counts, sets)
  console.log(`Generating ${sets} x ${C.totalOf(counts)} questions (TF ${counts.TF}, MCQ ${counts.MCQ}, MSQ ${counts.MSQ}) with ${provider}, prompt ~${Math.round(prompt.length / 4)} tokens, cap ${maxTokens}`)
  const { runWithFallback } = await import('./aiProviders.js')
  const { result: questions, provider: used } = await runWithFallback({
    preferred: provider,
    attempt: async (p) => {
      const text = await callProviderText(p, prompt, { maxTokens })
      const parsed = C.parseCompact(text, counts, sets) // one call only: a shortage is filled by the loop in generateTypedSets
      if (!parsed.length) { console.error(`[gen:parse-fail] ${p} (${(text || '').length} chars): ${String(text || '').slice(0, 300)}`); const e = new Error(`${p} returned no usable questions`); e.userMessage = e.message; e.kind = 'empty'; throw e }
      return parsed
    }
  })
  if (C.isComplete(questions, counts, sets)) C.cachePut(key, questions) // a short result is not reused
  console.log(`Generated ${questions.length} questions with ${used}`)
  return questions
}
