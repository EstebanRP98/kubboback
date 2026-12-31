// Orígenes permitidos por CORS. Los extra se agregan con CORS_EXTRA_ORIGINS,
// separados por comas. No se admiten comodines.
export const DEFAULT_CORS_ORIGINS = [
  'https://www.mykubbo.com',
  'https://mykubbo.com',
  'https://main.d204rsd67wiswi.amplifyapp.com',
  'https://d204rsd67wiswi.amplifyapp.com',
  'http://localhost:3000',
]

export function getAllowedOrigins(env = process.env) {
  const extra = String(env.CORS_EXTRA_ORIGINS || '')
    .split(',')
    .map(s => s.trim().replace(/\/$/, ''))
    .filter(s => s && s !== '*')
  return new Set([...DEFAULT_CORS_ORIGINS, ...extra])
}

export function corsOptions(env = process.env) {
  const allowed = getAllowedOrigins(env)
  return {
    origin(origin, callback) {
      // Sin cabecera Origin (curl, servidor a servidor): se permite, CORS solo aplica al navegador.
      if (!origin) return callback(null, true)
      return callback(null, allowed.has(origin))
    },
  }
}
