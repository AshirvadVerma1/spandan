import { loadFlags, isEnabled, setRedisProbe, setSingleInstanceProbe, flagsForHealth } from '../config/featureFlags.js'

describe('feature flags', () => {
  afterEach(() => { setRedisProbe(() => false); setSingleInstanceProbe(() => false) })

  it('answerQueue is OFF by default, oneGo is ON by default', () => {
    loadFlags({})
    setRedisProbe(() => true)
    expect(isEnabled('answerQueue')).toBe(false)
    expect(isEnabled('oneGo')).toBe(true)
    expect(isEnabled('nope')).toBe(false)
  })

  it('ONE_GO=off removes the feature', () => {
    setRedisProbe(() => true)
    for (const v of ['off', '0', 'false']) { loadFlags({ ONE_GO: v }); expect(isEnabled('oneGo')).toBe(false) }
    for (const v of ['on', '1', 'TRUE', 'Yes']) { loadFlags({ ONE_GO: v }); expect(isEnabled('oneGo')).toBe(true) }
  })

  it('answerQueue needs the env var AND a ready Redis', () => {
    loadFlags({ ANSWER_QUEUE: 'on' })
    setRedisProbe(() => false)
    expect(isEnabled('answerQueue')).toBe(false)
    setRedisProbe(() => true)
    expect(isEnabled('answerQueue')).toBe(true)
    expect(isEnabled('ANSWER_QUEUE')).toBe(true)
  })

  it('One Go works in single-instance mode (no REDIS_URL); the queue still needs Redis', () => {
    setRedisProbe(() => false)
    setSingleInstanceProbe(() => true)
    loadFlags({ ANSWER_QUEUE: 'on' })
    expect(isEnabled('oneGo')).toBe(true)
    expect(isEnabled('answerQueue')).toBe(false)
    setSingleInstanceProbe(() => false) // Redis configured but down
    expect(isEnabled('oneGo')).toBe(false)
  })

  it('health view', () => {
    setRedisProbe(() => true)
    loadFlags({})
    expect(flagsForHealth()).toEqual({ answerQueue: false, oneGo: true })
  })
})
