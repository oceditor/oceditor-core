import { z } from 'zod'
import { AuditFields, SettingsSchema, idSchema } from './common'
import { AssetMetaSchema } from './asset'
import { CharacterSchema, WorldEntrySchema } from './entities'
import { RelationSchema } from './relation'
import { TimelineEventSchema } from './timeline'
import { MapSchema } from './map'
import { DocumentSchema } from './document'
import { WorkNodeSchema, WorkSchema } from './work'
import { CurrencySchema } from './currency'
import { ChartEntrySchema, ChartTemplateSchema } from './chart'

export const EntitiesSchema = z.object({
  characters: z.array(CharacterSchema),
  worldEntries: z.array(WorldEntrySchema),
  relations: z.array(RelationSchema),
  events: z.array(TimelineEventSchema),
  maps: z.array(MapSchema),
  documents: z.array(DocumentSchema),
  works: z.array(WorkSchema).default([]),
  workNodes: z.array(WorkNodeSchema).default([]),
  currencies: z.array(CurrencySchema).default([]),
  chartTemplates: z.array(ChartTemplateSchema).default([]),
  charts: z.array(ChartEntrySchema).default([])
})
export type Entities = z.infer<typeof EntitiesSchema>

export const ProjectAccessSchema = z.enum(['owner', 'write', 'read', 'none'])
/** 工程访问级别：owner（读写+管理）/ write（读写）/ read（只读）/ none（不可进入）。 */
export type ProjectAccess = z.infer<typeof ProjectAccessSchema>

export const ProjectSchema = z.object({
  formatVersion: z.literal(1),
  id: idSchema,
  name: z.string().min(1),
  description: z.string(),
  coverAssetId: idSchema.optional(),
  settings: SettingsSchema,
  entities: EntitiesSchema,
  assetIndex: z.array(AssetMetaSchema),
  deletedAt: z.string().optional(),
  /** 服务端按当前登录用户计算的访问级别；旧服务端不返回。 */
  access: ProjectAccessSchema.optional(),
  ...AuditFields
})
export type Project = z.infer<typeof ProjectSchema>

export const ProjectMetaSchema = z.object({
  id: idSchema,
  name: z.string().min(1),
  description: z.string(),
  coverAssetId: idSchema.optional(),
  formatVersion: z.literal(1),
  revision: z.number().int().nonnegative(),
  createdAt: z.string(),
  updatedAt: z.string(),
  entityCount: z.number().int().nonnegative(),
  deletedAt: z.string().optional(),
  /** 服务端按当前登录用户计算的访问级别；旧服务端不返回。 */
  access: ProjectAccessSchema.optional()
})
export type ProjectMeta = z.infer<typeof ProjectMetaSchema>

export const ENTITY_KIND_TO_COLLECTION = {
  character: 'characters',
  worldEntry: 'worldEntries',
  relation: 'relations',
  event: 'events',
  map: 'maps',
  document: 'documents',
  work: 'works',
  workNode: 'workNodes',
  currency: 'currencies',
  chartTemplate: 'chartTemplates',
  chart: 'charts'
} as const
