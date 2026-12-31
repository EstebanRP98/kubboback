// src/index.js
import 'dotenv/config'   // debe ser el primer import para que process.env esté listo antes de que s3.js se evalúe
import { webcrypto } from 'crypto'
if (!globalThis.crypto) globalThis.crypto = webcrypto
import express from 'express'
import { ApolloServer } from 'apollo-server-express'
import mongoose from 'mongoose'
import cors from 'cors'

import { corsOptions } from './lib/cors.js'
import { adminLoginRateLimit } from './middleware/adminLoginRateLimit.js'
import { collarUploadRouter } from './routes/collarUpload.js'

import typeDefs from './schema/typeDefs.js'
import charmTypeDefs from './schema/charmTypeDefs.js'
import furnitureTypeDefs from './schema/furnitureTypeDefs.js'
import collarTypeDefs from './schema/collarTypeDefs.js'
import muebleTypeDefs from './schema/muebleTypeDefs.js'
import adminTypeDefs from './schema/adminTypeDefs.js'
import libraryTypeDefs from './schema/libraryTypeDefs.js'

import businessResolvers from './resolvers/businessResolvers.js'
import charmResolvers from './resolvers/charmResolvers.js'
import furnitureResolvers from './resolvers/furnitureResolvers.js'
import collarResolvers from './resolvers/collarResolvers.js'
import muebleResolvers from './resolvers/muebleResolvers.js'
import adminResolvers from './resolvers/adminResolvers.js'
import libraryResolvers from './resolvers/libraryResolvers.js'

import { getAdminFromToken } from './middleware/auth.js'

const app = express()
app.use(cors(corsOptions())) // solo orígenes permitidos (ver src/lib/cors.js)
app.use(express.json({ limit: '1mb' })) // necesario para leer req en context; body máximo 1 MB

// Subida pública limitada de la foto del borrador de /collar
app.use('/collar', collarUploadRouter)

// Límite de intentos de adminLogin (5 por minuto por IP)
app.use('/graphql', adminLoginRateLimit)

const resolvers = {
  Query: {
    ...businessResolvers.Query,
    ...charmResolvers.Query,
    ...furnitureResolvers.Query,
    ...collarResolvers.Query,
    ...muebleResolvers.Query,
    ...adminResolvers.Query,
    ...libraryResolvers.Query,
  },
  Mutation: {
    ...collarResolvers.Mutation,
    ...muebleResolvers.Mutation,
    ...adminResolvers.Mutation,
    ...libraryResolvers.Mutation,
  },
}

// La introspección queda apagada solo cuando NODE_ENV=production.
const isProduction = process.env.NODE_ENV === 'production'

const server = new ApolloServer({
  introspection: !isProduction,
  typeDefs: [typeDefs, charmTypeDefs, furnitureTypeDefs, collarTypeDefs, muebleTypeDefs, adminTypeDefs, libraryTypeDefs],
  resolvers,
  context: ({ req }) => ({
    req,
    admin: getAdminFromToken(req),
  }),
})

await server.start()
server.applyMiddleware({ app, path: '/graphql', cors: false, bodyParserConfig: false }) // CORS y body ya los maneja Express arriba

mongoose.connect(process.env.MONGO_URI)
  .then(() => {
    console.log('✅ MongoDB connected')
    const PORT = process.env.PORT || 4000
    const HOST = '0.0.0.0'
    app.listen(PORT, HOST, () => {
      console.log(`🚀 Server ready at http://${HOST}:${PORT}${server.graphqlPath}`)
    })
  })
  .catch(err => console.error('❌ MongoDB connection error:', err))
