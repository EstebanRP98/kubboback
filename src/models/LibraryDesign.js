import mongoose from 'mongoose'

// Biblioteca «Inspírate con MyKubbo» (VISION.md Parte 4, §39–§41).
// Solo guarda lo necesario para reconstruir el diseño: claves del catálogo y posiciones.
// Nunca precios, nombres ni .glb: se leen del catálogo vigente al mostrarlo o usarlo.

const libraryItemSchema = new mongoose.Schema({
  designKey:   { type: String, required: true },
  mount:       { type: String, default: 'wall' },   // 'wall' | 'floor'
  wallIndex:   { type: Number, default: 0 },
  xCm:         { type: Number, default: 0 },
  yCm:         { type: Number, default: 0 },
  floorXCm:    Number,
  floorZCm:    Number,
  rotationDeg: { type: Number, default: 0 },
  colors:      [new mongoose.Schema({ part: String, name: String }, { _id: false })],
}, { _id: false })

const libraryDesignSchema = new mongoose.Schema({
  slug:             { type: String, required: true, unique: true },
  title:            { type: String, required: true },
  creatorName:      { type: String, required: true },
  creatorInstagram: { type: String, default: '' },     // usuario sin @
  source:           { type: String, enum: ['client', 'admin'], default: 'admin' },
  status:           { type: String, enum: ['pending', 'published'], default: 'published' },
  orderCode:        { type: String, default: '' },
  ambientKey:       String,
  ambientName:      String,
  space: {
    layoutKey:      String,
    lengthsCm:      [Number],
    heightCm:       Number,
    wallFinishKeys: [String],
    floorFinishKey: String,
  },
  items:            [libraryItemSchema],
  coverKey:         { type: String, default: '' },
  photos:           { type: [new mongoose.Schema({ kind: String, wallIndex: Number, key: String }, { _id: false })], default: [] },
  realPhotoKeys:    { type: [String], default: [] },
  parentSlug:       { type: String, default: '' },
  rootSlug:         { type: String, default: '' },
  views:            { type: Number, default: 0 },
  uses:             { type: Number, default: 0 },
  publishedAt:      Date,
}, { timestamps: true })

libraryDesignSchema.index({ status: 1, publishedAt: -1 })

export default mongoose.model('LibraryDesign', libraryDesignSchema)
