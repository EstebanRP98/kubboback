// Biblioteca «Inspírate con MyKubbo» (VISION.md Parte 4, §39–§42).
// Público: galería, página del diseño y contadores. Admin: guardar, editar, ocultar y eliminar.
// Nunca se devuelve precio: el configurador lo toma del catálogo vigente al usar el diseño.

import { customAlphabet } from 'nanoid'
import Ambient from '../models/Ambient.js'
import WallType from '../models/WallType.js'
import FurnitureDesign from '../models/FurnitureDesign.js'
import LibraryDesign from '../models/LibraryDesign.js'
import { LibraryStatDay, LibraryHit } from '../models/LibraryStats.js'
import { requireAdmin } from '../middleware/auth.js'
import { copyObject, deleteObject } from '../lib/s3.js'
import { signS3Value as sign } from '../lib/muebleSerialize.js'
import { isItemInside } from '../lib/muebleGeometry.js'
import {
  resolveSpace, resolveItemColors, scopeFits, snapshotKeyOrEmpty, NOT_AVAILABLE,
} from './muebleResolvers.js'

const LIBRARY_PREFIX = 'library/'
const MAX_ITEMS = 60
const suffix = customAlphabet('abcdefghjkmnpqrstuvwxyz23456789', 4)

// ── Utilidades ───────────────────────────────────────────────────
function slugify(text) {
  return String(text || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'diseno'
}

const cleanText = (value, max) => String(value || '')
  .replace(/[\u0000-\u001f<>]/g, '')
  .replace(/\s+/g, ' ')
  .trim()
  .slice(0, max)

/** Acepta "@usuario", "usuario" o el enlace de su perfil; guarda solo el usuario. */
function cleanInstagram(value) {
  const raw = String(value || '').trim()
    .replace(/^https?:\/\/(www\.)?instagram\.com\//i, '')
    .replace(/^@/, '')
    .split(/[/?#]/)[0]
  if (!raw) return ''
  if (!/^[A-Za-z0-9._]{1,30}$/.test(raw)) throw new Error('El usuario de Instagram no es válido.')
  return raw
}

const today = () => new Date().toISOString().slice(0, 10)
const iso = (d) => (d ? new Date(d).toISOString() : null)

// Límite por IP solo para frenar inundaciones (la IP no se usa para deduplicar ni se guarda)
const hitLimit = new Map()
function checkHitLimit(ip) {
  const now = Date.now()
  const entry = hitLimit.get(ip)
  if (!entry || now > entry.resetAt) { hitLimit.set(ip, { count: 1, resetAt: now + 3_600_000 }); return true }
  if (entry.count >= 60) return false
  entry.count++
  return true
}

/** Ambientes, modelos de espacio y muebles disponibles hoy. */
async function availableCatalog() {
  const [ambients, layouts, designs] = await Promise.all([
    Ambient.find({ available: true }),
    WallType.find({ available: true }),
    FurnitureDesign.find({ available: true }),
  ])
  return {
    ambientKeys: ambients.map(a => a.key),
    layoutKeys: layouts.map(l => l.key),
    designByKey: new Map(designs.map(d => [d.key, d])),
  }
}

function piecesOf(items, designByKey) {
  const counts = new Map()
  for (const it of items || []) {
    const d = designByKey.get(it.designKey)
    if (!d) continue
    counts.set(d.name, (counts.get(d.name) || 0) + 1)
  }
  return [...counts].map(([name, count]) => ({ name, count }))
}

async function signPhotos(photos) {
  return Promise.all((photos || []).map(async p => ({
    kind: p.kind, wallIndex: p.wallIndex ?? null, key: p.key, url: await sign(p.key),
  })))
}

async function serializePublic(doc, designByKey) {
  const o = doc.toObject()
  return {
    id: o._id.toString(),
    slug: o.slug,
    title: o.title,
    creatorName: o.creatorName,
    creatorInstagram: o.creatorInstagram || '',
    ambientKey: o.ambientKey || '',
    ambientName: o.ambientName || '',
    coverUrl: await sign(o.coverKey),
    photos: await signPhotos(o.photos),
    space: {
      layoutKey: o.space?.layoutKey || '',
      lengthsCm: o.space?.lengthsCm || [],
      heightCm: o.space?.heightCm || 0,
      wallFinishKeys: o.space?.wallFinishKeys || [],
      floorFinishKey: o.space?.floorFinishKey || '',
    },
    items: (o.items || []).map(it => ({
      designKey: it.designKey,
      mount: it.mount || 'wall',
      wallIndex: it.wallIndex ?? 0,
      xCm: it.xCm ?? 0,
      yCm: it.yCm ?? 0,
      floorXCm: it.floorXCm ?? null,
      floorZCm: it.floorZCm ?? null,
      rotationDeg: it.rotationDeg ?? 0,
      colors: (it.colors || []).map(c => ({ part: c.part, name: c.name })),
    })),
    pieces: piecesOf(o.items, designByKey),
    publishedAt: iso(o.publishedAt),
  }
}

async function serializeAdmin(doc, designByKey) {
  const o = doc.toObject()
  return {
    id: o._id.toString(),
    slug: o.slug,
    title: o.title,
    creatorName: o.creatorName,
    creatorInstagram: o.creatorInstagram || '',
    source: o.source || 'admin',
    status: o.status,
    ambientKey: o.ambientKey || '',
    ambientName: o.ambientName || '',
    coverKey: o.coverKey || '',
    coverUrl: await sign(o.coverKey),
    photos: await signPhotos(o.photos),
    pieces: piecesOf(o.items, designByKey),
    views: o.views || 0,
    uses: o.uses || 0,
    createdAt: iso(o.createdAt),
    publishedAt: iso(o.publishedAt),
  }
}

async function allDesignsByKey() {
  const designs = await FurnitureDesign.find()
  return new Map(designs.map(d => [d.key, d]))
}

/** Filtro de lo que se ve en el sitio: publicado y con ambiente y modelo de espacio disponibles. */
function publicFilter(catalog) {
  return {
    status: 'published',
    ambientKey: { $in: catalog.ambientKeys },
    'space.layoutKey': { $in: catalog.layoutKeys },
  }
}

/** Valida el diseño contra el catálogo (igual que un pedido) y devuelve la copia mínima a guardar. */
async function buildLibraryContent(input) {
  const space = await resolveSpace(input.space)
  if (!input.items?.length) throw new Error('Coloca al menos un mueble antes de guardar.')
  if (input.items.length > MAX_ITEMS) throw new Error(`Máximo ${MAX_ITEMS} muebles por diseño.`)

  const designs = await FurnitureDesign.find({ key: { $in: input.items.map(i => i.designKey) }, available: true })
  const designByKey = new Map(designs.map(d => [d.key, d]))

  const items = input.items.map(item => {
    const design = designByKey.get(item.designKey)
    if (!design || !scopeFits(design.scope, space.ambient.outdoor)) throw new Error(NOT_AVAILABLE)
    const rot = Number(item.rotationDeg) || 0
    if (![0, 90, 180, 270].includes(rot)) throw new Error('Giro de mueble no válido.')
    if (!isItemInside({ ...item, rotationDeg: rot }, design, space.geo, space.heightCm, 1)) {
      throw new Error('Un mueble quedó fuera del espacio. Revisa el diseño e intenta de nuevo.')
    }
    const mount = design.mount || 'wall'
    const colors = resolveItemColors(design, item.colors).map(c => ({ part: c.part, name: c.name }))
    return mount === 'floor'
      ? { designKey: design.key, mount, wallIndex: 0, xCm: 0, yCm: 0, floorXCm: item.floorXCm, floorZCm: item.floorZCm, rotationDeg: rot, colors }
      : { designKey: design.key, mount, wallIndex: item.wallIndex ?? 0, xCm: item.xCm ?? 0, yCm: item.yCm ?? 0, rotationDeg: 0, colors }
  })

  return {
    space,
    doc: {
      ambientKey: space.ambient.key,
      ambientName: space.ambient.name,
      space: {
        layoutKey: space.layout.key,
        lengthsCm: space.snapshot.lengthsCm,
        heightCm: space.heightCm,
        wallFinishKeys: input.space.wallFinishKeys,
        floorFinishKey: input.space.floorFinishKey,
      },
      items,
    },
  }
}

/** Copia (no mueve) las fotos del borrador a library/{slug}/, que no caduca. */
async function copyPhotos(slug, photos, geo) {
  const out = []
  const seen = new Set()
  for (const p of photos || []) {
    const src = snapshotKeyOrEmpty(p.key)
    if (!src) continue
    const isWall = p.kind === 'wall'
    if (isWall && !geo.walls[p.wallIndex]) continue
    const name = isWall ? `pared-${p.wallIndex + 1}` : 'general'
    if (seen.has(name)) continue
    seen.add(name)
    const ext = (src.match(/\.(jpe?g|png|webp)$/i)?.[1] || 'jpg').toLowerCase()
    const key = `${LIBRARY_PREFIX}${slug}/${name}.${ext}`
    await copyObject(src, key)
    out.push({ kind: isWall ? 'wall' : 'general', wallIndex: isWall ? p.wallIndex : null, key })
  }
  // la foto general va primero (es la portada por defecto)
  const order = p => (p.kind === 'general' ? -1 : p.wallIndex)
  return out.sort((a, b) => order(a) - order(b))
}

async function uniqueSlug(title) {
  const base = slugify(title)
  for (let i = 0; i < 5; i++) {
    const slug = `${base}-${suffix()}`
    if (!(await LibraryDesign.exists({ slug }))) return slug
  }
  throw new Error('No se pudo generar el enlace del diseño. Intenta de nuevo.')
}

async function findOr404(slug) {
  const doc = await LibraryDesign.findOne({ slug })
  if (!doc) throw new Error('Diseño no encontrado')
  return doc
}

// ── Resolvers ────────────────────────────────────────────────────
const libraryResolvers = {
  Query: {
    libraryDesigns: async (_, { ambientKey, creator, limit, offset }) => {
      const catalog = await availableCatalog()
      const filter = publicFilter(catalog)
      if (ambientKey) {
        if (!catalog.ambientKeys.includes(ambientKey)) return { items: [], total: 0 }
        filter.ambientKey = ambientKey
      }
      if (creator) filter.creatorName = creator
      const lim = Math.min(Math.max(Number(limit) || 12, 1), 120)
      const off = Math.max(Number(offset) || 0, 0)
      const [docs, total] = await Promise.all([
        LibraryDesign.find(filter).sort({ publishedAt: -1, createdAt: -1 }).skip(off).limit(lim),
        LibraryDesign.countDocuments(filter),
      ])
      return { items: await Promise.all(docs.map(d => serializePublic(d, catalog.designByKey))), total }
    },

    libraryDesign: async (_, { slug }) => {
      const catalog = await availableCatalog()
      const doc = await LibraryDesign.findOne({ ...publicFilter(catalog), slug })
      return doc ? serializePublic(doc, catalog.designByKey) : null
    },

    libraryCreators: async () => {
      const catalog = await availableCatalog()
      const names = await LibraryDesign.distinct('creatorName', publicFilter(catalog))
      return names.filter(Boolean).sort((a, b) => a.localeCompare(b, 'es'))
    },

    adminLibraryDesigns: async (_, __, context) => {
      requireAdmin(context)
      const [docs, designByKey] = await Promise.all([
        LibraryDesign.find().sort({ createdAt: -1 }),
        allDesignsByKey(),
      ])
      return Promise.all(docs.map(d => serializeAdmin(d, designByKey)))
    },
  },

  Mutation: {
    // Visita o uso, contado una vez por diseño, tipo, navegador y día (VISION.md §40)
    trackLibraryEvent: async (_, { slug, type, deviceId }, { req }) => {
      if (!['view', 'use'].includes(type)) return false
      if (!/^[A-Za-z0-9_-]{8,64}$/.test(deviceId)) return false
      const ip = req?.headers?.['x-forwarded-for']?.split(',')[0]?.trim() || req?.socket?.remoteAddress || 'unknown'
      if (!checkHitLimit(ip)) return false
      if (!(await LibraryDesign.exists({ slug, status: 'published' }))) return false

      const day = today()
      try {
        await LibraryHit.create({ slug, type, deviceId, day })
      } catch (err) {
        if (err?.code === 11000) return false // ya contado hoy
        throw err
      }
      const field = type === 'view' ? 'views' : 'uses'
      await Promise.all([
        LibraryDesign.updateOne({ slug }, { $inc: { [field]: 1 } }),
        LibraryStatDay.updateOne({ slug, day }, { $inc: { [field]: 1 } }, { upsert: true }),
      ])
      return true
    },

    // Diseño propio de Esteban, guardado desde el configurador con la sesión de admin
    adminSaveLibraryDesign: async (_, { input }, context) => {
      requireAdmin(context)
      const title = cleanText(input.title, 60)
      const creatorName = cleanText(input.creatorName, 40)
      if (!title) throw new Error('Escribe un título para el diseño.')
      if (!creatorName) throw new Error('Escribe el nombre del creador.')
      const creatorInstagram = cleanInstagram(input.creatorInstagram)

      const { space, doc } = await buildLibraryContent(input)
      const slug = await uniqueSlug(title)
      const photos = await copyPhotos(slug, input.photos, space.geo)

      const saved = await LibraryDesign.create({
        ...doc,
        slug, title, creatorName, creatorInstagram,
        source: 'admin',
        status: 'published',
        coverKey: photos[0]?.key || '',
        photos,
        publishedAt: new Date(),
      })
      return serializeAdmin(saved, await allDesignsByKey())
    },

    adminUpdateLibraryDesign: async (_, { slug, input }, context) => {
      requireAdmin(context)
      const doc = await findOr404(slug)
      if (input.title != null) {
        const title = cleanText(input.title, 60)
        if (!title) throw new Error('Escribe un título para el diseño.')
        doc.title = title
      }
      if (input.creatorName != null) {
        const name = cleanText(input.creatorName, 40)
        if (!name) throw new Error('Escribe el nombre del creador.')
        doc.creatorName = name
      }
      if (input.creatorInstagram != null) doc.creatorInstagram = cleanInstagram(input.creatorInstagram)
      if (input.coverKey != null) {
        if (!doc.photos.some(p => p.key === input.coverKey)) throw new Error('Esa foto no es de este diseño.')
        doc.coverKey = input.coverKey
      }
      await doc.save()
      return serializeAdmin(doc, await allDesignsByKey())
    },

    adminSetLibraryStatus: async (_, { slug, status }, context) => {
      requireAdmin(context)
      if (!['pending', 'published'].includes(status)) throw new Error('Estado no válido')
      const doc = await findOr404(slug)
      doc.status = status
      if (status === 'published' && !doc.publishedAt) doc.publishedAt = new Date()
      await doc.save()
      return serializeAdmin(doc, await allDesignsByKey())
    },

    // Borra el diseño, sus fotos y sus estadísticas (para conservarlas, ocultarlo)
    adminDeleteLibraryDesign: async (_, { slug }, context) => {
      requireAdmin(context)
      const doc = await findOr404(slug)
      const keys = [...(doc.photos || []).map(p => p.key), ...(doc.realPhotoKeys || [])]
        .filter(k => k && k.startsWith(`${LIBRARY_PREFIX}${slug}/`))
      await Promise.all(keys.map(k => deleteObject(k).catch(() => {})))
      await Promise.all([
        LibraryDesign.deleteOne({ slug }),
        LibraryStatDay.deleteMany({ slug }),
        LibraryHit.deleteMany({ slug }),
      ])
      return true
    },
  },
}

export default libraryResolvers
