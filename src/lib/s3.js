import { S3Client, PutObjectCommand, CopyObjectCommand, DeleteObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { createPresignedPost } from '@aws-sdk/s3-presigned-post'

const s3 = new S3Client({
  region: process.env.AWS_REGION || 'us-east-1',
  credentials: {
    accessKeyId:     process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
  },
})

const BUCKET = process.env.S3_BUCKET_NAME

// Límites de tamaño de las subidas de admin (ContentLength firmado en la URL).
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024 // 10 MB
export const MAX_MODEL_BYTES = 15 * 1024 * 1024 // 15 MB

/**
 * Valida el tamaño declarado por el cliente. Devuelve un entero o lanza error.
 */
export function checkContentLength(contentLength, maxBytes) {
  if (!Number.isInteger(contentLength) || contentLength <= 0) {
    throw new Error('Tamaño de archivo no válido')
  }
  if (contentLength > maxBytes) {
    throw new Error(`El archivo supera el máximo de ${Math.round(maxBytes / (1024 * 1024))} MB`)
  }
  return contentLength
}

// URL prefirmada PUT. Content-Type y, si se indica, Content-Length quedan firmados:
// S3 rechaza la subida si el tipo o el tamaño no coinciden con los firmados.
export async function generatePresignedUrl(key, contentType, expiresIn = 300, contentLength) {
  const command = new PutObjectCommand({
    Bucket:      BUCKET,
    Key:         key,
    ContentType: contentType,
    ...(contentLength ? { ContentLength: contentLength } : {}),
  })
  const signableHeaders = new Set(['content-type'])
  if (contentLength) signableHeaders.add('content-length')
  const url = await getSignedUrl(s3, command, {
    expiresIn,
    signableHeaders,
    unhoistableHeaders: new Set(['content-length']),
  })
  return url
}

// Subida pública del borrador de /collar: POST prefirmado con rango de tamaño.
export const COLLAR_DRAFT_PREFIX = 'drafts/collar/'
export const COLLAR_DRAFT_MAX_BYTES = 5 * 1024 * 1024 // 5 MB
export const COLLAR_DRAFT_EXPIRES_IN = 300            // 5 minutos

export async function generateCollarDraftUploadPost(key, contentType) {
  if (!key.startsWith(COLLAR_DRAFT_PREFIX)) throw new Error('Ruta de archivo no permitida')
  return createPresignedPost(s3, {
    Bucket: BUCKET,
    Key:    key,
    Expires: COLLAR_DRAFT_EXPIRES_IN,
    Fields: { 'Content-Type': contentType },
    Conditions: [
      ['content-length-range', 1, COLLAR_DRAFT_MAX_BYTES],
      ['eq', '$Content-Type', contentType],
      ['eq', '$key', key],
    ],
  })
}

export async function moveObject(sourceKey, destKey) {
  await s3.send(new CopyObjectCommand({
    Bucket:     BUCKET,
    CopySource: `${BUCKET}/${sourceKey}`,
    Key:        destKey,
  }))
  await s3.send(new DeleteObjectCommand({
    Bucket: BUCKET,
    Key:    sourceKey,
  }))
}

/** Copia un objeto (el original queda intacto). */
export async function copyObject(sourceKey, destKey) {
  await s3.send(new CopyObjectCommand({
    Bucket:     BUCKET,
    CopySource: `${BUCKET}/${sourceKey}`,
    Key:        destKey,
  }))
}

export async function deleteObject(key) {
  await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: key }))
}

export async function generatePresignedGetUrl(key, expiresIn = 3600) {
  const command = new GetObjectCommand({ Bucket: BUCKET, Key: key })
  return getSignedUrl(s3, command, { expiresIn })
}

/** Returns true if the string looks like an S3 key (not a full URL) */
export function isS3Key(value) {
  return value && !value.startsWith('http')
}
