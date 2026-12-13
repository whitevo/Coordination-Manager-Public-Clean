import { describe, expect, it } from 'vitest'
import express from 'express'
import cors from 'cors'
import request from 'supertest'
import { createCorsOptionsDelegate, parseOriginList } from '../submission-cors.js'

const APP_ORIGIN = 'http://localhost:5173'
const SITE_ORIGIN = 'http://localhost:4321'
const OTHER_ORIGIN = 'https://evil.example'

function createApp() {
  const app = express()
  app.use(cors(createCorsOptionsDelegate({
    allowedOrigins: [APP_ORIGIN],
    submissionAllowedOrigins: [SITE_ORIGIN],
  })))
  app.post('/api/submissions', (_req, res) => { res.status(201).json({ ok: true }) })
  app.get('/api/submissions', (_req, res) => { res.json({ ok: true }) })
  app.get('/api/calendars', (_req, res) => { res.json({ ok: true }) })
  return app
}

describe('parseOriginList', () => {
  it('keeps bare http(s) origins and drops wildcards, paths, and junk', () => {
    expect(parseOriginList(' http://localhost:4321 , https://voltaireswarm.com/, *, https://a.example/path, ftp://x.example, nope ,https://voltaireswarm.com'))
      .toEqual(['http://localhost:4321', 'https://voltaireswarm.com'])
  })

  it('returns an empty list when unset', () => {
    expect(parseOriginList(undefined)).toEqual([])
    expect(parseOriginList('')).toEqual([])
  })
})

describe('submission CORS delegate', () => {
  it('answers the preflight for POST /api/submissions from a submission origin', async () => {
    const res = await request(createApp())
      .options('/api/submissions')
      .set('Origin', SITE_ORIGIN)
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'content-type')

    expect(res.status).toBe(204)
    expect(res.headers['access-control-allow-origin']).toBe(SITE_ORIGIN)
    expect(res.headers['access-control-allow-methods']).toBe('POST')
    expect(res.headers['access-control-allow-credentials']).toBeUndefined()
  })

  it('allows the POST itself from a submission origin without credentials', async () => {
    const res = await request(createApp()).post('/api/submissions').set('Origin', SITE_ORIGIN).send({})
    expect(res.status).toBe(201)
    expect(res.headers['access-control-allow-origin']).toBe(SITE_ORIGIN)
    expect(res.headers['access-control-allow-credentials']).toBeUndefined()
  })

  it('does not grant submission origins on GET /api/submissions or other routes', async () => {
    const app = createApp()
    const list = await request(app).get('/api/submissions').set('Origin', SITE_ORIGIN)
    expect(list.headers['access-control-allow-origin']).toBeUndefined()

    const other = await request(app).get('/api/calendars').set('Origin', SITE_ORIGIN)
    expect(other.headers['access-control-allow-origin']).toBeUndefined()

    const otherPreflight = await request(app)
      .options('/api/calendars')
      .set('Origin', SITE_ORIGIN)
      .set('Access-Control-Request-Method', 'POST')
    expect(otherPreflight.headers['access-control-allow-origin']).toBeUndefined()
  })

  it('does not grant unknown origins on the submissions route', async () => {
    const res = await request(createApp()).post('/api/submissions').set('Origin', OTHER_ORIGIN).send({})
    expect(res.headers['access-control-allow-origin']).toBeUndefined()
  })

  it('keeps the credentialed policy for the main app origin', async () => {
    const res = await request(createApp()).post('/api/submissions').set('Origin', APP_ORIGIN).send({})
    expect(res.headers['access-control-allow-origin']).toBe(APP_ORIGIN)
    expect(res.headers['access-control-allow-credentials']).toBe('true')
  })
})
