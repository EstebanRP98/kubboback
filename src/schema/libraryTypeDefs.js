import { gql } from 'apollo-server-express'

// Biblioteca «Inspírate con MyKubbo» (VISION.md Parte 4, §39–§42). Nunca expone precios.
const libraryTypeDefs = gql`
  type LibraryItemColor {
    part: String!
    name: String!
  }

  type LibraryItem {
    designKey: String!
    mount: String!
    wallIndex: Int!
    xCm: Float!
    yCm: Float!
    floorXCm: Float
    floorZCm: Float
    rotationDeg: Float!
    colors: [LibraryItemColor!]!
  }

  type LibrarySpace {
    layoutKey: String!
    lengthsCm: [Float!]!
    heightCm: Float!
    wallFinishKeys: [String!]!
    floorFinishKey: String!
  }

  type LibraryPhoto {
    kind: String!
    wallIndex: Int
    key: String!
    url: String!
  }

  # Piezas MyKubbo del diseño (solo nombres, sin precios)
  type LibraryPiece {
    name: String!
    count: Int!
  }

  type LibraryDesign {
    id: ID!
    slug: String!
    title: String!
    creatorName: String!
    creatorInstagram: String!
    ambientKey: String!
    ambientName: String!
    coverUrl: String!
    photos: [LibraryPhoto!]!
    space: LibrarySpace!
    items: [LibraryItem!]!
    pieces: [LibraryPiece!]!
    publishedAt: String
  }

  type LibraryDesignList {
    items: [LibraryDesign!]!
    total: Int!
  }

  # Vista del admin: incluye estado y contadores
  type AdminLibraryDesign {
    id: ID!
    slug: String!
    title: String!
    creatorName: String!
    creatorInstagram: String!
    source: String!
    status: String!
    ambientKey: String!
    ambientName: String!
    coverKey: String!
    coverUrl: String!
    photos: [LibraryPhoto!]!
    pieces: [LibraryPiece!]!
    views: Int!
    uses: Int!
    createdAt: String!
    publishedAt: String
  }

  input LibraryPhotoInput {
    kind: String!
    wallIndex: Int
    key: String!
  }

  input SaveLibraryDesignInput {
    title: String!
    creatorName: String!
    creatorInstagram: String
    space: DraftMuebleSpaceInput!
    items: [DraftMuebleItemInput!]!
    photos: [LibraryPhotoInput!]!
  }

  input UpdateLibraryDesignInput {
    title: String
    creatorName: String
    creatorInstagram: String
    coverKey: String
  }

  extend type Query {
    libraryDesigns(ambientKey: String, creator: String, limit: Int, offset: Int): LibraryDesignList!
    libraryDesign(slug: String!): LibraryDesign
    libraryCreators: [String!]!
    adminLibraryDesigns: [AdminLibraryDesign!]!
  }

  extend type Mutation {
    trackLibraryEvent(slug: String!, type: String!, deviceId: String!): Boolean!
    adminSaveLibraryDesign(input: SaveLibraryDesignInput!): AdminLibraryDesign!
    adminUpdateLibraryDesign(slug: String!, input: UpdateLibraryDesignInput!): AdminLibraryDesign!
    adminSetLibraryStatus(slug: String!, status: String!): AdminLibraryDesign!
    adminDeleteLibraryDesign(slug: String!): Boolean!
  }
`

export default libraryTypeDefs
