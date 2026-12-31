// IP del cliente para los límites por IP.
// Detrás de un proxy (p. ej. App Runner) la conexión llega desde el proxy y este agrega
// la IP real al FINAL de X-Forwarded-For. El primer valor lo puede escribir el cliente,
// así que no se usa. Sin cabecera, se usa la IP de la conexión.
export function getClientIp(req) {
  const xff = req?.headers?.['x-forwarded-for']
  if (typeof xff === 'string' && xff.trim()) {
    const parts = xff.split(',').map(s => s.trim()).filter(Boolean)
    if (parts.length) return parts[parts.length - 1]
  }
  return req?.socket?.remoteAddress || req?.ip || 'unknown'
}

// Limitador en memoria de ventana fija: { clave -> { count, resetAt } }
export function createRateLimiter({ limit, windowMs }) {
  const hits = new Map()

  function sweep(now) {
    if (hits.size < 10000) return
    for (const [k, v] of hits) if (now > v.resetAt) hits.delete(k)
  }

  return {
    // Devuelve { allowed, retryAfterSec }
    hit(key) {
      const now = Date.now()
      sweep(now)
      const entry = hits.get(key)
      if (!entry || now > entry.resetAt) {
        hits.set(key, { count: 1, resetAt: now + windowMs })
        return { allowed: true, retryAfterSec: 0 }
      }
      if (entry.count >= limit) {
        return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)) }
      }
      entry.count++
      return { allowed: true, retryAfterSec: 0 }
    },
  }
}
