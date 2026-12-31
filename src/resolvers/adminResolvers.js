import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import CollarColor from '../models/CollarColor.js'
import CollarDesign from '../models/CollarDesign.js'
import CollarCharm from '../models/CollarCharm.js'
import CollarCategory from '../models/CollarCategory.js'
import CollarPricing from '../models/CollarPricing.js'
import DraftOrder from '../models/DraftOrder.js'
import Order from '../models/Order.js'
import AdminUser from '../models/AdminUser.js'
import WallType from '../models/WallType.js'
import WallFinish from '../models/WallFinish.js'
import FurnitureDesign from '../models/FurnitureDesign.js'
import DraftMuebleOrder from '../models/DraftMuebleOrder.js'
import MuebleOrder from '../models/MuebleOrder.js'
import Ambient from '../models/Ambient.js'
import FloorFinish from '../models/FloorFinish.js'
import {
  serializeAmbient, serializeWallType, serializeFinish, serializeDesign, serializeDraft, signS3Value,
} from '../lib/muebleSerialize.js'
import { SHAPES } from '../lib/muebleGeometry.js'
import { generatePresignedUrl, generatePresignedGetUrl, isS3Key, moveObject, checkContentLength, MAX_IMAGE_BYTES, MAX_MODEL_BYTES } from '../lib/s3.js'
import { requireAdmin } from '../middleware/auth.js'
import { beginLoginAttempt, blockLogin } from '../lib/adminLoginUserLimit.js'

// Helper: resolve the categories array for a charm (multi-cat or legacy single-cat)
function getCharmCategories(charm) {
  if (charm.categories?.length) return charm.categories
  if (charm.category) return [charm.category]
  return []
}

// Extracts the S3 key from a presigned URL (or returns the value if it's already a key)
const SCOPES = ['interior', 'exterior', 'both']
function checkScope(scope) {
  if (scope != null && !SCOPES.includes(scope)) throw new Error('Alcance no válido (interior, exterior o ambos)')
}

// Modelo de espacio: valida la forma y que haya una medida por defecto por cada campo de esa forma
function cleanWallTypeInput(input) {
  const out = { ...input }
  if (out.shape != null) {
    if (!SHAPES.includes(out.shape)) throw new Error('Forma no válida')
    const expected = { flat: 1, corner: 2, u: 3, room: 2, l: 4 }[out.shape]
    if (out.defaultLengthsCm && out.defaultLengthsCm.length !== expected) {
      throw new Error(`La forma elegida necesita ${expected} medida(s) por defecto`)
    }
    if (out.defaultLengthsCm?.some(v => !(v > 0))) throw new Error('Las medidas por defecto deben ser mayores a 0')
  }
  if (out.ambients) out.ambients = out.ambients.filter(Boolean)
  return out
}

function extractS3Key(value) {
  if (!value) return ''
  if (isS3Key(value)) return value
  try {
    const url = new URL(value)
    // Presigned URL path starts with /<key>, strip leading slash
    return url.pathname.slice(1)
  } catch {
    return value
  }
}

// Partes pintables de un mueble (VISION.md Parte 4): key = nombre del material del .glb.
const HEX_RE = /^#[0-9a-f]{6}$/i
function cleanColorParts(parts) {
  const seen = new Set()
  return parts.map(p => {
    const key = String(p.key || '').trim()
    const label = String(p.label || '').trim()
    const options = (p.options || [])
      .map(o => ({ name: String(o.name || '').trim(), hex: String(o.hex || '').trim().toLowerCase() }))
      .filter(o => o.name && HEX_RE.test(o.hex))
    if (!key || !label) throw new Error('Cada parte de color necesita su nombre')
    if (seen.has(key)) throw new Error(`La parte "${key}" está repetida`)
    seen.add(key)
    if (!options.length) throw new Error(`La parte "${label}" necesita al menos un color`)
    if (new Set(options.map(o => o.name)).size !== options.length) throw new Error(`Hay colores repetidos en "${label}"`)
    return { key, label, options }
  })
}

const adminResolvers = {
  Query: {
    adminPendingOrders: async (_, __, context) => {
      requireAdmin(context)
      const drafts = await DraftOrder.find({ status: 'pending' }).sort({ createdAt: -1 })
      return Promise.all(drafts.map(async draft => {
        const obj = draft.toObject({ virtuals: true })
        if (obj.snapshotImageUrl && isS3Key(obj.snapshotImageUrl)) {
          obj.snapshotImageUrl = await generatePresignedGetUrl(obj.snapshotImageUrl)
        }
        if (obj.items?.length) {
          obj.items = await Promise.all(obj.items.map(async item => {
            if (item.type === 'charm' && item.imageUrl && isS3Key(item.imageUrl)) {
              return { ...item, imageUrl: await generatePresignedGetUrl(item.imageUrl) }
            }
            return item
          }))
        }
        obj.expiresAt = obj.expiresAt?.toISOString?.() ?? String(obj.expiresAt)
        obj.createdAt = obj.createdAt?.toISOString?.() ?? String(obj.createdAt)
        return obj
      }))
    },

    adminCharmCategories: async (_, __, context) => {
      requireAdmin(context)
      return CollarCategory.find().sort({ order: 1, name: 1 })
    },

    adminCollarCharms: async (_, __, context) => {
      requireAdmin(context)
      const charms = await CollarCharm.find().sort({ order: 1 })
      return Promise.all(charms.map(async charm => {
        const obj = charm.toObject({ virtuals: true })
        obj.categories = getCharmCategories(charm)
        if (obj.imageUrl && isS3Key(obj.imageUrl)) {
          obj.imageUrl = await generatePresignedGetUrl(obj.imageUrl)
        }
        return obj
      }))
    },

    adminCollarColors: async (_, __, context) => {
      requireAdmin(context)
      return CollarColor.find().sort({ order: 1 })
    },

    adminConfirmedOrders: async (_, __, context) => {
      requireAdmin(context)
      const orders = await Order.find().sort({ confirmedAt: -1 })
      return Promise.all(orders.map(async o => {
        const obj = o.toObject({ virtuals: true })
        let snapshotImageUrl = obj.snapshotImageUrl || ''
        if (snapshotImageUrl && isS3Key(snapshotImageUrl)) {
          snapshotImageUrl = await generatePresignedGetUrl(snapshotImageUrl)
        }
        return {
          ...obj,
          id: o._id.toString(),
          snapshotImageUrl,
          itemsDescription: obj.itemsDescription || '',
          collarSnapshot: obj.collarSnapshot ? JSON.stringify(obj.collarSnapshot) : null,
          confirmedAt: o.confirmedAt?.toISOString(),
        }
      }))
    },

    adminPendingMuebleOrders: async (_, __, context) => {
      requireAdmin(context)
      const drafts = await DraftMuebleOrder.find({ status: 'pending' }).sort({ createdAt: -1 })
      return Promise.all(drafts.map(serializeDraft))
    },

    adminConfirmedMuebleOrders: async (_, __, context) => {
      requireAdmin(context)
      const orders = await MuebleOrder.find().sort({ confirmedAt: -1 })
      return Promise.all(orders.map(async o => {
        const obj = o.toObject({ virtuals: true })
        let snapshotImageUrl = obj.snapshotImageUrl || ''
        if (snapshotImageUrl && isS3Key(snapshotImageUrl)) {
          snapshotImageUrl = await generatePresignedGetUrl(snapshotImageUrl)
        }
        return {
          ...obj,
          id: o._id.toString(),
          snapshotImageUrl,
          wallSnapshots: await Promise.all((obj.wallSnapshots || []).map(async w => ({ wallIndex: w.wallIndex, url: await signS3Value(w.url) }))),
          itemsDescription: obj.itemsDescription || '',
          muebleSnapshot: obj.muebleSnapshot ? JSON.stringify(obj.muebleSnapshot) : null,
          confirmedAt: o.confirmedAt?.toISOString(),
        }
      }))
    },

    adminAmbients: async (_, __, context) => {
      requireAdmin(context)
      return (await Ambient.find().sort({ order: 1 })).map(serializeAmbient)
    },

    adminFloorFinishes: async (_, __, context) => {
      requireAdmin(context)
      return Promise.all((await FloorFinish.find().sort({ order: 1 })).map(serializeFinish))
    },

    adminWallTypes: async (_, __, context) => {
      requireAdmin(context)
      return (await WallType.find().sort({ order: 1 })).map(serializeWallType)
    },

    adminWallFinishes: async (_, __, context) => {
      requireAdmin(context)
      return Promise.all((await WallFinish.find().sort({ order: 1 })).map(serializeFinish))
    },

    adminFurnitureDesigns: async (_, __, context) => {
      requireAdmin(context)
      return Promise.all((await FurnitureDesign.find().sort({ order: 1 })).map(serializeDesign))
    },
  },

  Mutation: {
    adminLogin: async (_, { username, password }, { req } = {}) => {
      let finish
      try {
        finish = beginLoginAttempt(username)
      } catch (err) {
        return blockLogin(req, err)
      }
      try {
        const user = await AdminUser.findOne({ username })
        if (!user) {
          finish('failure')
          throw new Error('Credenciales inválidas')
        }
        const valid = await bcrypt.compare(password, user.passwordHash)
        if (!valid) {
          finish('failure')
          throw new Error('Credenciales inválidas')
        }
        const token = jwt.sign(
          { sub: user._id.toString(), username: user.username },
          process.env.JWT_SECRET,
          { expiresIn: '8h' }
        )
        finish('success')
        return { token, username: user.username }
      } finally {
        finish('error') // no hace nada si el intento ya se registró
      }
    },

    confirmOrder: async (_, { code, adminNotes }, context) => {
      requireAdmin(context)
      const draft = await DraftOrder.findOne({ code })
      if (!draft) throw new Error('Pedido no encontrado')

      // snapshotImageUrl is stored as an S3 key (e.g. "drafts/snapshots/MK-XXXX.png")
      let snapshotKey = draft.snapshotImageUrl || ''
      if (snapshotKey && isS3Key(snapshotKey) && snapshotKey.startsWith('drafts/')) {
        try {
          const destKey = snapshotKey.replace('drafts/', 'orders/')
          await moveObject(snapshotKey, destKey)
          snapshotKey = destKey
        } catch { /* keep original key if S3 move fails */ }
      }

      // Build human-readable items description sorted by order field
      const sortedItems = [...(draft.items || [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      const itemsDescription = sortedItems
        .map((item, i) => {
          if (item.type === 'charm') return `${i + 1}. ${item.name} [charm]`
          const color = item.color ? `, ${item.color}` : ''
          return `${i + 1}. ${item.name} [letra${color}]`
        })
        .join(' · ')

      const order = await Order.create({
        code:             draft.code,
        collarSnapshot: {
          collarColor:  draft.collarColor,
          collarDesign: draft.collarDesign,
          size:         draft.size,
          items:        sortedItems,
        },
        totalPrice:       draft.totalPrice,
        snapshotImageUrl: snapshotKey, // stored as S3 key
        adminNotes:       adminNotes || '',
        itemsDescription,
      })

      draft.status = 'confirmed'
      await draft.save()

      // Generate presigned GET URL for the response
      let snapshotImageUrl = snapshotKey
      if (snapshotKey && isS3Key(snapshotKey)) {
        snapshotImageUrl = await generatePresignedGetUrl(snapshotKey)
      }

      return {
        ...order.toObject({ virtuals: true }),
        id: order._id.toString(),
        snapshotImageUrl,
        collarSnapshot: JSON.stringify(order.collarSnapshot),
        confirmedAt: order.confirmedAt?.toISOString(),
      }
    },

    deleteDraftOrder: async (_, { code }, context) => {
      requireAdmin(context)
      await DraftOrder.deleteOne({ code })
      return true
    },

    // ── Color CRUD ──────────────────────────────────────────────
    createCollarColor: async (_, { input }, context) => {
      requireAdmin(context)
      return CollarColor.create(input)
    },
    updateCollarColor: async (_, { id, input }, context) => {
      requireAdmin(context)
      return CollarColor.findByIdAndUpdate(id, input, { returnDocument: 'after' })
    },
    deleteCollarColor: async (_, { id }, context) => {
      requireAdmin(context)
      await CollarColor.findByIdAndDelete(id)
      return true
    },

    // ── Design CRUD ─────────────────────────────────────────────
    createCollarDesign: async (_, { input }, context) => {
      requireAdmin(context)
      return CollarDesign.create(input)
    },
    updateCollarDesign: async (_, { id, input }, context) => {
      requireAdmin(context)
      return CollarDesign.findByIdAndUpdate(id, input, { returnDocument: 'after' })
    },
    deleteCollarDesign: async (_, { id }, context) => {
      requireAdmin(context)
      await CollarDesign.findByIdAndDelete(id)
      return true
    },

    // ── Charm CRUD ──────────────────────────────────────────────
    createCollarCharm: async (_, { input }, context) => {
      requireAdmin(context)
      const imageUrl = input.imageUrl ? extractS3Key(input.imageUrl) : ''
      const categories = input.categories?.length
        ? input.categories
        : (input.category ? [input.category] : [])
      const charm = await CollarCharm.create({ ...input, imageUrl, categories })
      const obj = charm.toObject({ virtuals: true })
      obj.categories = categories
      if (obj.imageUrl && isS3Key(obj.imageUrl)) obj.imageUrl = await generatePresignedGetUrl(obj.imageUrl)
      return obj
    },
    updateCollarCharm: async (_, { id, input }, context) => {
      requireAdmin(context)
      const imageUrl = input.imageUrl ? extractS3Key(input.imageUrl) : ''
      const categories = input.categories?.length
        ? input.categories
        : (input.category ? [input.category] : [])
      const charm = await CollarCharm.findByIdAndUpdate(id, { ...input, imageUrl, categories }, { returnDocument: 'after' })
      const obj = charm.toObject({ virtuals: true })
      obj.categories = getCharmCategories(charm)
      if (obj.imageUrl && isS3Key(obj.imageUrl)) obj.imageUrl = await generatePresignedGetUrl(obj.imageUrl)
      return obj
    },
    deleteCollarCharm: async (_, { id }, context) => {
      requireAdmin(context)
      await CollarCharm.findByIdAndDelete(id)
      return true
    },
    getCharmUploadUrl: async (_, { filename, contentType, contentLength }, context) => {
      requireAdmin(context)
      const allowedTypes = ['image/png', 'image/jpeg', 'image/webp']
      if (!allowedTypes.includes(contentType)) throw new Error('Tipo de archivo no permitido')
      if (!filename.startsWith('charms/')) throw new Error('Ruta de archivo no permitida')
      const size = checkContentLength(contentLength, MAX_IMAGE_BYTES)
      const uploadUrl = await generatePresignedUrl(filename, contentType, 300, size)
      const publicUrl = await generatePresignedGetUrl(filename, 300)
      return { uploadUrl, publicUrl, key: filename }
    },

    setCollarCharmAvailable: async (_, { id, available }, context) => {
      requireAdmin(context)
      const charm = await CollarCharm.findByIdAndUpdate(id, { available }, { returnDocument: 'after' })
      const obj = charm.toObject({ virtuals: true })
      obj.categories = getCharmCategories(charm)
      if (obj.imageUrl && isS3Key(obj.imageUrl)) obj.imageUrl = await generatePresignedGetUrl(obj.imageUrl)
      return obj
    },

    setCharmCategoryAvailable: async (_, { id, available }, context) => {
      requireAdmin(context)
      return CollarCategory.findByIdAndUpdate(id, { available }, { returnDocument: 'after' })
    },

    // ── Category CRUD ────────────────────────────────────────────
    createCharmCategory: async (_, { name, order }, context) => {
      requireAdmin(context)
      const count = await CollarCategory.countDocuments()
      return CollarCategory.create({ name: name.trim(), order: order ?? count })
    },
    renameCharmCategory: async (_, { id, name }, context) => {
      requireAdmin(context)
      return CollarCategory.findByIdAndUpdate(id, { name: name.trim() }, { returnDocument: 'after' })
    },
    deleteCharmCategory: async (_, { id }, context) => {
      requireAdmin(context)
      await CollarCategory.findByIdAndDelete(id)
      return true
    },

    // ── Pricing ─────────────────────────────────────────────────
    updateCollarPricing: async (_, { input }, context) => {
      requireAdmin(context)
      let pricing = await CollarPricing.findOne()
      if (!pricing) {
        pricing = await CollarPricing.create(input)
      } else {
        Object.assign(pricing, input)
        await pricing.save()
      }
      return pricing
    },

    // ── Mueble: pedidos ───────────────────────────────────────────
    confirmMuebleOrder: async (_, { code, adminNotes }, context) => {
      requireAdmin(context)
      const draft = await DraftMuebleOrder.findOne({ code })
      if (!draft) throw new Error('Pedido no encontrado')

      // snapshotImageUrl se guarda como S3 key (ej. "drafts/mueble-snapshots/MB-XXXX.png")
      let snapshotKey = draft.snapshotImageUrl || ''
      if (snapshotKey && isS3Key(snapshotKey) && snapshotKey.startsWith('drafts/')) {
        try {
          const destKey = snapshotKey.replace('drafts/', 'orders/')
          await moveObject(snapshotKey, destKey)
          snapshotKey = destKey
        } catch { /* keep original key if S3 move fails */ }
      }

      // Fotos de frente por pared: también pasan de drafts/ a orders/
      const wallSnapshots = []
      for (const ws of draft.wallSnapshots || []) {
        let key = ws.url
        if (key && isS3Key(key) && key.startsWith('drafts/')) {
          try {
            const dest = key.replace('drafts/', 'orders/')
            await moveObject(key, dest)
            key = dest
          } catch { /* keep original key if S3 move fails */ }
        }
        wallSnapshots.push({ wallIndex: ws.wallIndex, url: key })
      }

      const itemsDescription = draft.items
        .map((item, i) => {
          const colors = (item.colors || []).map(c => `${c.label}: ${c.name}`).join(', ')
          return `${i + 1}. ${item.name}${colors ? ` (${colors})` : ''} ($${item.price})`
        })
        .join(' · ')

      const order = await MuebleOrder.create({
        code:           draft.code,
        muebleSnapshot: {
          wallType:   draft.wallType,
          wallFinish: draft.wallFinish,
          widthCm:    draft.widthCm,
          heightCm:   draft.heightCm,
          items:      draft.items,
          space:      draft.space || null,
        },
        totalPrice:       draft.totalPrice,
        snapshotImageUrl: snapshotKey, // stored as S3 key
        wallSnapshots,
        adminNotes:       adminNotes || '',
        itemsDescription,
      })

      draft.status = 'confirmed'
      await draft.save()

      // Generate presigned GET URL for the response
      let snapshotImageUrl = snapshotKey
      if (snapshotKey && isS3Key(snapshotKey)) {
        snapshotImageUrl = await generatePresignedGetUrl(snapshotKey)
      }

      return {
        ...order.toObject({ virtuals: true }),
        id: order._id.toString(),
        snapshotImageUrl,
        wallSnapshots: await Promise.all(wallSnapshots.map(async w => ({ wallIndex: w.wallIndex, url: await signS3Value(w.url) }))),
        muebleSnapshot: JSON.stringify(order.muebleSnapshot),
        confirmedAt: order.confirmedAt?.toISOString(),
      }
    },

    deleteDraftMuebleOrder: async (_, { code }, context) => {
      requireAdmin(context)
      await DraftMuebleOrder.deleteOne({ code })
      return true
    },

    // ── Mueble: Ambient CRUD ───────────────────────────────────────
    createAmbient: async (_, { input }, context) => {
      requireAdmin(context)
      return serializeAmbient(await Ambient.create(input))
    },
    updateAmbient: async (_, { id, input }, context) => {
      requireAdmin(context)
      return serializeAmbient(await Ambient.findByIdAndUpdate(id, input, { returnDocument: 'after' }))
    },
    deleteAmbient: async (_, { id }, context) => {
      requireAdmin(context)
      await Ambient.findByIdAndDelete(id)
      return true
    },

    // ── Mueble: FloorFinish CRUD ───────────────────────────────────
    createFloorFinish: async (_, { input }, context) => {
      requireAdmin(context)
      checkScope(input.scope)
      const textureUrl = input.textureUrl ? extractS3Key(input.textureUrl) : ''
      return serializeFinish(await FloorFinish.create({ ...input, textureUrl }))
    },
    updateFloorFinish: async (_, { id, input }, context) => {
      requireAdmin(context)
      checkScope(input.scope)
      const textureUrl = input.textureUrl ? extractS3Key(input.textureUrl) : ''
      return serializeFinish(await FloorFinish.findByIdAndUpdate(id, { ...input, textureUrl }, { returnDocument: 'after' }))
    },
    deleteFloorFinish: async (_, { id }, context) => {
      requireAdmin(context)
      await FloorFinish.findByIdAndDelete(id)
      return true
    },
    getFloorFinishTextureUploadUrl: async (_, { filename, contentType, contentLength }, context) => {
      requireAdmin(context)
      const allowedTypes = ['image/png', 'image/jpeg', 'image/webp']
      if (!allowedTypes.includes(contentType)) throw new Error('Tipo de archivo no permitido')
      if (!filename.startsWith('floor-finishes/') || filename.includes('..')) throw new Error('Ruta de archivo no permitida')
      const size = checkContentLength(contentLength, MAX_IMAGE_BYTES)
      const uploadUrl = await generatePresignedUrl(filename, contentType, 300, size)
      const publicUrl = await generatePresignedGetUrl(filename, 300)
      return { uploadUrl, publicUrl, key: filename }
    },

    // ── Mueble: WallType CRUD ──────────────────────────────────────
    createWallType: async (_, { input }, context) => {
      requireAdmin(context)
      return serializeWallType(await WallType.create(cleanWallTypeInput(input)))
    },
    updateWallType: async (_, { id, input }, context) => {
      requireAdmin(context)
      return serializeWallType(await WallType.findByIdAndUpdate(id, cleanWallTypeInput(input), { returnDocument: 'after' }))
    },
    deleteWallType: async (_, { id }, context) => {
      requireAdmin(context)
      await WallType.findByIdAndDelete(id)
      return true
    },

    // ── Mueble: WallFinish CRUD ────────────────────────────────────
    createWallFinish: async (_, { input }, context) => {
      requireAdmin(context)
      const textureUrl = input.textureUrl ? extractS3Key(input.textureUrl) : ''
      checkScope(input.scope)
      return serializeFinish(await WallFinish.create({ ...input, textureUrl }))
    },
    updateWallFinish: async (_, { id, input }, context) => {
      requireAdmin(context)
      const textureUrl = input.textureUrl ? extractS3Key(input.textureUrl) : ''
      checkScope(input.scope)
      return serializeFinish(await WallFinish.findByIdAndUpdate(id, { ...input, textureUrl }, { returnDocument: 'after' }))
    },
    deleteWallFinish: async (_, { id }, context) => {
      requireAdmin(context)
      await WallFinish.findByIdAndDelete(id)
      return true
    },
    getWallFinishTextureUploadUrl: async (_, { filename, contentType, contentLength }, context) => {
      requireAdmin(context)
      const allowedTypes = ['image/png', 'image/jpeg', 'image/webp']
      if (!allowedTypes.includes(contentType)) throw new Error('Tipo de archivo no permitido')
      if (!filename.startsWith('wall-finishes/')) throw new Error('Ruta de archivo no permitida')
      const size = checkContentLength(contentLength, MAX_IMAGE_BYTES)
      const uploadUrl = await generatePresignedUrl(filename, contentType, 300, size)
      const publicUrl = await generatePresignedGetUrl(filename, 300)
      return { uploadUrl, publicUrl, key: filename }
    },

    // ── Mueble: FurnitureDesign CRUD ───────────────────────────────
    createFurnitureDesign: async (_, { input }, context) => {
      requireAdmin(context)
      const glbUrl = input.glbUrl ? extractS3Key(input.glbUrl) : ''
      const thumbnailUrl = input.thumbnailUrl ? extractS3Key(input.thumbnailUrl) : ''
      checkScope(input.scope)
      if (input.mount != null && !['wall', 'floor'].includes(input.mount)) throw new Error('Tipo de mueble no válido')
      if (input.colorParts) input = { ...input, colorParts: cleanColorParts(input.colorParts) }
      return serializeDesign(await FurnitureDesign.create({ ...input, glbUrl, thumbnailUrl }))
    },
    updateFurnitureDesign: async (_, { id, input }, context) => {
      requireAdmin(context)
      const glbUrl = input.glbUrl ? extractS3Key(input.glbUrl) : ''
      const thumbnailUrl = input.thumbnailUrl ? extractS3Key(input.thumbnailUrl) : ''
      checkScope(input.scope)
      if (input.mount != null && !['wall', 'floor'].includes(input.mount)) throw new Error('Tipo de mueble no válido')
      if (input.colorParts) input = { ...input, colorParts: cleanColorParts(input.colorParts) }
      return serializeDesign(await FurnitureDesign.findByIdAndUpdate(id, { ...input, glbUrl, thumbnailUrl }, { returnDocument: 'after' }))
    },
    deleteFurnitureDesign: async (_, { id }, context) => {
      requireAdmin(context)
      await FurnitureDesign.findByIdAndDelete(id)
      return true
    },
    getFurnitureGlbUploadUrl: async (_, { filename, contentType, contentLength }, context) => {
      requireAdmin(context)
      const allowedTypes = ['model/gltf-binary', 'application/octet-stream']
      if (!allowedTypes.includes(contentType)) throw new Error('Tipo de archivo no permitido')
      if (!filename.startsWith('furniture/')) throw new Error('Ruta de archivo no permitida')
      const size = checkContentLength(contentLength, MAX_MODEL_BYTES)
      const uploadUrl = await generatePresignedUrl(filename, contentType, 300, size)
      const publicUrl = await generatePresignedGetUrl(filename, 300)
      return { uploadUrl, publicUrl, key: filename }
    },
    getFurnitureThumbnailUploadUrl: async (_, { filename, contentType, contentLength }, context) => {
      requireAdmin(context)
      const allowedTypes = ['image/jpeg', 'image/png', 'image/webp']
      if (!allowedTypes.includes(contentType)) throw new Error('Tipo de archivo no permitido')
      if (!filename.startsWith('furniture/')) throw new Error('Ruta de archivo no permitida')
      const size = checkContentLength(contentLength, MAX_IMAGE_BYTES)
      const uploadUrl = await generatePresignedUrl(filename, contentType, 300, size)
      const publicUrl = await generatePresignedGetUrl(filename, 300)
      return { uploadUrl, publicUrl, key: filename }
    },
  },
}

export default adminResolvers
