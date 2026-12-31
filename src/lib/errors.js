// Errores de infraestructura o fallos inesperados: su mensaje puede revelar detalles internos.
function isInternalError(err) {
  if (!err) return false
  const name = String(err.name || '')
  return (
    /^Mongo/.test(name) ||
    ['CastError', 'ValidationError', 'StrictModeError', 'MongooseError', 'DocumentNotFoundError', 'VersionError',
     'TypeError', 'ReferenceError', 'SyntaxError', 'RangeError'].includes(name) ||
    err.$metadata !== undefined
  )
}

// Solo se envían el mensaje, la ubicación y el código. Apollo 3 copia en extensions.exception
// las propiedades del error original, incluso con debug desactivado.
// Apollo 3 llama a formatError con un solo argumento: el error.
export function formatGraphQLError(formatted) {
  const safe = {
    message: formatted.message,
    ...(formatted.locations && { locations: formatted.locations }),
    ...(formatted.path && { path: formatted.path }),
    extensions: { code: formatted.extensions?.code || 'INTERNAL_SERVER_ERROR' },
  }
  const original = formatted.originalError
  // Los errores de validación y sintaxis de GraphQL no tienen originalError de infraestructura.
  if (safe.extensions.code === 'INTERNAL_SERVER_ERROR' && original && isInternalError(original)) {
    console.error('Error interno en GraphQL:', original)
    safe.message = 'Error interno del servidor'
  }
  return safe
}

// Errores de Express (JSON mal formado, body demasiado grande, etc.) sin stacktrace.
export function httpErrorHandler(err, req, res, next) {
  if (res.headersSent) return next(err)
  const status = Number(err?.status || err?.statusCode || 500)
  const code = status >= 400 && status < 600 ? status : 500
  let message = 'Solicitud no válida'
  if (code === 413) message = 'La solicitud supera el tamaño máximo permitido'
  else if (code === 415) message = 'Tipo de contenido no soportado'
  else if (code >= 500) {
    message = 'Error interno del servidor'
    console.error('Error interno en Express:', err)
  }
  res.status(code).json({ error: message })
}
