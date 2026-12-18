// CONTRACT / SMOKE — with ONE_GO=off the new endpoints do not exist (404, same body as any unknown
// route). The legacy answer routes are not touched by the One Go routers.
import express from 'express'
import request from 'supertest'
import { loadFlags, setRedisProbe } from '../../config/featureFlags.js'
import oneGoRoutes, { batchRouter } from '../../routes/oneGo.js'

function app() {
  const a = express()
  a.use(express.json())
  a.use('/api/responses/batch', batchRouter)
  a.use('/api/one-go', oneGoRoutes)
  a.use((req, res) => res.status(404).json({ error: 'Endpoint not found' }))
  return a
}

describe('ONE_GO=off', () => {
  beforeEach(() => { loadFlags({ ONE_GO: 'off' }); setRedisProbe(() => true) })

  it('one-go endpoints answer 404 like any unknown route', async () => {
    for (const [method, path] of [['get', '/api/one-go/current?roomId=x'], ['post', '/api/one-go'], ['post', '/api/one-go/g_1/end'], ['post', '/api/responses/batch']]) {
      const res = await request(app())[method](path).send({})
      expect(res.status).toBe(404)
      expect(res.body).toEqual({ error: 'Endpoint not found' })
    }
  })

  it('with ONE_GO on the gate opens and normal auth applies (401 without a token)', async () => {
    loadFlags({ ONE_GO: 'on' })
    expect((await request(app()).get('/api/one-go/current?roomId=x')).status).toBe(401)
  })
})
