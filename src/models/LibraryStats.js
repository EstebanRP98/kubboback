import mongoose from 'mongoose'

// Contadores de la biblioteca (VISION.md §40). Sin IPs ni datos personales.

// Totales por diseño y día: sirven para estadísticas con rango de fechas.
const libraryStatDaySchema = new mongoose.Schema({
  slug:  { type: String, required: true },
  day:   { type: String, required: true },   // 'YYYY-MM-DD' (UTC)
  views: { type: Number, default: 0 },
  uses:  { type: Number, default: 0 },
})
libraryStatDaySchema.index({ slug: 1, day: 1 }, { unique: true })

// Una marca por diseño, tipo, navegador y día: solo sirve para no contar dos veces.
const libraryHitSchema = new mongoose.Schema({
  slug:      { type: String, required: true },
  type:      { type: String, required: true },  // 'view' | 'use'
  deviceId:  { type: String, required: true },
  day:       { type: String, required: true },
  createdAt: { type: Date, default: Date.now },
})
libraryHitSchema.index({ slug: 1, type: 1, deviceId: 1, day: 1 }, { unique: true })
libraryHitSchema.index({ createdAt: 1 }, { expireAfterSeconds: 3 * 24 * 60 * 60 })

export const LibraryStatDay = mongoose.model('LibraryStatDay', libraryStatDaySchema)
export const LibraryHit = mongoose.model('LibraryHit', libraryHitSchema)
