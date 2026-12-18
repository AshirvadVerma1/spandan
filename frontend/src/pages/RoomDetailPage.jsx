import React, { useState, useEffect, useRef, useCallback } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import useAuthStore from '../stores/authStore'
import useSocketStore from '../stores/socketStore'
import useRoomStore from '../stores/roomStore'
import useThemeStore from '../stores/themeStore'
import Sidebar from '../components/Sidebar'
import { PageHeader } from '../components/AppUI'
import QuestionApprovalPopup from '../components/QuestionApprovalPopup'
import QuestionSetChooser from '../components/QuestionSetChooser'
import { countsFromSettings } from '../lib/typeCounts'
import { releaseOneGo, endOneGo, fetchCurrentSet } from '../lib/oneGoApi'
import { createLiveTranscriber } from '../lib/liveTranscriber.js'
import TextQuestionApprovalPopup from '../components/TextQuestionApprovalPopup'
import CreateQuestionOverlay from '../components/CreateQuestionOverlay'
import OneGoDialog from '../components/OneGoDialog'
import SessionOverview from '../components/SessionOverview'
import OneGoLivePanel from '../components/OneGoLivePanel'
import useOneGo from '../hooks/useOneGo'
import useFeatures from '../hooks/useFeatures'
import TextToQuestionsPopup from '../components/TextToQuestionsPopup'
import RoomSettingsModal from '../components/RoomSettingsModal'
import SoundToggle from '../components/SoundToggle'
import Leaderboard from '../components/Leaderboard'
import ErrorBoundary from '../components/ErrorBoundary'
import YouTubeVideo, { extractYouTubeId } from '../components/YouTubeVideo'
import useIsMobile from '../hooks/useIsMobile'
import { saveTranscript, getTranscripts } from '../services/transcriptService'
import { lastSegmentInData, segmentToStart } from '../lib/segments'
import { installUnlockOnInteraction } from '../lib/sounds'
import useGeneratedBatchCues from '../hooks/useGeneratedBatchCues'
import { transcribeAudio, getTranscriptionStatus } from '../services/serverTranscriptionService'
import { requestQuestionGeneration, fetchAllRoomQuestions } from '../services/questionService'
import { API_URL } from '../config.js'
import { ArrowLeft, Check, Clapperboard, Copy, FileText, Hourglass, LoaderCircle, Mic as MicIcon, PenLine, RefreshCw, Settings, Trophy, Users, X } from 'lucide-react'
import { Ico } from '../components/icons'

function RoomDetailPage() {
  const { roomId } = useParams()
  const navigate = useNavigate()
  const { user, token } = useAuthStore()
  const { socket, isConnected, joinRoom, leaveRoom } = useSocketStore()
  const { getRoom, updateRoom, setAuthToken } = useRoomStore()
  const { isDark } = useThemeStore()
  const isMobile = useIsMobile()
  // Room code + participant count use a deep blue on light, but that reads too dark on the dark card;
  // switch to white in dark mode for clean, high contrast.
  const codeColor = isDark ? '#ffffff' : 'var(--accent)'

  const [room, setRoom] = useState(null)
  const [isLoading, setIsLoading] = useState(true)
  const [isRoomJoined, setIsRoomJoined] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const settingsRef = useRef(null)
  const transcriptRef = useRef(null)

  // Real-time transcription state
  const [isRecording, setIsRecording] = useState(false)
  const [transcript, setTranscript] = useState('')
  const [isTranscribing, setIsTranscribing] = useState(false)
  const [modelStatus, setModelStatus] = useState('Ready')

  // MediaRecorder refs for server-side Whisper transcription
  const audioChunksRef = useRef([])
  const streamRef = useRef(null)
  const finalTranscriptRef = useRef('')
  const accumulatedTranscriptRef = useRef('')
  // Aborts any in-flight generation poll (Phase 2D) when the page unmounts.
  const genAbortRef = useRef(null)
  const segmentTranscriptRef = useRef('')
  const recordingActiveRef = useRef(false)
  const selectedMimeTypeRef = useRef('audio/webm')
  const engineRef = useRef(null) // the live transcription engine of the current stream
  const [interimText, setInterimText] = useState('') // words being spoken right now (not final yet)

  // Transcription queue for ordered processing
  const transcriptionQueueRef = useRef([])
  const nextSequenceRef = useRef(0)
  const pendingSequenceRef = useRef(0)
  const isProcessingQueueRef = useRef(false)

  // Segment tracking
  const [currentSegment, setCurrentSegment] = useState(0)
  // Highest segment this room already has data for (seeded from the server on load, raised on every
  // segment save), so a reload continues the numbering instead of starting again at 1.
  const lastSegmentRef = useRef(0)
  const markSegmentUsed = (n) => { if (n > lastSegmentRef.current) lastSegmentRef.current = n }
  const [segmentTranscript, setSegmentTranscript] = useState('')
  const [segmentTimeLeft, setSegmentTimeLeft] = useState(0)
  const segmentTimerRef = useRef(null)

  // Question timer for teacher visibility


  // Question generation
  const [isGeneratingQuestions, setIsGeneratingQuestions] = useState(false)
  const [pendingQuestions, setPendingQuestions] = useState([])
  const [showQuestionPopup, setShowQuestionPopup] = useState(false)
  const [showCreateQuestion, setShowCreateQuestion] = useState(false)
  const [showOneGo, setShowOneGo] = useState(false)
  const [choiceSets, setChoiceSets] = useState(null)       // { A: [...], B: [...] } waiting for the teacher's pick
  const savedSetsRef = useRef({}) // questions already saved per set, so a retry does not save them twice
  const [choiceBusy, setChoiceBusy] = useState(false)
  const [choiceError, setChoiceError] = useState('')
  const [dismissedSet, setDismissedSet] = useState(null)
  const oneGoFeatures = useFeatures(room?._id)
  const teacherOneGo = useOneGo({ roomId: room?._id, socket, enabled: !!oneGoFeatures.oneGo }) // the Send One Go button exists only when the server has ONE_GO on
  const [showTextToQuestions, setShowTextToQuestions] = useState(false)
  const [pastedText, setPastedText] = useState('') // preserved so a failed generation can reopen the popup with the text intact
  const [isGeneratingFromText, setIsGeneratingFromText] = useState(false)
  const [showTextQuestionPopup, setShowTextQuestionPopup] = useState(false)
  const [showGeneratingPopup, setShowGeneratingPopup] = useState(false)
  const [pendingTextQuestions, setPendingTextQuestions] = useState([])
  const [generatedQuestions, setGeneratedQuestions] = useState([])
  // Segment pause/resume state
  const [isSegmentPaused, setIsSegmentPaused] = useState(false)
  // Pending review state - when timer hits zero and questions auto-generated
  const [isPendingReview, setIsPendingReview] = useState(false)
  const [generateQEnabled, setGenerateQEnabled] = useState(true) // fail-safe button
  const [roomSettings, setRoomSettings] = useState({
    segmentTime: 2,
    questionsPerSegment: 2,
    difficulty: 'medium',
    questionProvider: 'minimax',
    questionTypeMix: { MCQ: 0, TF: 100, MSQ: 0 },
    timeToAnswer: 30,
    points: 100
  })
  // the segment timer calls generation from an older render, so read settings through a ref
  const roomSettingsRef = useRef(roomSettings)
  roomSettingsRef.current = roomSettings
  const [totalParticipants, setTotalParticipants] = useState(0)
  const [answerCounts, setAnswerCounts] = useState({}) // questionId -> count

  useEffect(() => {
    if (token) {
      setAuthToken(token)
      loadRoom()
      checkServerTranscription()
    }

    return () => {
      if (room?.code) {
        leaveRoom(room.code, user?._id)
      }
      stopRecording()
      if (segmentTimerRef.current) {
        clearInterval(segmentTimerRef.current)
      }
      genAbortRef.current?.abort() // stop any in-flight generation poll
    }
  }, [roomId])

  useEffect(() => {
    if (room?.code && user?._id) {
      joinRoom(room.code, user._id)
    }
  }, [room?.code, user?._id])

  // Listen for room:joined event
  useEffect(() => {
    if (!socket) return

    const handleRoomJoined = (data) => {
      console.log('Teacher joined room successfully')
      setIsRoomJoined(true)
      if (data?.participants !== undefined) setTotalParticipants(data.participants)
    }

    const handleRoomLeft = (data) => {
      if (data?.participants !== undefined) setTotalParticipants(data.participants)
    }

    socket.on('room:joined', handleRoomJoined)
    socket.on('room:left', handleRoomLeft)

    return () => {
      socket.off('room:joined', handleRoomJoined)
      socket.off('room:left', handleRoomLeft)
    }
  }, [socket])

  // Answer counts arrive live (absolute, server-computed) on the throttled 'counts:updated'
  // event. This is now separate from the ranked leaderboard, which is deferred to a quiet-
  // debounce so its heavy recompute stays out of the answer burst.
  useEffect(() => {
    if (!socket) return
    const handleCounts = (payload) => {
      if (payload?.counts) setAnswerCounts(payload.counts)
    }
    socket.on('counts:updated', handleCounts)
    return () => socket.off('counts:updated', handleCounts)
  }, [socket])

  // Listen for question launch events to show timer to teacher
  useEffect(() => {
    if (!socket) return

  const handleQuestionLaunched = (data) => {
    console.log('[QUESTION LAUNCHED]', data)
  }

    socket.on('new_question', handleQuestionLaunched)
    socket.on('question:started', handleQuestionLaunched)

    return () => {
      socket.off('new_question', handleQuestionLaunched)
      socket.off('question:started', handleQuestionLaunched)
    }
  }, [socket, roomSettings.timeToAnswer])

  // Auto-scroll transcription
  useEffect(() => {
    if (transcriptRef.current) {
      transcriptRef.current.scrollTop = transcriptRef.current.scrollHeight
    }
  }, [transcript])

  // Start segment timer when recording
  useEffect(() => {
    console.log('[EFFECT] Timer effect running, isRecording:', isRecording, 'segmentTime:', roomSettings.segmentTime)
    // Only start timer if recording AND not pending review (popup shown)
    if (isRecording && roomSettings.segmentTime > 0 && !isPendingReview) {
      startSegmentTimer()
    } else {
      if (segmentTimerRef.current) {
        clearInterval(segmentTimerRef.current)
      }
    }
  }, [isRecording, roomSettings.segmentTime, isPendingReview])

  // Close settings dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = (event) => {
      if (settingsRef.current && !settingsRef.current.contains(event.target)) {
        setShowSettings(false)
      }
    }

    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])



  // Check server transcription status on mount
  const checkServerTranscription = async () => {
    try {
      const status = await getTranscriptionStatus()
      if (status.status === 'ready') {
        setModelStatus('Server Ready')
      } else if (status.status === 'unavailable') {
        setModelStatus('Transcription service not running (run npm run dev)')
      } else {
        setModelStatus('Server Loading...')
      }
    } catch (error) {
      console.error('Failed to check transcription status:', error)
      setModelStatus('Server Error')
    }
  }

  const startSegmentTimer = (startFromSeconds = null) => {
    console.log('[TIMER] startSegmentTimer called, segmentTime:', roomSettings.segmentTime, 'startFrom:', startFromSeconds)

    // Clear any existing timer
    if (segmentTimerRef.current) {
      clearInterval(segmentTimerRef.current)
      segmentTimerRef.current = null
    }

    if (roomSettings.segmentTime <= 0) {
      console.log('[TIMER] segmentTime is 0, not starting timer')
      return
    }

    const totalSeconds = startFromSeconds !== null ? startFromSeconds : (roomSettings.segmentTime * 60)
    console.log('[TIMER] Starting timer for', totalSeconds, 'seconds')

    let secondsLeft = totalSeconds
    setSegmentTimeLeft(secondsLeft)
    setIsSegmentPaused(false)

    console.log('[TIMER] Creating interval for', totalSeconds, 'seconds')
    segmentTimerRef.current = setInterval(() => {
      secondsLeft -= 1
      setSegmentTimeLeft(secondsLeft)
      console.log('[TIMER] Tick:', secondsLeft, 'left')

      if (secondsLeft <= 0) {
        console.log('[TIMER] Timer reached 0!')
        console.log('[TIMER] Clearing interval')
        clearInterval(segmentTimerRef.current)
        segmentTimerRef.current = null

        console.log('[TIMER] Calling handleSegmentComplete')
        try {
          handleSegmentComplete()
          console.log('[TIMER] handleSegmentComplete called successfully')
        } catch (e) {
          console.error('[TIMER] Error calling handleSegmentComplete:', e)
        }
      }
    }, 1000)
  }

  const pauseSegmentTimer = () => {
    if (segmentTimerRef.current) {
      clearInterval(segmentTimerRef.current)
      segmentTimerRef.current = null
    }
    setIsSegmentPaused(true)
    console.log('[TIMER] Timer paused at', segmentTimeLeft, 'seconds')
  }

  const resumeSegmentTimer = () => {
    if (isSegmentPaused && segmentTimeLeft > 0) {
      console.log('[TIMER] Resuming timer from', segmentTimeLeft, 'seconds')
      startSegmentTimer(segmentTimeLeft)
    }
  }

  // On segment timer hit zero - auto-save and auto-generate questions
  const handleSegmentComplete = async () => {
    console.log('[SEGMENT] Timer hit zero - handling segment completion')

    // PAUSE: stop capturing and flush the final complete audio window before using the transcript.
    // In video mode keep the shared tab-audio stream alive for the next segment (only stop the loop).
    if (isVideoMode) {
      ytPlayerRef.current?.pauseVideo?.() // stop the video at once (not after the flush) while questions generate
      await stopVideoTranscriptionLoop()
    } else {
      await stopRecording()
    }

    if (segmentTimerRef.current) {
      clearInterval(segmentTimerRef.current)
      segmentTimerRef.current = null
    }

    // Mark as pending review
    setIsPendingReview(true)
    setGenerateQEnabled(false) // Disable manual button during auto-process

    // Capture transcript
    const textToUse = segmentTranscriptRef.current.trim() || transcript.trim()

    if (!textToUse || textToUse.length < 50) {
      console.log('[SEGMENT] Transcript too short (<50 chars), showing warning')
      // Show warning toast - use window.alert for now since no toast library imported
      window.alert('Transcription too short. Please speak more or trigger manually after starting next segment.')

      // Resume for next segment
      setIsPendingReview(false)
      setGenerateQEnabled(true)
      setTranscript('')
      setSegmentTranscript('')
      segmentTranscriptRef.current = ''
      finalTranscriptRef.current = ''
      accumulatedTranscriptRef.current = ''
      startRecording({ resetSegment: false })
      if (isVideoMode) resumeTeacherVideo()
      return
    }

    // Auto-generate questions FIRST. The transcript save is intentionally NOT done before this and
    // never gates generation — a failed/hung transcript POST used to abort the whole segment with no
    // questions. We save the transcript only after questions are produced (below), fire-and-forget.
    let generated = null
    try {
      console.log('[SEGMENT] Auto-generating questions...')
      generated = await generateQuestionsFromText(textToUse, currentSegment)
    } catch (error) {
      console.error('[SEGMENT] First generation attempt failed:', error)
      // Auto-retry once
      try {
        console.log('[SEGMENT] Retrying question generation...')
        generated = await generateQuestionsFromText(textToUse, currentSegment)
      } catch (retryError) {
        console.error('[SEGMENT] Retry also failed:', retryError)
        window.alert('Failed to generate questions after retry. You can use the manual "Generate Q" button.')
        setGenerateQEnabled(true) // Enable fail-safe manual button
        return
      }
    }

    if (generated && generated.length > 0) {
      presentGenerated(generated)
      // Questions are in hand and the review popup is up — NOW persist the transcript, fire-and-forget
      // so a slow/failed/hung save can never block the pipeline or lose the generated questions.
      // source defaults to 'audio' (real segment).
      markSegmentUsed(currentSegment)
      saveTranscript(room._id, currentSegment, textToUse, roomSettings.segmentTime * 60)
        .catch((err) => console.error('[SEGMENT] Failed to save transcript (questions already generated):', err))
    }
  }

  // Shows what was generated: Type A / Type B chooser when it came as two sets, else the usual review popup.
  const presentGenerated = (qs) => {
    const A = qs.filter(q => q.setLabel === 'A'), B = qs.filter(q => q.setLabel === 'B')
    if (A.length || B.length) { savedSetsRef.current = {}; setChoiceError(''); setChoiceSets({ A, B }) } else { setPendingQuestions(qs); setShowQuestionPopup(true) }
  }

  const generateQuestionsFromText = async (text, segmentIndex) => {
    setIsGeneratingQuestions(true)
    // New controller per generation; aborted on unmount (see the [roomId] effect cleanup).
    genAbortRef.current = new AbortController()
    const settings = roomSettingsRef.current
    try {
      // Backend may answer synchronously (no Redis) or async with a jobId; the helper polls the
      // job internally and returns the same { success, questions } shape either way.
      const data = await requestQuestionGeneration(text, {
        typeCounts: countsFromSettings(settings), // per set, from Room Settings
        sets: 2,                           // Type A and Type B, made in ONE call (fewer tokens)
        difficulty: settings.difficulty,
        provider: settings.questionProvider || 'minimax',
        questionTypeMix: settings.questionTypeMix || { MCQ: 0, TF: 100, MSQ: 0 }
      }, { signal: genAbortRef.current.signal })

      setIsGeneratingQuestions(false)
      if (data.success && data.questions && data.questions.length > 0) {
        const all = data.questions.map(q => ({
          ...q,
          timeToAnswer: settings.timeToAnswer,
          points: settings.points,
          segmentIndex
        }))
        return all // the server already labelled them Type A / Type B (setLabel)
      }
      throw new Error(data.error || 'No questions generated')
    } catch (error) {
      setIsGeneratingQuestions(false)
      throw error
    }
  }

  // Handle question generation from pasted text (TextToQuestionsPopup)
  const handleTextToQuestionsGenerate = async (text, mode) => {
    setShowTextToQuestions(false) // Close the text popup
    setShowGeneratingPopup(true)  // Show generating popup
    setIsGeneratingFromText(true)

    try {
      const counts = countsFromSettings(roomSettings)
      const typeCounts = mode === 'TF' ? { MCQ: 0, TF: counts.MCQ + counts.TF + counts.MSQ, MSQ: 0 } : counts

      genAbortRef.current = new AbortController()
      // Helper handles both the sync response and the async (jobId → poll) path.
      const data = await requestQuestionGeneration(text, {
        typeCounts,
        sets: 1,
        difficulty: roomSettings.difficulty,
        provider: roomSettings.questionProvider || 'minimax',
      }, { signal: genAbortRef.current.signal })

      setIsGeneratingFromText(false)
      setShowGeneratingPopup(false) // Close generating popup

      if (data.success && data.questions && data.questions.length > 0) {
        const markedQuestions = data.questions.map(q => ({
          ...q,
          timeToAnswer: roomSettings.timeToAnswer,
          points: roomSettings.points,
          segmentIndex: currentSegment
        }))
        setPendingTextQuestions(markedQuestions)
        setShowTextQuestionPopup(true)
        // Questions generated and the review popup is up — NOW persist the pasted source text,
        // fire-and-forget so a slow/failed/hung save can never block or delay generation. A paste
        // has no segment → source='paste' + sentinel segmentIndex -1 (never collides with audio).
        saveTranscript(room._id, -1, text, 0, 'paste')
          .catch((err) => console.error('[PASTE] Failed to save transcript (questions already generated):', err))
      } else {
        // Generation failed — keep the pasted text and reopen the paste popup so the teacher can
        // retry without re-pasting (the popup unmounts on close, so its own text is otherwise lost).
        setPastedText(text)
        setShowTextToQuestions(true)
        window.alert(data.error || 'Failed to generate questions. Please try again.')
      }
    } catch (error) {
      setIsGeneratingFromText(false)
      setShowGeneratingPopup(false) // Close generating popup
      console.error('Text to questions error:', error)
      if (error.name !== 'AbortError') {
        // Same as above — preserve the pasted text and reopen the popup for a retry.
        setPastedText(text)
        setShowTextToQuestions(true)
        window.alert('Failed to generate questions. Please try again.')
      }
    }
  }

  const loadRoom = async () => {
    setIsLoading(true)
    try {
      const roomData = await getRoom(roomId)
      setRoom(roomData)
      // Seed the live participant count so a mid-session reload doesn't flash 0 until the next join.
      if (roomData?.participants !== undefined) setTotalParticipants(roomData.participants)
      // Apply room settings if they exist
      if (roomData.settings) {
        setRoomSettings(prev => ({
          ...prev,
          ...roomData.settings
        }))
      }
      // Load questions for this room from database
      loadQuestions(roomId)
    } catch (err) {
      setError(err.message)
    } finally {
      setIsLoading(false)
    }
  }

  const loadQuestions = async (rid) => {
    try {
      // Load ALL questions (pages past the API's 50/page cap) so large rooms show every question,
      // not just the first 50.
      const questions = await fetchAllRoomQuestions(rid)
      setGeneratedQuestions(questions)
      markSegmentUsed(lastSegmentInData(questions))
      // Transcripts also count: a segment whose questions were all rejected leaves only its transcript.
      getTranscripts(rid)
        .then((data) => markSegmentUsed(lastSegmentInData([], data?.transcripts)))
        .catch((err) => console.error('Failed to load transcripts for segment numbering:', err))
      // Also load answer counts
      const countsRes = await fetch(`${API_URL}/responses/counts/${rid}`, {
        headers: { 'Authorization': `Bearer ${token}` }
      })
      if (countsRes.ok) {
        const countsData = await countsRes.json()
        if (countsData.counts) {
          setAnswerCounts(countsData.counts)
        }
      }
    } catch (err) {
      console.error('Failed to load questions:', err)
    }
  }

  const handleEndRoom = async () => {
    if (room.endedAt) return

    try {
      const updated = await updateRoom(room._id, {
        isActive: false,
        endedAt: new Date()
      })
      setRoom(updated)
      navigate(`/teacher/room/${room._id}/results`)
    } catch (err) {
      setError(err.message)
    }
  }

  const copyRoomCode = () => {
    navigator.clipboard.writeText(room.code)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  // Process transcription queue in order
  const processTranscriptionQueue = useCallback(async () => {
    if (isProcessingQueueRef.current) return
    isProcessingQueueRef.current = true

    while (transcriptionQueueRef.current.length > 0) {
      // Find the next expected sequence number
      const nextItem = transcriptionQueueRef.current.find(item => item.sequence === pendingSequenceRef.current)

      if (!nextItem) {
        // Do not block forever if a sequence was skipped or failed.
        break
      }

      // Remove from queue
      transcriptionQueueRef.current = transcriptionQueueRef.current.filter(item => item !== nextItem)

      // Process the transcription result
      if (nextItem.text && nextItem.text.trim()) {
        const text = nextItem.text.trim()
        console.log(`[TRANSCRIPTION] Processing sequence ${nextItem.sequence}: "${text.substring(0, 50)}..."`)
        finalTranscriptRef.current += text + ' '
        accumulatedTranscriptRef.current += text + ' '
        setTranscript(finalTranscriptRef.current)
        segmentTranscriptRef.current += ' ' + text
        setSegmentTranscript(segmentTranscriptRef.current)
      }

      pendingSequenceRef.current++
    }

    isProcessingQueueRef.current = false
  }, [])

  // Add transcription result to queue
  const addToTranscriptionQueue = useCallback((sequence, text) => {
    if (sequence < pendingSequenceRef.current) return // arrived after its segment was flushed: ignore
    transcriptionQueueRef.current.push({ sequence, text })
    // Sort by sequence to maintain order
    transcriptionQueueRef.current.sort((a, b) => a.sequence - b.sequence)
    processTranscriptionQueue()
  }, [processTranscriptionQueue])

  // LIVE engine (see lib/liveTranscriber.js): reads the audio as PCM, shows the words being spoken right now
  // (grey interim text) and turns each finished phrase into final text, in order. Runs until the stream ends.
  const startTranscriptionWindow = useCallback(() => {
    if (!recordingActiveRef.current || !streamRef.current || !streamRef.current.active) return // stream ended (Stop sharing)
    const old = engineRef.current
    if (old && old.stream === streamRef.current) return // already running on this stream
    if (old) { old.stop(1000).catch(() => {}); engineRef.current = null }
    const engine = createLiveTranscriber({
      stream: streamRef.current,
      allocSequence: () => nextSequenceRef.current++,
      getContext: () => segmentTranscriptRef.current.slice(-200), // last words = context for accuracy
      transcribe: async (wav, opts) => { const r = await transcribeAudio(wav, opts.context, { fast: opts.fast }); setModelStatus('Server Ready'); return r },
      onFinal: (seq, text) => addToTranscriptionQueue(seq, text),
      onInterim: (text) => setInterimText(text),
      onError: (e) => { console.error('[TRANSCRIPTION]', e.message); setModelStatus(`Transcription error: ${e.message}`.slice(0, 110)) }
    })
    engineRef.current = engine
    engine.start().catch((e) => { console.error('[TRANSCRIPTION] could not start', e); setModelStatus(`Could not start live transcription: ${e.message}`.slice(0, 110)) })
  }, [addToTranscriptionQueue])

  const startRecording = async ({ resetSegment = true } = {}) => {
    if (recordingActiveRef.current) return

    // Video mode: the tab-audio stream was acquired once by beginVideoSession and persists across
    // segments (getDisplayMedia can't be re-prompted silently). Just (re)start the transcription
    // loop for the next segment; do NOT call getUserMedia/getDisplayMedia here.
    if (isVideoMode) {
      if (!streamRef.current) return
      setTranscript(''); finalTranscriptRef.current = ''; accumulatedTranscriptRef.current = ''
      setCurrentSegment(prev => segmentToStart({ prev, lastUsed: lastSegmentRef.current, fresh: resetSegment }))
      setSegmentTranscript(''); segmentTranscriptRef.current = ''
      transcriptionQueueRef.current = []
      nextSequenceRef.current = 0
      pendingSequenceRef.current = 0
      isProcessingQueueRef.current = false
      recordingActiveRef.current = true
      setIsRecording(true)
      setIsTranscribing(true)
      setModelStatus('Listening...')
      startTranscriptionWindow()
      return
    }

    try {
      // Request microphone access
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
      streamRef.current = stream

      // Initialize MediaRecorder - try OGG first as it handles chunking better than WebM
      let selectedMimeType = 'audio/ogg'
      const possibleTypes = [
        'audio/ogg;codecs=opus',
        'audio/ogg',
        'audio/webm;codecs=opus',
        'audio/webm'
      ]
      for (const mimeType of possibleTypes) {
        if (MediaRecorder.isTypeSupported(mimeType)) {
          selectedMimeType = mimeType
          console.log(`[RECORDING] Using mimeType: ${selectedMimeType}`)
          break
        }
      }
      audioChunksRef.current = []
      selectedMimeTypeRef.current = selectedMimeType

      // Initialize segment
      setTranscript('')
      finalTranscriptRef.current = ''
      accumulatedTranscriptRef.current = ''
      setCurrentSegment(prev => segmentToStart({ prev, lastUsed: lastSegmentRef.current, fresh: resetSegment }))
      setSegmentTranscript('')
      segmentTranscriptRef.current = ''

      // Reset transcription queue
      transcriptionQueueRef.current = []
      nextSequenceRef.current = 0
      pendingSequenceRef.current = 0
      isProcessingQueueRef.current = false

      recordingActiveRef.current = true
      setIsRecording(true)
      setIsTranscribing(true)
      setModelStatus('Listening...')

      startTranscriptionWindow()

    } catch (error) {
      console.error('Error starting recording:', error)
      setModelStatus('Microphone access denied')
    }
  }

  // Stop listening and collect the text of what was already said: the phrase being spoken is finished and
  // converted too. Waits at most capMs for text still being converted (25 s); only a service that is truly
  // stuck is given up on, so the questions can still start.
  const flushTranscription = async (capMs = 25000) => {
    recordingActiveRef.current = false
    const engine = engineRef.current
    engineRef.current = null
    if (engine) {
      setModelStatus('Finishing transcription...')
      const { done } = await engine.stop(capMs)
      if (!done) { // give up on stragglers and everything queued behind them
        pendingSequenceRef.current = nextSequenceRef.current
        transcriptionQueueRef.current = []
      }
    }
    setInterimText('')
    await processTranscriptionQueue()
  }

  const stopRecording = async () => {
    await flushTranscription()

    // Stop all tracks
      if (streamRef.current) {
        streamRef.current.getTracks().forEach(track => track.stop())
        streamRef.current = null
      }

    if (segmentTimerRef.current) {
      clearInterval(segmentTimerRef.current)
    }

    setIsRecording(false)
    setIsTranscribing(false)
    setModelStatus('Ready')
  }

  const toggleRecording = () => {
    if (isRecording) {
      stopRecording()
    } else {
      startRecording()
    }
  }

  // --- Video Mode (Phase 2: teacher player + tab-audio capture into the existing pipeline) ---
  const isVideoMode = roomSettings.mode === 'video'
  const videoId = isVideoMode ? extractYouTubeId(roomSettings.videoUrl) : null
  const videoIsLiveHint = /\/live\//.test(roomSettings.videoUrl || '')
  const ytPlayerRef = useRef(null)
  const [videoSessionActive, setVideoSessionActive] = useState(false)
  const [isLiveStream, setIsLiveStream] = useState(false)
  // Teacher-side editing of the room's YouTube link (live or normal) after creation.
  const [editingLink, setEditingLink] = useState(false)
  const [linkDraft, setLinkDraft] = useState('')
  const [linkSaving, setLinkSaving] = useState(false)
  const [linkError, setLinkError] = useState('')
  const isValidYouTube = (url) =>
    /(?:youtube\.com\/(?:watch\?v=|live\/|embed\/)|youtu\.be\/)[\w-]+/.test((url || '').trim())
  const saveVideoLink = async () => {
    const url = linkDraft.trim()
    if (!isValidYouTube(url)) { setLinkError('Enter a valid YouTube link (watch, live, or youtu.be).'); return }
    setLinkSaving(true)
    setLinkError('')
    try {
      // Merge with current settings so we never drop other keys; PUT /rooms/:id persists it.
      await updateRoom(room._id, { settings: { ...roomSettings, mode: 'video', videoUrl: url } })
      // Update local settings so videoId recomputes and the player reloads with the new video.
      setRoomSettings(prev => ({ ...prev, mode: 'video', videoUrl: url }))
      setEditingLink(false)
    } catch (e) {
      setLinkError(e.message || 'Failed to update the link.')
    } finally {
      setLinkSaving(false)
    }
  }
  // Mirror live status into a ref so resumeTeacherVideo() (invoked from popup/timeout closures) reads
  // the CURRENT value, never a stale-closure snapshot from before detection settled.
  const isLiveStreamRef = useRef(false)
  const handleLiveStatus = (live) => { isLiveStreamRef.current = live; setIsLiveStream(live) }

  // Resume the teacher's video after a poll. For a LIVE stream, jump to the live edge so we rejoin
  // the current broadcast instead of falling behind by the poll + answer time. We query the player
  // DIRECTLY (not the React isLiveStream state) so this fires reliably even if live-detection state
  // hasn't settled or was captured stale by an older closure.
  // Tell the server a question pop-up just closed (a segment's questions are answered) so it folds
  // that segment into the ranked leaderboard (per-segment). A REST call (owner-authed), fired in ALL
  // modes — unlike video:resume, which is video-mode only — so the board updates for normal sessions.
  const emitSegmentDone = () => {
    if (!room?._id || !token) return
    fetch(`${API_URL}/responses/leaderboard/${room._id}/segment-done`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}` }
    }).catch(() => {})
  }

  // Single source of truth for the per-segment leaderboard fold: fire it whenever ANY question
  // pop-up (approval / Paste&Generate / Create-Q) goes from open -> closed, by ANY path — the last
  // question's timer auto-closing it, rejecting the last question, or the teacher closing it
  // manually. Guarantees the update fires exactly once per close and can't be bypassed by a
  // particular close path.
  const approvalPopupWasOpenRef = useRef(false)
  const textPopupWasOpenRef = useRef(false)
  const createPopupWasOpenRef = useRef(false)
  useEffect(() => {
    const open = showQuestionPopup && pendingQuestions.length > 0
    if (approvalPopupWasOpenRef.current && !open) emitSegmentDone()
    approvalPopupWasOpenRef.current = open
  }, [showQuestionPopup, pendingQuestions])
  useEffect(() => {
    const open = showTextQuestionPopup && pendingTextQuestions.length > 0
    if (textPopupWasOpenRef.current && !open) emitSegmentDone()
    textPopupWasOpenRef.current = open
  }, [showTextQuestionPopup, pendingTextQuestions])
  useEffect(() => {
    if (createPopupWasOpenRef.current && !showCreateQuestion) emitSegmentDone()
    createPopupWasOpenRef.current = showCreateQuestion
  }, [showCreateQuestion])

  // Attention cues when a GENERATED batch arrives — the auto-segment approval popup or the Paste &
  // Generate review popup opening (Create Q is the teacher's own typing: no cue). See the hook for the
  // chime / 'questions:ready' emit (once per batch) / tab-title flash.
  const generatedPopupOpen = (showQuestionPopup && pendingQuestions.length > 0)
    || (showTextQuestionPopup && pendingTextQuestions.length > 0)
  useEffect(() => { installUnlockOnInteraction() }, [])
  useGeneratedBatchCues(generatedPopupOpen, socket, room?.code)

  const resumeTeacherVideo = () => {
    // Tell students the popup window is over so they resume + jump to the live edge (fire even if the
    // teacher's own player ref isn't ready).
    if (socket && room?.code) socket.emit('video:resume', { roomCode: room.code })
    const p = ytPlayerRef.current
    if (!p) return
    let ps = null
    try { ps = p.getProgressState?.() } catch (e) { /* ignore */ }
    const live = (ps && ps.isLive === true) || videoIsLiveHint || isLiveStreamRef.current
    console.log('[VIDEO] resumeTeacherVideo', { live, isLiveState: isLiveStreamRef.current, urlHint: videoIsLiveHint, progressState: ps })
    p.playVideo?.()
    if (!(live && typeof p.seekTo === 'function')) return
    // Jump to the CURRENT live edge. seekTo issued immediately after playVideo() is often ignored
    // while the player is still transitioning out of the paused state, so it lands back at the paused
    // position. Re-seek a couple of times after the player settles, re-querying the fresh live edge
    // (seekableEnd advances in real time even while paused) each attempt.
    const seekToLiveEdge = () => {
      const pl = ytPlayerRef.current
      if (!pl || typeof pl.seekTo !== 'function') return
      let fresh = null
      try { fresh = pl.getProgressState?.() } catch (e) { /* ignore */ }
      let edge = fresh && Number.isFinite(fresh.seekableEnd) ? fresh.seekableEnd : 0
      if (!(edge > 0) && typeof pl.getDuration === 'function') edge = pl.getDuration()
      pl.seekTo(edge > 0 ? edge : 1e7, true)
      pl.playVideo?.()
    }
    seekToLiveEdge()                 // immediate attempt
    setTimeout(seekToLiveEdge, 400)  // after the player resumes out of the paused state
    setTimeout(seekToLiveEdge, 1200) // final catch for slow buffering/transition
  }

  // Acquire the tab's audio ONCE. getDisplayMedia re-prompts on every call, so the stream must persist
  // across the whole segment loop — unlike the mic path, which can re-acquire silently each segment.
  const beginVideoSession = async () => {
    if (isEnded || videoSessionActive) return
    try {
      // preferCurrentTab makes the browser's share picker default to THIS tab (and drop the
      // window/screen chooser), so the teacher just clicks "Share" once instead of hunting for the
      // right tab. Chromium-only hint; ignored elsewhere. The prompt itself can't be removed — the
      // browser always requires an explicit user confirm for screen/tab capture.
      const display = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }, preferCurrentTab: true })
      const audioTracks = display.getAudioTracks()
      if (!audioTracks.length) {
        display.getTracks().forEach(t => t.stop())
        setModelStatus('No tab audio — re-share and tick "Share tab audio"')
        return
      }
      display.getVideoTracks().forEach(t => t.stop()) // only the audio is needed
      const stream = new MediaStream(audioTracks)
      // If the teacher stops sharing via the browser UI, end the capture session.
      audioTracks[0].addEventListener('ended', () => {
        // Stop sharing: the recorder has already captured everything up to this moment. Do NOT start a new
        // window, flush: the partial window (e.g. 10 s of speech) is transcribed and added to the transcript.
        recordingActiveRef.current = false
        setVideoSessionActive(false)
        stopRecording()
      })
      streamRef.current = stream

      let selectedMimeType = 'audio/ogg'
      for (const t of ['audio/ogg;codecs=opus', 'audio/ogg', 'audio/webm;codecs=opus', 'audio/webm']) {
        if (MediaRecorder.isTypeSupported(t)) { selectedMimeType = t; break }
      }
      selectedMimeTypeRef.current = selectedMimeType

      // Fresh session state
      setTranscript(''); finalTranscriptRef.current = ''; accumulatedTranscriptRef.current = ''
      setSegmentTranscript(''); segmentTranscriptRef.current = ''
      transcriptionQueueRef.current = []; nextSequenceRef.current = 0
      pendingSequenceRef.current = 0; isProcessingQueueRef.current = false
      setCurrentSegment(segmentToStart({ lastUsed: lastSegmentRef.current, fresh: true }))
      setVideoSessionActive(true)
      // Start listening RIGHT AWAY, as soon as sharing begins: whatever is said (video playing, paused or a
      // teacher talking) is transcribed live. Silence is ignored by the engine, so nothing is wasted.
      recordingActiveRef.current = true
      setIsTranscribing(true); setModelStatus('Listening...')
      startTranscriptionWindow()
      setIsRecording(true)
    } catch (e) {
      console.error('beginVideoSession failed:', e)
      setModelStatus('Tab share cancelled')
    }
  }

  // Stop the transcription windows but KEEP the shared tab-audio stream (used at segment completion).
  const stopVideoTranscriptionLoop = async () => {
    await flushTranscription()
    if (segmentTimerRef.current) { clearInterval(segmentTimerRef.current); segmentTimerRef.current = null }
    setIsRecording(false); setIsTranscribing(false); setModelStatus('Ready')
    // streamRef intentionally kept alive for the next segment.
  }

  // Play: make sure we are listening (normally already true since sharing began) + resume the segment clock.
  const handleVideoPlay = () => {
    if (isEnded || !videoSessionActive) return
    if (!recordingActiveRef.current) {
      recordingActiveRef.current = true
      setIsTranscribing(true); setModelStatus('Listening...')
      startTranscriptionWindow()
    }
    if (isSegmentPaused) resumeSegmentTimer()
    else if (!isRecording) setIsRecording(true)
  }

  // Pause: only the segment clock is frozen. Listening continues, so words spoken while paused are still live.
  const handleVideoPause = () => {
    if (!videoSessionActive) return
    if (segmentTimerRef.current) pauseSegmentTimer()
  }

  // Broadcast the teacher's video position so students can use it as their forward-seek ceiling
  // (lets a reloaded/late-joining student catch up to where the class is).
  useEffect(() => {
    if (!isVideoMode || !socket || !room?.code) return
    const id = setInterval(() => {
      const p = ytPlayerRef.current
      if (p && typeof p.getCurrentTime === 'function') {
        const playing = typeof p.getPlayerState === 'function' ? p.getPlayerState() === 1 : true
        socket.emit('video:progress', { roomCode: room.code, time: p.getCurrentTime(), playing })
      }
    }, 2000)
    return () => clearInterval(id)
  }, [isVideoMode, socket, room?.code])

  // Hold students' video paused for the whole approval-popup window: pause the moment the popup OPENS
  // (after generation), not when the teacher's own video paused at segment-complete. Resume is handled
  // by resumeTeacherVideo() when the popup closes.
  useEffect(() => {
    if (!isVideoMode || !showQuestionPopup || !socket || !room?.code) return
    socket.emit('video:pause', { roomCode: room.code })
  }, [showQuestionPopup, isVideoMode, socket, room?.code])

  const clearTranscript = () => {
    setTranscript('')
    finalTranscriptRef.current = ''
    setSegmentTranscript('')
    segmentTranscriptRef.current = ''
  }

  const handleManualGenerateQuestions = async () => {
    const textToUse = segmentTranscript.trim() || transcript
    if (!textToUse) {
      alert('No transcript available to generate questions from.')
      return
    }

    setIsGeneratingQuestions(true)
    setGenerateQEnabled(false)

    try {
      // Manual "Generate Q" is the fail-safe RETRY of the CURRENT segment's automatic generation, so
      // it targets `currentSegment` (matching handleSegmentComplete) and does NOT advance the counter
      // — it re-does segment N, it does not move to N+1 (the next segment is bumped later by
      // startRecording when the teacher resumes).
      const questions = await generateQuestionsFromText(textToUse, currentSegment)
      if (questions && questions.length > 0) {
        presentGenerated(questions)
        // Persist the transcript only once questions exist — fire-and-forget so it never blocks.
        // Live transcript → source 'audio'; segmentIndex matches the questions (currentSegment).
        markSegmentUsed(currentSegment)
        saveTranscript(room._id, currentSegment, textToUse, roomSettings.segmentTime * 60)
          .catch((err) => console.error('[MANUAL] Failed to save transcript (questions already generated):', err))
      }
    } catch (error) {
      console.error('Manual question generation failed:', error)
      alert('Failed to generate questions: ' + error.message)
      setGenerateQEnabled(true)
    }
    setIsGeneratingQuestions(false)
  }

  const handleApproveQuestion = async (question) => {
    try {
      const response = await fetch(`${API_URL}/questions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({
          roomId: room._id,
          type: question.type,
          question: question.question,
          options: question.options,
          explanation: question.explanation,
          segmentIndex: question.segmentIndex,
          timeToAnswer: question.timeToAnswer || roomSettings.timeToAnswer || 30,
          points: question.points || roomSettings.points || 100,
          status: 'approved',
          launch: true // server saves AND sends it to students in one step (faster than saving, then emitting from here)
        })
      })

      if (response.ok) {
        const data = await response.json()
        setGeneratedQuestions(prev => [data.question, ...prev])

        // Emit to students via socket (only if the server did not already launch it)
        if (!data.launched && socket && isConnected) {
          socket.emit('new_question', {
            roomCode: room.code,
            question: data.question
          })
        }
      }
    } catch (error) {
      console.error('Failed to save question:', error)
    }
  }

  // Review finished (or closed): clear the segment's text and start the next segment.
  const endReviewAndResume = () => {
    setShowQuestionPopup(false)
    setChoiceSets(null)
    setPendingQuestions([])
    setSegmentTranscript('')
    segmentTranscriptRef.current = ''
    finalTranscriptRef.current = ''
    setIsPendingReview(false)
    setGenerateQEnabled(true)
    setSegmentTimeLeft(roomSettings.segmentTime * 60)
    startRecording({ resetSegment: false })
    if (isVideoMode) resumeTeacherVideo() // resume the video (live: jump to live edge) after review
    if (isVideoMode && streamRef.current?.active && !recordingActiveRef.current) { // keep listening after review even if the video stays paused
      recordingActiveRef.current = true; setIsTranscribing(true); setModelStatus('Listening...'); startTranscriptionWindow()
    }
    // leaderboard fold fires via the pop-up-close watcher (approvalPopupWasOpenRef) on close
  }

  const saveQuestion = async (q, launch) => {
    const r = await fetch(`${API_URL}/questions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
      body: JSON.stringify({
        roomId: room._id, type: q.type, question: q.question, options: q.options, explanation: q.explanation,
        segmentIndex: q.segmentIndex, timeToAnswer: q.timeToAnswer || roomSettings.timeToAnswer || 30,
        points: q.points || roomSettings.points || 100, status: 'approved', launch
      })
    })
    if (!r.ok) throw new Error('Could not save the question. Try again.')
    return r.json()
  }

  // Send a whole set at once (One Go). Timer per question = Time to Answer from Room Settings.
  const releaseSet = async (questions) => {
    const per = Math.min(300, Math.max(5, Number(roomSettings.timeToAnswer) || 30))
    const payload = { roomId: room._id, questionIds: questions.map(q => q._id), perQuestionSec: per, windowSec: per * questions.length + 10, /* no retry round: 10s slack only */ leadSec: 0 }
    try {
      await releaseOneGo(payload)
    } catch (e) {
      if (e.message !== 'one_go_active') throw e
      // The earlier set stays "open" after its timers have run out: close it, but never while students are still answering.
      const { set: open } = await fetchCurrentSet(room._id)
      const answering = open && (!open.strict || teacherOneGo.serverNow() < open.startAt + open.questionIds.length * open.perQuestionSec * 1000)
      if (answering) throw new Error('Students are still answering the last set. Try again when its timer ends.')
      if (open) await endOneGo(open.setId)
      await releaseOneGo(payload)
    }
    return per * questions.length
  }

  // One tap on Type A / Type B: launch it to students, then start the next segment.
  const launchSet = async (label) => {
    const qs = choiceSets[label]
    // a single question, or One Go switched off on the server
    if (qs.length > 1 && !oneGoFeatures.oneGo) { setChoiceSets(null); setPendingQuestions(qs); setShowQuestionPopup(true); return }
    setChoiceBusy(true); setChoiceError('')
    try {
      let seconds
      if (qs.length === 1) {
        const data = await saveQuestion(qs[0], true)
        if (data.blocked) throw new Error('A set is still open for students. Try again when it ends.')
        if (!data.launched && socket && isConnected) socket.emit('new_question', { roomCode: room.code, question: data.question })
        setGeneratedQuestions(prev => [data.question, ...prev])
        seconds = data.question.timeToAnswer || roomSettings.timeToAnswer || 30
      } else {
        let saved = savedSetsRef.current[label]
        if (!saved) {
          const r = await fetch(`${API_URL}/questions/bulk`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
            body: JSON.stringify({ roomId: room._id, questions: qs.map(q => ({ ...q, timeToAnswer: q.timeToAnswer || roomSettings.timeToAnswer || 30, points: q.points || roomSettings.points || 100 })) })
          })
          if (!r.ok) throw new Error('Could not save the questions. Try again.')
          saved = (await r.json()).questions
          savedSetsRef.current[label] = saved
          setGeneratedQuestions(prev => [...[...saved].reverse(), ...prev])
        }
        seconds = await releaseSet(saved)
        teacherOneGo.refresh()
      }
      setTimeout(emitSegmentDone, (seconds + 2) * 1000) // add this segment to the leaderboard once answering is over
      endReviewAndResume()
    } catch (e) {
      setChoiceError(e.message || 'Could not launch. Try again.')
    } finally {
      setChoiceBusy(false)
    }
  }

  const handleRejectQuestion = (question) => {
    console.log('Question rejected:', question.question)
  }

  // Handle approve from TextQuestionApprovalPopup (text-based questions)
  const handleTextQuestionApprove = async (question) => {
    try {
      const response = await fetch(`${API_URL}/questions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({
          roomId: room._id,
          type: question.type,
          question: question.question,
          options: question.options,
          explanation: question.explanation,
          segmentIndex: question.segmentIndex,
          timeToAnswer: question.timeToAnswer || roomSettings.timeToAnswer || 30,
          points: question.points || roomSettings.points || 100,
          status: 'approved',
          launch: true // server saves AND sends it to students in one step (faster than saving, then emitting from here)
        })
      })

      if (response.ok) {
        const data = await response.json()
        setGeneratedQuestions(prev => [data.question, ...prev])

        if (!data.launched && socket && isConnected) {
          socket.emit('new_question', {
            roomCode: room.code,
            question: data.question
          })
        }
      }
    } catch (error) {
      console.error('Failed to save text question:', error)
    }
  }

  const handleTextQuestionReject = (question) => {
    console.log('Text question rejected:', question.question)
  }

  const handleTextQuestionClose = () => {
    setShowTextQuestionPopup(false)
    setPendingTextQuestions([])
    // leaderboard fold fires via the pop-up-close watcher (textPopupWasOpenRef) on close
  }

  const handleCreateQuestion = async (questionData) => {
    try {
      const response = await fetch(`${API_URL}/questions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({
          roomId: room._id,
          type: questionData.type,
          question: questionData.question,
          options: questionData.options,
          timeToAnswer: questionData.timeToAnswer || roomSettings.timeToAnswer || 30,
          points: questionData.points || roomSettings.points || 100,
          status: 'approved',
          launch: true // server saves AND sends it to students in one step (faster than saving, then emitting from here)
        })
      })

      if (response.ok) {
        const data = await response.json()
        setGeneratedQuestions(prev => [data.question, ...prev])

        // Emit to socket for students to receive (include roomCode)
        console.log('Emitting new_question event:', { roomCode: room.code, question: data.question })
        console.log('Socket connected:', !!socket, 'isConnected:', isConnected, 'isRoomJoined:', isRoomJoined)
        if (data.launched) {
          // already sent to students by the server
        } else if (socket && isConnected) {
          socket.emit('new_question', {
            roomCode: room.code,
            question: data.question
          })
          console.log('new_question event emitted successfully')
        } else {
          console.error('Socket not available or not connected:', { socket: !!socket, isConnected })
        }
      } else {
        const errorData = await response.json()
        console.error('Failed to save question:', errorData)
        alert('Failed to save question: ' + (errorData.error || 'Unknown error'))
      }
    } catch (error) {
      console.error('Failed to create question:', error)
      alert('Failed to create question')
    }
  }

  const formatTime = (seconds) => {
    const mins = Math.floor(seconds / 60)
    const secs = seconds % 60
    return `${mins}:${secs.toString().padStart(2, '0')}`
  }

  if (isLoading) {
    return (
      <div style={{ display: 'flex', minHeight: '100vh', background: 'var(--bg-primary)' }}>
        <Sidebar user={user} />
        <div style={{ flex: 1, marginLeft: 'var(--sidebar-width, 240px)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div style={{ textAlign: 'center' }}>
            <div style={{
              width: '48px',
              height: '48px',
              border: '4px solid var(--border-color)',
              borderTopColor: 'var(--accent)',
              borderRadius: '50%',
              animation: 'spin 1s linear infinite',
              margin: '0 auto 16px'
            }} />
            <p style={{ color: 'var(--text-secondary)' }}>Loading room...</p>
          </div>
        </div>
      </div>
    )
  }

  if (!room) {
    return (
      <div style={{ display: 'flex', minHeight: '100vh', background: 'var(--bg-primary)' }}>
        <Sidebar user={user} />
        <div style={{ flex: 1, marginLeft: 'var(--sidebar-width, 240px)', padding: '32px' }}>
          <div style={{ background: 'var(--bg-card)', borderRadius: '16px', padding: '32px', textAlign: 'center' }}>
            <h2 style={{ color: 'var(--text-primary)' }}>{error || 'Room not found'}</h2>
            <button onClick={() => navigate('/teacher')} style={{
              marginTop: '16px',
              padding: '12px 24px',
              background: 'var(--accent-solid)',
              color: 'white',
              border: 'none',
              borderRadius: '10px',
              cursor: 'pointer'
            }}>
              Back to Dashboard
            </button>
          </div>
        </div>
      </div>
    )
  }

  const isEnded = !!room.endedAt

  return (
    <div style={{ display: 'flex', minHeight: '100vh', background: 'var(--bg-primary)', width: '100vw', maxWidth: '100vw', overflowX: 'hidden' }}>
      <Sidebar user={user} />

      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', marginLeft: 'var(--sidebar-width, 240px)', minWidth: 0, maxWidth: 'calc(100vw - var(--sidebar-width, 240px))', overflowX: 'hidden' }}>
        <PageHeader isMobile={isMobile} icon={room.settings?.mode === 'video' ? Clapperboard : MicIcon} eyebrow={room.endedAt ? 'Teacher console · ended' : 'Teacher console · live'} title={room.name} />

        {/* Content */}
        <div style={{ flex: 1, padding: isMobile ? '16px' : '24px 32px', width: '100%', boxSizing: 'border-box', overflowX: 'hidden' }}>
          {error && (
            <div style={{ background: '#fef2f2', border: '1px solid #fecaca', borderRadius: '8px', padding: '12px', marginBottom: '16px', color: '#dc2626' }}>
              {error}
            </div>
          )}

          {/* Room Code Row */}
          <div style={{
            display: 'flex',
            alignItems: 'center',
            gap: '12px',
            flexWrap: 'wrap',
            background: 'var(--bg-card)',
            borderRadius: 'var(--radius-lg)',
            border: '1px solid var(--border-color)',
            boxShadow: 'var(--shadow-md)',
            padding: '12px 16px',
            marginBottom: '20px',
            maxWidth: '100%',
            boxSizing: 'border-box'
          }}>
            <button onClick={() => navigate('/teacher')} style={{
              padding: '8px 12px',
              background: 'var(--nav-hover)',
              color: 'var(--text-primary)',
              border: 'none',
              borderRadius: '8px',
              cursor: 'pointer',
              fontSize: '18px',
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center'
            }}>
              <ArrowLeft size={18} aria-hidden="true" />
            </button>

            <div data-tour="room-code" style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: '4px',
              padding: '8px 20px',
              border: '2px solid var(--border-color)',
              borderRadius: '10px'
            }}>
              <span style={{ fontSize: '28px', fontWeight: '700', color: codeColor, letterSpacing: '4px' }}>
                {room.code}
              </span>
              <button onClick={copyRoomCode} disabled={isEnded} style={{
                padding: '4px 12px',
                background: isEnded ? '#9ca3af' : (copied ? '#10b981' : 'var(--accent-solid)'),
                color: 'white',
                border: 'none',
                borderRadius: '4px',
                fontSize: '12px',
                cursor: isEnded ? 'not-allowed' : 'pointer'
              }}>
                {copied ? <><Ico as={Check} /> Copied</> : <><Ico as={Copy} /> Copy</>}
              </button>
            </div>

            {/* Live participant count — seeded on load, kept current by room:joined / room:left */}
            <div style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '4px',
              padding: '8px 20px',
              border: '2px solid var(--border-color)',
              borderRadius: '10px'
            }}>
              <span style={{ fontSize: '28px', fontWeight: '700', color: codeColor }}>
                {totalParticipants}
              </span>
              <span style={{ fontSize: '12px', color: 'var(--text-secondary)', fontWeight: '600', whiteSpace: 'nowrap' }}>
                <Ico as={Users} /> Participants
              </span>
            </div>

            <div style={{ flex: 1, minWidth: 0, display: isMobile ? 'none' : 'block' }} />

            {/* Segment Timer Display */}
            {isRecording && (
              <div style={{
                padding: '8px 16px',
                background: 'rgba(239, 68, 68, 0.1)',
                borderRadius: '8px',
                display: 'flex',
                alignItems: 'center',
                gap: '8px'
              }}>
                <span style={{ fontSize: '14px', color: '#ef4444', fontWeight: '600' }}>
                  Segment {currentSegment}
                </span>
                <span style={{ fontSize: '20px', color: '#ef4444', fontWeight: '700' }}>
                  {formatTime(segmentTimeLeft)}
                </span>
              </div>
            )}

            {/* Paste & Generate Button */}
            {!isEnded && (
              <button
                data-tour="paste-generate"
                onClick={() => { setPastedText(''); setShowTextToQuestions(true) }}
                style={{
                  padding: '8px 16px',
                  background: 'var(--success-solid)',
                  color: 'white',
                  border: 'none',
                  borderRadius: '8px',
                  fontSize: '14px',
                  fontWeight: '500',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px'
                }}
              >
                <Ico as={FileText} /> Paste & Generate
              </button>
            )}

            {/* Create Question Button */}
            {!isEnded && (
              <button
                onClick={() => setShowCreateQuestion(true)}
                style={{
                  padding: '8px 16px',
                  background: 'var(--accent-solid)',
                  color: 'white',
                  border: 'none',
                  borderRadius: '8px',
                  fontSize: '14px',
                  fontWeight: '500',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px'
                }}
              >
                <Ico as={PenLine} /> Create Q
              </button>
            )}

            {/* Send One Go (flagged) */}
            {!isEnded && oneGoFeatures.oneGo && (
              <button
                onClick={() => setShowOneGo(true)}
                style={{ padding: '8px 16px', background: 'transparent', color: 'var(--accent-solid)', border: '1px solid var(--accent-solid)', borderRadius: '8px', fontSize: '14px', fontWeight: '500', cursor: 'pointer' }}
              >
                Send One Go
              </button>
            )}

            {/* Sound on/off for the attention chimes (per device) */}
            <SoundToggle />

            {/* Settings Dropdown */}
            <div style={{ position: 'relative' }} ref={settingsRef}>
              <button
                data-tour="settings"
                onClick={() => setShowSettings(true)}
                style={{
                  padding: '8px 16px',
                  background: 'var(--nav-hover)',
                  color: 'var(--text-primary)',
                  border: '1px solid var(--border-color)',
                  borderRadius: '8px',
                  fontSize: '14px',
                  fontWeight: '500',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px'
                }}
              >
                <Ico as={Settings} /> Settings
              </button>

              <RoomSettingsModal
                isOpen={showSettings}
                onClose={() => setShowSettings(false)}
                settings={roomSettings}
                onSave={async (newSettings) => {
                  setRoomSettings(newSettings)
                  // Persist settings to backend
                  try {
                    await fetch(`${API_URL}/rooms/${room._id}`, {
                      method: 'PUT',
                      headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${token}`
                      },
                      body: JSON.stringify({ settings: newSettings })
                    })
                  } catch (err) {
                    console.error('Failed to save room settings:', err)
                  }
                  setShowSettings(false)
                }}
              />
            </div>

            {/* End Room Button */}
            {!isEnded && (
              <button data-tour="end-room" onClick={handleEndRoom} style={{
                padding: '8px 16px',
                background: '#ef4444',
                color: 'white',
                border: 'none',
                borderRadius: '8px',
                fontSize: '14px',
                fontWeight: '600',
                cursor: 'pointer'
              }}>
                End Room
              </button>
            )}
          </div>

          {/* Session overview (live numbers the page already has) */}
          <SessionOverview
            students={totalParticipants}
            activePolls={teacherOneGo.set && teacherOneGo.set.phase === 'open' ? 1 : 0}
            responses={Object.values(answerCounts || {}).reduce((a, b) => a + (Number(b) || 0), 0)}
          />

          {/* One Go live panel: exactly what is happening in the set */}
          {oneGoFeatures.oneGo && teacherOneGo.set && teacherOneGo.set.setId !== dismissedSet && (
            <OneGoLivePanel key={teacherOneGo.set.setId} setId={teacherOneGo.set.setId} onDismiss={() => setDismissedSet(teacherOneGo.set.setId)} onEnded={() => teacherOneGo.refresh()} />
          )}

          {/* Microphone and Transcription Row - 30/70 Split */}
          <div style={{ display: 'flex', gap: '20px', height: isMobile ? 'auto' : '470px', marginBottom: '20px', flexWrap: 'wrap', overflowX: 'hidden' }}>
            {/* Microphone / Video Card */}
            <div style={{
              flex: isMobile ? '1 1 100%' : (isVideoMode ? '1 1 calc(60% - 10px)' : '1 1 calc(30% - 10px)'),
              minWidth: isMobile ? 0 : '280px',
              maxWidth: '100%',
              background: 'var(--bg-card)',
              borderRadius: 'var(--radius-lg)',
              border: '1px solid var(--border-color)',
              boxShadow: 'var(--shadow-md)',
              padding: '20px',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: '12px',
              boxSizing: 'border-box',
              overflow: 'hidden'
            }}>
              {/* Video player (video mode) */}
              {isVideoMode && (
                <div style={{ width: '100%' }}>
                  {/* Editable YouTube link (live or normal) */}
                  <div style={{ marginBottom: '10px' }}>
                    {!editingLink ? (
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <span style={{ flex: 1, minWidth: 0, fontSize: '12px', color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {roomSettings.videoUrl || 'No link set'}
                        </span>
                        <button
                          onClick={() => { setLinkDraft(roomSettings.videoUrl || ''); setLinkError(''); setEditingLink(true) }}
                          disabled={isEnded}
                          style={{
                            padding: '5px 12px', fontSize: '12px', fontWeight: 600,
                            background: 'transparent', color: 'var(--accent)',
                            border: '1px solid var(--accent)', borderRadius: 'var(--radius)',
                            cursor: isEnded ? 'not-allowed' : 'pointer', whiteSpace: 'nowrap'
                          }}
                        >
                          Edit link
                        </button>
                      </div>
                    ) : (
                      <div>
                        <input
                          type="text"
                          value={linkDraft}
                          onChange={(e) => { setLinkDraft(e.target.value); if (linkError) setLinkError('') }}
                          placeholder="Paste YouTube live or video link"
                          autoFocus
                          style={{
                            width: '100%', padding: '9px 12px', fontSize: '13px',
                            border: '1px solid var(--border)', borderRadius: 'var(--radius)', boxSizing: 'border-box'
                          }}
                        />
                        {linkError && (
                          <p style={{ margin: '6px 0 0', fontSize: '12px', color: '#dc2626' }}>{linkError}</p>
                        )}
                        {videoSessionActive && (
                          <p style={{ margin: '6px 0 0', fontSize: '12px', color: '#b45309' }}>
                            A capture session is active — changing the link reloads the player.
                          </p>
                        )}
                        <div style={{ display: 'flex', gap: '8px', marginTop: '8px' }}>
                          <button
                            onClick={saveVideoLink}
                            disabled={linkSaving || !isValidYouTube(linkDraft)}
                            style={{
                              padding: '7px 16px', fontSize: '12px', fontWeight: 600,
                              background: (linkSaving || !isValidYouTube(linkDraft)) ? '#9ca3af' : 'var(--accent-gradient)',
                              color: '#fff', border: 'none', borderRadius: 'var(--radius)',
                              cursor: (linkSaving || !isValidYouTube(linkDraft)) ? 'not-allowed' : 'pointer'
                            }}
                          >
                            {linkSaving ? 'Saving…' : 'Save'}
                          </button>
                          <button
                            onClick={() => { setEditingLink(false); setLinkError('') }}
                            disabled={linkSaving}
                            style={{
                              padding: '7px 16px', fontSize: '12px', fontWeight: 600,
                              background: 'transparent', color: 'var(--text-secondary)',
                              border: '1px solid var(--border)', borderRadius: 'var(--radius)', cursor: 'pointer'
                            }}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                  {isLiveStream && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '8px' }}>
                      <span style={{ width: '8px', height: '8px', borderRadius: '50%', background: '#ef4444', animation: 'blink 1s infinite' }} />
                      <span style={{ fontSize: '12px', color: '#ef4444', fontWeight: 700, letterSpacing: '0.03em' }}>LIVE</span>
                    </div>
                  )}
                  {videoId ? (
                    <YouTubeVideo
                      videoId={videoId}
                      controls={true}
                      playerRef={ytPlayerRef}
                      onPlay={handleVideoPlay}
                      onPause={handleVideoPause}
                      onEnd={handleVideoPause}
                      onLiveStatus={handleLiveStatus}
                    />
                  ) : (
                    <div style={{ padding: '20px', textAlign: 'center', color: '#dc2626', fontSize: '13px' }}>
                      Invalid YouTube link for this room.
                    </div>
                  )}
                  {videoId && !videoSessionActive && (
                    <button
                      data-tour="start-capture"
                      onClick={beginVideoSession}
                      disabled={isEnded}
                      style={{
                        width: '100%',
                        marginTop: '12px',
                        padding: '11px 16px',
                        background: isEnded ? '#9ca3af' : 'var(--accent-gradient)',
                        color: '#fff',
                        border: 'none',
                        borderRadius: 'var(--radius)',
                        fontSize: '13px',
                        fontWeight: 600,
                        cursor: isEnded ? 'not-allowed' : 'pointer'
                      }}
                    >
                      Start Session (share this tab's audio)
                    </button>
                  )}
                  <p style={{ margin: '10px 0 0', fontSize: '12px', color: 'var(--text-secondary)', textAlign: 'center' }}>
                    {videoSessionActive
                      ? (isTranscribing ? 'Listening live: whatever is said appears as it is spoken.' : 'Session ready.')
                      : 'Share this tab’s audio: transcription starts live the moment you share.'}
                    {'  '}{modelStatus}
                  </p>
                </div>
              )}

              {/* Mic controls (normal mode) */}
              {!isVideoMode && (
              <>
              {/* Mic Button */}
              <button data-tour="start-capture"
                onClick={toggleRecording}
                disabled={isEnded}
                style={{
                  width: '80px',
                  height: '80px',
                  borderRadius: '50%',
                  background: isEnded
                    ? 'linear-gradient(135deg, #6b7280, #9ca3af)'
                    : (isRecording
                        ? 'linear-gradient(135deg, #dc2626, #ef4444)'
                        : 'linear-gradient(135deg, #10b981, #059669)'),
                  color: 'white',
                  border: 'none',
                  cursor: isEnded ? 'not-allowed' : 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: '32px',
                  boxShadow: isRecording
                    ? '0 0 30px rgba(239, 68, 68, 0.5)'
                    : '0 8px 25px rgba(16, 185, 129, 0.4)',
                  transform: isRecording ? 'scale(1.05)' : 'scale(1)',
                  transition: 'all 0.3s ease'
                }}
              >
                {isRecording ? (
                  <svg width="32" height="32" viewBox="0 0 24 24" fill="white">
                    <rect x="6" y="6" width="12" height="12" rx="2"/>
                  </svg>
                ) : (
                  <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/>
                    <path d="M19 10v2a7 7 0 0 1-14 0v-2"/>
                    <line x1="12" x2="12" y1="19" y2="22"/>
                  </svg>
                )}
              </button>

              {/* Status Text */}
              <div style={{ textAlign: 'center' }}>
                <p style={{ margin: 0, fontSize: '16px', fontWeight: '600', color: isRecording ? '#ef4444' : 'var(--text-primary)' }}>
                  {isTranscribing ? 'Listening...' : (isRecording ? 'Recording...' : 'Start Recording')}
                </p>
                <p style={{ margin: '4px 0 0', fontSize: '12px', color: 'var(--text-secondary)' }}>
                  {modelStatus}
                </p>
              </div>

              {/* Live indicator */}
              {isRecording && (
                <div style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '6px 12px',
                  background: 'rgba(239, 68, 68, 0.1)',
                  borderRadius: '20px'
                }}>
                  <div style={{ width: '8px', height: '8px', borderRadius: '50%', background: '#ef4444', animation: 'blink 1s infinite' }} />
                  <span style={{ fontSize: '12px', color: '#ef4444', fontWeight: '500' }}>LIVE</span>
                </div>
              )}
              </>
              )}

              {/* Settings Labels Below Mic */}
              <div style={{
                width: '100%',
                background: 'var(--bg-primary)',
                borderRadius: '10px',
                padding: '10px',
                fontSize: '11px'
              }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ color: 'var(--text-secondary)' }}>Provider:</span>
                    <span style={{ color: 'var(--text-primary)', fontWeight: '600' }}>{roomSettings.questionProvider || 'minimax'}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ color: 'var(--text-secondary)' }}>Time/Answer:</span>
                    <span style={{ color: 'var(--text-primary)', fontWeight: '600' }}>{roomSettings.timeToAnswer}s</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ color: 'var(--text-secondary)' }}>Points:</span>
                    <span style={{ color: 'var(--text-primary)', fontWeight: '600' }}>{roomSettings.points}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ color: 'var(--text-secondary)' }}>Segment Time:</span>
                    <span style={{ color: 'var(--text-primary)', fontWeight: '600' }}>{roomSettings.segmentTime} min</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ color: 'var(--text-secondary)' }}>Questions per option:</span>
                    <span style={{ color: 'var(--text-primary)', fontWeight: '600' }}>{Object.values(countsFromSettings(roomSettings)).reduce((a, b) => a + b, 0)}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ color: 'var(--text-secondary)' }}>Difficulty:</span>
                    <span style={{ color: 'var(--text-primary)', fontWeight: '600', textTransform: 'capitalize' }}>{roomSettings.difficulty}</span>
                  </div>
                </div>
              </div>
            </div>

            {/* Transcription Card */}
            <div data-tour="transcript" style={{
              flex: isMobile ? '1 1 100%' : (isVideoMode ? '1 1 calc(40% - 10px)' : '1 1 calc(70% - 10px)'),
              minWidth: isMobile ? 0 : '300px',
              maxWidth: '100%',
              minHeight: isMobile ? '260px' : undefined,
              background: 'var(--bg-card)',
              borderRadius: 'var(--radius-lg)',
              border: '1px solid var(--border-color)',
              boxShadow: 'var(--shadow-md)',
              padding: '20px',
              display: 'flex',
              flexDirection: 'column',
              boxSizing: 'border-box'
            }}>
              <div style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '8px',
                flexWrap: 'wrap',
                marginBottom: '12px',
                paddingBottom: '12px',
                borderBottom: '1px solid var(--border-color)'
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
                  <span style={{ fontSize: '18px', display: 'inline-flex', color: 'var(--accent)' }}><MicIcon size={18} aria-hidden="true" /></span>
                  <span style={{ fontSize: '16px', fontWeight: '600', color: 'var(--text-primary)' }}>
                    Current Segment Transcription
                  </span>
                  {isTranscribing && (
                    <div style={{ padding: '2px 8px', background: '#fef2f2', borderRadius: '10px', fontSize: '10px', color: '#ef4444', fontWeight: '600' }}>
                      LIVE
                    </div>
                  )}
                </div>
                <div style={{ display: 'flex', gap: '8px' }}>
                  {transcript && (
                    <button onClick={clearTranscript} style={{
                      padding: '4px 12px',
                      background: 'transparent',
                      border: '1px solid var(--border-color)',
                      borderRadius: '6px',
                      fontSize: '12px',
                      color: 'var(--text-secondary)',
                      cursor: 'pointer'
                    }}>
                      <Ico as={X} /> Clear
                    </button>
                  )}
                  <button
                    onClick={handleManualGenerateQuestions}
                    disabled={isGeneratingQuestions || !transcript || !generateQEnabled}
                    style={{
                      padding: '4px 12px',
                      background: 'var(--accent-solid)',
                      color: 'white',
                      border: 'none',
                      borderRadius: '6px',
                      fontSize: '12px',
                      fontWeight: '500',
                      cursor: isGeneratingQuestions || !transcript || !generateQEnabled ? 'not-allowed' : 'pointer',
                      opacity: isGeneratingQuestions || !transcript || !generateQEnabled ? 0.6 : 1,
                      display: 'flex',
                      alignItems: 'center',
                      gap: '4px'
                    }}
                  >
                    {isGeneratingQuestions ? <><Ico as={Hourglass} /> Generating...</> : <><Ico as={RefreshCw} /> Generate Q</>}
                  </button>
                </div>
              </div>

              <div ref={transcriptRef} style={{
                flex: 1,
                fontSize: '15px',
                lineHeight: '1.8',
                color: transcript ? 'var(--text-primary)' : 'var(--text-secondary)',
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                // Cap the height so a long transcript scrolls INSIDE this box instead of growing the
                // card and forcing the whole page to scroll.
                maxHeight: isMobile ? '220px' : '470px',
                overflowY: 'auto'
              }}>
                {transcript || interimText ? (<>{transcript}{interimText && <span style={{ opacity: 0.55 }}>{interimText}</span>}</>) : (
                  <span style={{ fontStyle: 'italic' }}>
                    {isVideoMode ? 'Start the session (share tab audio): the words appear here live as they are spoken.' : 'Click the microphone to start real-time transcription.'}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Third Row - Session Questions (flex) + Leaderboard (flex) */}
          <div style={{ display: 'flex', gap: '20px', flexWrap: 'wrap', width: '100%', overflowX: 'hidden', boxSizing: 'border-box' }}>
            {/* Session Questions - flexible width */}
            <div style={{ flex: isMobile ? '1 1 100%' : '1 1 calc(70% - 10px)', minWidth: isMobile ? 0 : '300px', maxWidth: '100%', background: 'var(--bg-card)', borderRadius: 'var(--radius-lg)', border: '1px solid var(--border-color)', boxShadow: 'var(--shadow-md)', padding: '20px', boxSizing: 'border-box', overflow: 'hidden' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '16px' }}>
              <span style={{ fontSize: '20px', display: 'inline-flex', color: 'var(--accent)' }}><FileText size={20} aria-hidden="true" /></span>
              <span style={{ fontSize: '16px', fontWeight: '600', color: 'var(--text-primary)' }}>
                Session Questions
              </span>
              {generatedQuestions.length > 0 && (
                <span style={{
                  padding: '2px 10px',
                  background: 'var(--tint-success-bg)',
                  color: 'var(--tint-success-fg)',
                  borderRadius: '12px',
                  fontSize: '12px',
                  fontWeight: '600'
                }}>
                  {generatedQuestions.length}
                </span>
              )}
            </div>

            {generatedQuestions.length > 0 ? (
              <div style={{ position: 'relative' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', maxHeight: '60vh', overflowY: 'auto', paddingRight: '4px' }}>
                {generatedQuestions.map((q, index) => (
                  <div key={q._id || index} style={{
                    padding: '14px 16px',
                    background: 'var(--bg-primary)',
                    borderRadius: '10px',
                    border: '1px solid var(--border-color)',
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: '12px'
                  }}>
                    <span style={{
                      width: '28px',
                      height: '28px',
                      borderRadius: '50%',
                      background: 'var(--accent-solid)',
                      color: 'white',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontSize: '12px',
                      fontWeight: '600',
                      flexShrink: 0
                    }}>
                      {index + 1}
                    </span>
                    <div style={{ flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px' }}>
                        <span style={{
                          padding: '2px 8px',
                          borderRadius: '4px',
                          fontSize: '10px',
                          fontWeight: '600',
                          background: q.type === 'MCQ' ? 'color-mix(in srgb, var(--accent) 13%, transparent)' : q.type === 'TF' ? '#10b98120' : '#8b5cf620',
                          color: q.type === 'MCQ' ? 'var(--accent)' : q.type === 'TF' ? '#10b982' : '#8b5cf6'
                        }}>
                          {q.type}
                        </span>
                        <span style={{
                          padding: '2px 8px',
                          borderRadius: '4px',
                          fontSize: '10px',
                          fontWeight: '600',
                          background: 'var(--tint-warn-bg)',
                          color: 'var(--tint-warn-fg)'
                        }}>
                          {q.points || 100} pts
                        </span>
                      </div>
                      <p style={{ margin: '0 0 12px 0', fontSize: '14px', color: 'var(--text-primary)', lineHeight: '1.5', fontWeight: '500' }}>
                        {q.question}
                      </p>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                        {(q.options || []).map((opt, optIdx) => {
                          const letter = String.fromCharCode(65 + optIdx)
                          return (
                            <div key={optIdx} style={{
                              padding: '8px 12px',
                              background: opt.isCorrect ? 'var(--tint-success-bg)' : 'var(--bg-secondary)',
                              border: `2px solid ${opt.isCorrect ? 'var(--tint-success-border)' : 'var(--border-color)'}`,
                              borderRadius: '6px',
                              display: 'flex',
                              alignItems: 'center',
                              gap: '8px',
                              fontSize: '13px',
                              color: opt.isCorrect ? 'var(--tint-success-fg)' : 'var(--text-primary)'
                            }}>
                              <span style={{
                                width: '22px',
                                height: '22px',
                                borderRadius: '50%',
                                background: opt.isCorrect ? '#059669' : 'var(--border-color)',
                                color: 'white',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                fontSize: '11px',
                                fontWeight: '700',
                                flexShrink: 0
                              }}>
                                {letter}
                              </span>
                              <span style={{ fontWeight: opt.isCorrect ? '600' : '400' }}>
                                {opt.text}
                              </span>
                              {opt.isCorrect && (
                                <span style={{ marginLeft: 'auto', fontSize: '12px', display: 'inline-flex' }}><Check size={14} strokeWidth={2.75} aria-label="Correct" /></span>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '4px', marginLeft: '8px' }}>
                      <span style={{
                        padding: '4px 10px',
                        borderRadius: '6px',
                        fontSize: '11px',
                        fontWeight: '600',
                        background: (answerCounts[q._id] || 0) > 0 ? 'var(--tint-success-bg)' : 'var(--tint-warn-bg)',
                        color: (answerCounts[q._id] || 0) > 0 ? 'var(--tint-success-fg)' : 'var(--tint-warn-fg)'
                      }}>
                        {answerCounts[q._id] || 0}/{totalParticipants}
                      </span>
                      <span style={{ fontSize: '10px', color: 'var(--text-secondary)' }}>answered</span>
                    </div>
                  </div>
                ))}
              </div>
              {generatedQuestions.length > 6 && (
                <div style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: '36px', background: 'linear-gradient(to bottom, rgba(var(--bg-card-rgb), 0), rgba(var(--bg-card-rgb), 1))', pointerEvents: 'none', borderRadius: '0 0 10px 10px' }} />
              )}
              </div>
            ) : (
              <div style={{
                textAlign: 'center',
                padding: '32px',
                color: 'var(--text-secondary)',
                fontSize: '13px'
              }}>
                No questions generated yet. Start recording to auto-generate questions.
              </div>
            )}
            </div>
            {/* Leaderboard - flexible width */}
            <div style={{ flex: isMobile ? '1 1 100%' : '1 1 calc(30% - 10px)', minWidth: isMobile ? 0 : '280px', maxWidth: '100%', background: 'var(--bg-card)', borderRadius: 'var(--radius-lg)', border: '1px solid var(--border-color)', boxShadow: 'var(--shadow-md)', padding: '20px', boxSizing: 'border-box', overflow: 'hidden' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '16px' }}>
                <span style={{ fontSize: '20px', display: 'inline-flex', color: '#f59e0b' }}><Trophy size={20} aria-hidden="true" /></span>
                <span style={{ fontSize: '16px', fontWeight: '600', color: 'var(--text-primary)' }}>
                  Leaderboard
                </span>
              </div>
              <ErrorBoundary message="Leaderboard unavailable">
                <Leaderboard roomId={room?._id} token={token} socket={socket} />
              </ErrorBoundary>
            </div>
          </div>
        </div>
      </div>

      {/* Question Approval Popup */}
      {showQuestionPopup && pendingQuestions.length > 0 && (
        <QuestionApprovalPopup
          questions={pendingQuestions}
          onApprove={handleApproveQuestion}
          onReject={handleRejectQuestion}
          onComplete={endReviewAndResume}
          onClose={endReviewAndResume}
        />
      )}

      {choiceSets && (
        <QuestionSetChooser sets={choiceSets} busy={choiceBusy} error={choiceError}
          onLaunch={launchSet} seconds={Number(roomSettings.timeToAnswer) || 30} onClose={endReviewAndResume} />
      )}

      {showOneGo && (
        <OneGoDialog roomId={room._id}
          onClose={() => setShowOneGo(false)}
          onSent={() => teacherOneGo.refresh()} />
      )}

      {/* Create Question Overlay */}
      {showCreateQuestion && (
        <CreateQuestionOverlay
          isOpen={showCreateQuestion}
          onClose={() => setShowCreateQuestion(false)}
          onLaunch={handleCreateQuestion}
        />
      )}

      {/* Text to Questions Popup */}
      {showTextToQuestions && (
        <TextToQuestionsPopup
          isOpen={showTextToQuestions}
          onClose={() => setShowTextToQuestions(false)}
          onGenerate={handleTextToQuestionsGenerate}
          roomSettings={roomSettings}
          isGenerating={isGeneratingFromText}
          initialText={pastedText}
        />
      )}

      {/* Generating Questions Popup */}
      {showGeneratingPopup && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: 'rgba(0, 0, 0, 0.7)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 3000
        }}>
          <div style={{
            background: 'var(--bg-card)',
            borderRadius: '20px',
            padding: '32px',
            textAlign: 'center',
            minWidth: '280px',
            boxShadow: '0 25px 80px rgba(0,0,0,0.4)',
            border: '1px solid var(--border-color)'
          }}>
            <div style={{
              fontSize: '48px',
              marginBottom: '16px',
              animation: 'spin 1s linear infinite',
              display: 'inline-flex', color: 'var(--accent)'
            }}><LoaderCircle size={48} aria-hidden="true" /></div>
            <h3 style={{
              margin: '0 0 8px',
              color: 'var(--text-primary)',
              fontSize: '18px',
              fontWeight: '600'
            }}>Generating Questions...</h3>
            <p style={{
              margin: 0,
              color: 'var(--text-secondary)',
              fontSize: '14px'
            }}>Please wait while AI creates your questions</p>
          </div>
        </div>
      )}

      {/* Text Question Approval Popup (for pasted text questions) */}
      {showTextQuestionPopup && pendingTextQuestions.length > 0 && (
        <TextQuestionApprovalPopup
          questions={pendingTextQuestions}
          onApprove={handleTextQuestionApprove}
          onReject={handleTextQuestionReject}
          onClose={handleTextQuestionClose}
          onNext={handleTextQuestionClose}
          isLast={true}
        />
      )}

      <style>{`
        @keyframes blink {
          0%, 100% { opacity: 1; }
          50% { opacity: 0.3; }
        }
        @keyframes spin {
          0% { transform: rotate(0deg); }
          100% { transform: rotate(360deg); }
        }
        @keyframes pulse {
          0%, 100% { transform: scale(1); }
          50% { transform: scale(1.1); }
        }
      `}</style>
    </div>
  )
}

export default RoomDetailPage
