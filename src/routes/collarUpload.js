import express from 'express'
import { generateCollarDraftUploadUrl, COLLAR_DRAFT_PREFIX, COLLAR_DRAFT_MAX_BYTES, COLLAR_DRAFT_EXPIRES_IN } from '../lib/s3.js'
import { createRateLimiter, getClientIp } from '../lib/clientIp.js'

// Subida pública de la foto del borrador de /collar: sin sesión, pero limitada.
export const COLLAR_UPLOAD_LIMIT = 10
export const COLLAR_UPLOAD_WINDOW_MS = 60 * 60_000
const limiter = createRateLimiter({ limit: COLLAR_UPLOAD_LIMIT, windowMs: COLLAR_UPLOAD_WINDOW_MS })

const EXT_BY_TYPE = new Map([
  ['image/jpeg', 'jpg'],
  ['image/png', 'png'],
  ['image/webp', 'webp'],
])

export const collarUploadRouter = express.Router()

// POST /collar/upload-url  { "contentType": "image/png", "contentLength": 1234 }
// Devuelve una URL PUT prefirmada de S3 con Content-Type y Content-Length firmados.
// Se usa PUT porque el CORS del bucket permite GET, HEAD y PUT.
collarUploadRouter.post('/upload-url', async (req, res) => {
  const { allowed, retryAfterSec } = limiter.hit(getClientIp(req))
  if (!allowed) {
    res.set('Retry-After', String(retryAfterSec))
    return res.status(429).json({ error: 'Demasiadas subidas. Intenta más tarde.' })
  }

  const contentType = req.body?.contentType
  const ext = EXT_BY_TYPE.get(contentType)
  if (!ext) {
    return res.status(400).json({ error: 'Tipo de archivo no permitido. Usa image/jpeg, image/png o image/webp.' })
  }

  const contentLength = req.body?.contentLength
  if (!Number.isInteger(contentLength) || contentLength <= 0 || contentLength > COLLAR_DRAFT_MAX_BYTES) {
    return res.status(400).json({ error: 'Tamaño de archivo no válido. Debe ser mayor que 0 y como máximo 5 MB.' })
  }

  try {
    const key = `${COLLAR_DRAFT_PREFIX}${Date.now()}_${crypto.randomUUID()}.${ext}`
    const url = await generateCollarDraftUploadUrl(key, contentType, contentLength)
    return res.json({
      url,
      method: 'PUT',
      key,
      maxBytes: COLLAR_DRAFT_MAX_BYTES,
      expiresIn: COLLAR_DRAFT_EXPIRES_IN,
    })
  } catch (err) {
    console.error('Error firmando la subida de /collar:', err?.message)
    return res.status(500).json({ error: 'No se pudo preparar la subida.' })
  }
})
