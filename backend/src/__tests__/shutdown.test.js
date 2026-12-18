import { createShutdown } from '../services/shutdown.js'

describe('graceful shutdown', () => {
  it('lets the in-flight request finish, runs steps in order, then exits 0', async () => {
    const order = []
    let finishRequest
    const server = { close: (cb) => { order.push('close'); finishRequest = () => { order.push('request-done'); cb() } } }
    const exit = (c) => order.push('exit:' + c)
    const sd = createShutdown({
      server, timeoutMs: 5000, exit, log: () => {},
      onClosing: () => order.push('disconnect-sockets'),
      steps: [['a', async () => order.push('step-a')], ['b', async () => order.push('step-b')]]
    })
    const p = sd('SIGTERM')
    await new Promise(r => setTimeout(r, 10))
    expect(order).toEqual(['close', 'disconnect-sockets'])
    finishRequest()
    await p
    expect(order).toEqual(['close', 'disconnect-sockets', 'request-done', 'step-a', 'step-b', 'exit:0'])
  })

  it('a failing step does not block the next one', async () => {
    const order = []
    const sd = createShutdown({
      server: { close: (cb) => cb() }, exit: (c) => order.push('exit:' + c), log: () => {},
      steps: [['bad', async () => { throw new Error('x') }], ['ok', async () => order.push('ok')]]
    })
    await sd()
    expect(order).toEqual(['ok', 'exit:0'])
  })

  it('exits anyway when draining never finishes (hard timer)', async () => {
    const exits = []
    const sd = createShutdown({ server: { close: () => {} }, timeoutMs: 30, exit: (c) => exits.push(c), log: () => {} })
    sd()
    await new Promise(r => setTimeout(r, 80))
    expect(exits[0]).toBe(0)
  })

  it('runs only once', async () => {
    let n = 0
    const sd = createShutdown({ server: { close: (cb) => cb() }, exit: () => {}, log: () => {}, steps: [['c', async () => { n++ }]] })
    await Promise.all([sd(), sd()])
    expect(n).toBe(1)
  })
})
