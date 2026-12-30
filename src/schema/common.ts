import { z } from 'zod'

/** 实体 ID：`前缀_ULID`，跨端可排序、可读、可校验。 */
export const ID_PATTERN =
  /^(prj|chr|wld|rel|evt|map|doc|ast|snap|cmt|brc|era|fld|cat|rtp|mkr|wrk|nod|vw|cur|ctp|cht)_[A-Za-z0-9_]{3,40}$/

export const idSchema = z.string().regex(ID_PATTERN, '非法实体 ID')

/** 时间统一为 ISO-8601 字符串，禁止使用 Date 参与序列化。 */
export const isoDateSchema = z.string().min(1)

export const EntityKindSchema = z.enum([
  'character',
  'worldEntry',
  'relation',
  'event',
  'map',
  'document',
  'work',
  'workNode',
  'currency',
  'chartTemplate',
  'chart'
])
export type EntityKind = z.infer<typeof EntityKindSchema>

/** 可被引用实体（工作树节点、图表绑定、旧实体引用数组）；排除 work/workNode/chartTemplate。 */
export const ReferencableKindSchema = z.enum([
  'character',
  'worldEntry',
  'relation',
  'event',
  'map',
  'document',
  'currency',
  'chart'
])
export type ReferencableKind = z.infer<typeof ReferencableKindSchema>

export const EntityRefSchema = z.object({
  kind: ReferencableKindSchema,
  id: idSchema
})
export type EntityRef = z.infer<typeof EntityRefSchema>

/** 富文本块文档：core 只做「不透明 JSON + 纯文本派生」，不依赖任何编辑器实现。 */
export const RichDocSchema = z
  .object({
    type: z.literal('doc')
  })
  .passthrough()
export type RichDoc = z.infer<typeof RichDocSchema>

export const FieldTypeSchema = z.enum([
  'text',
  'longtext',
  'number',
  'date',
  'select',
  'multiSelect',
  'tags',
  'rating',
  'boolean'
])
export type FieldType = z.infer<typeof FieldTypeSchema>

export const FieldDefSchema = z.object({
  id: idSchema,
  scope: z.enum(['character', 'worldEntry']),
  group: z.string(),
  label: z.string().min(1),
  type: FieldTypeSchema,
  options: z.array(z.string()).optional(),
  required: z.boolean().optional(),
  order: z.number().int()
})
export type FieldDef = z.infer<typeof FieldDefSchema>

export const FieldValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.array(z.string()),
  z.null()
])
export type FieldValue = z.infer<typeof FieldValueSchema>

export const FieldEntrySchema = z.object({
  value: FieldValueSchema,
  updatedAt: isoDateSchema
})
export type FieldEntry = z.infer<typeof FieldEntrySchema>

export const fieldsSchema = z.record(z.string(), FieldEntrySchema)
export type Fields = z.infer<typeof fieldsSchema>

export const CategorySchema = z.object({
  id: idSchema,
  name: z.string().min(1),
  color: z.string(),
  order: z.number().int()
})
export type Category = z.infer<typeof CategorySchema>

export const RelationTypeSchema = z.object({
  id: idSchema,
  name: z.string().min(1),
  color: z.string(),
  directed: z.boolean(),
  inverseName: z.string().optional()
})
export type RelationType = z.infer<typeof RelationTypeSchema>

export const EraSchema = z.object({
  id: idSchema,
  name: z.string().min(1),
  startYear: z.number().int(),
  endYear: z.number().int().optional(),
  color: z.string()
})
export type Era = z.infer<typeof EraSchema>

export const ThemeSchema = z.enum(['light', 'dark', 'system'])
export type Theme = z.infer<typeof ThemeSchema>

export const ExportImageSettingsSchema = z.object({
  allowExport: z.boolean().default(true),
  forceWatermark: z.boolean().default(false),
  watermark: z.enum(['corner', 'tile', 'full']).default('tile'),
  watermarkText: z.string().default('OCEditor · {project} · {title}'),
  watermarkOpacity: z.number().min(0.05).max(1).default(0.18)
})
export type ExportImageSettings = z.infer<typeof ExportImageSettingsSchema>

export const SettingsSchema = z.object({
  locale: z.literal('zh-CN'),
  theme: ThemeSchema,
  fieldDefs: z.array(FieldDefSchema),
  categories: z.array(CategorySchema),
  relationTypes: z.array(RelationTypeSchema),
  eras: z.array(EraSchema),
  trashRetentionDays: z.number().int().min(1).max(3650).optional(),
  autoPurgeTrash: z.boolean().optional(),
  exportImage: ExportImageSettingsSchema.optional()
})
export type Settings = z.infer<typeof SettingsSchema>

export const EntityStatusSchema = z.enum(['concept', 'draft', 'active', 'archived'])
export type EntityStatus = z.infer<typeof EntityStatusSchema>

export const documentStatusSchema = z.enum(['idea', 'draft', 'revised', 'final'])
export type DocumentStatus = z.infer<typeof documentStatusSchema>

export const AuditFields = {
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
  revision: z.number().int().nonnegative()
}
