import { createHash } from 'crypto'
import { ApolloError } from 'apollo-server-express'

// 5 intentos fallidos por usuario (email) normalizado en 15 minutos, aunque cambie la IP.
// La ventana empieza con el primer intento y dura 15 minutos; los intentos bloqueados no la extienden.
// Un login exitoso antes de llegar al bloqueo reinicia el contador.
export const LOGIN_USER_LIMIT = 5
export const LOGIN_USER_WINDOW_MS = 15 * 60_000
const entries = new Map()

export const LOGIN_BLOCKED_MESSAGE = 'Demasiados intentos de inicio de sesión. Intenta de nuevo más tarde.'

export function normalizeLoginUser(username) {
  return String(username ?? '').trim().toLowerCase()
}

function keyFor(username) {
  return createHash('sha256').update(normalizeLoginUser(username)).digest('hex')
}

function current(key, now) {
  const entry = entries.get(key)
  if (entry && now >= entry.resetAt) {
    entries.delete(key)
    return null
  }
  return entry || null
}

function sweep(now) {
  if (entries.size < 10000) return
  for (const [k, v] of entries) if (now >= v.resetAt) entries.delete(k)
}

// Reserva el intento antes de cualquier await para que peticiones simultáneas no superen el límite.
export function beginLoginAttempt(username) {
  const now = Date.now()
  sweep(now)
  const key = keyFor(username)
  let entry = current(key, now)
  if (!entry) {
    entry = { failures: 0, pending: 0, resetAt: now + LOGIN_USER_WINDOW_MS }
    entries.set(key, entry)
  }
  if (entry.failures + entry.pending >= LOGIN_USER_LIMIT) {
    const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000))
    const err = new ApolloError(LOGIN_BLOCKED_MESSAGE, 'TOO_MANY_REQUESTS', { retryAfterSec })
    throw err
  }
  entry.pending++
  let done = false
  const finish = (result) => {
    if (done) return
    done = true
    entry.pending--
    if (entries.get(key) !== entry) return
    if (result === 'success') {
      entries.delete(key) // un login exitoso reinicia el contador
    } else if (result === 'failure') {
      entry.failures++
    } else if (entry.failures === 0 && entry.pending === 0) {
      entries.delete(key) // error interno, no cuenta como intento fallido
    }
  }
  return finish
}

export function blockLogin(req, err) {
  if (req) req.adminLoginBlocked = err.extensions?.retryAfterSec || 1
  throw err
}

// El resolver de Apollo responde 200 por defecto; aquí se cambia la respuesta a HTTP 429.
export const adminLoginStatusPlugin = {
  async requestDidStart() {
    return {
      async willSendResponse(requestContext) {
        const retry = requestContext.context?.req?.adminLoginBlocked
        if (retry) {
          requestContext.response.http.status = 429
          requestContext.response.http.headers.set('Retry-After', String(retry))
        }
      },
    }
  },
}
