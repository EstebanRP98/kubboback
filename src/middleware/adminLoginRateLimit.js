import { parse, visit } from 'graphql'
import { createRateLimiter, getClientIp } from '../lib/clientIp.js'

// 5 intentos de adminLogin por minuto por IP
export const LOGIN_LIMIT = 5
export const LOGIN_WINDOW_MS = 60_000
const limiter = createRateLimiter({ limit: LOGIN_LIMIT, windowMs: LOGIN_WINDOW_MS })

function queryHasAdminLogin(query) {
  if (typeof query !== 'string') return false
  try {
    let found = false
    visit(parse(query), {
      Field(node) {
        if (node.name.value === 'adminLogin') found = true
      },
    })
    return found
  } catch {
    return /\badminLogin\b/.test(query)
  }
}

export function requestHasAdminLogin(body) {
  const ops = Array.isArray(body) ? body : [body]
  return ops.some(op => op && queryHasAdminLogin(op.query))
}

// Solo limita la operación adminLogin; el resto de /graphql pasa sin cambios.
export function adminLoginRateLimit(req, res, next) {
  if (req.method !== 'POST' || !requestHasAdminLogin(req.body)) return next()
  // Solo la cantidad de valores, para diagnosticar la cadena de proxies. No se registran IPs ni usuarios.
  const xff = req.headers['x-forwarded-for']
  const xffCount = typeof xff === 'string' ? xff.split(',').filter(v => v.trim()).length : 0
  console.log(`[adminLogin] xff_count=${xffCount}`)
  // Límite por IP como respaldo; el límite principal por usuario está en adminLoginUserLimit.js.
  const { allowed, retryAfterSec } = limiter.hit(getClientIp(req))
  if (allowed) return next()
  res.set('Retry-After', String(retryAfterSec))
  return res.status(429).json({
    errors: [{ message: 'Demasiados intentos de inicio de sesión. Intenta de nuevo en un minuto.', extensions: { code: 'TOO_MANY_REQUESTS' } }],
  })
}
