import { z } from 'zod'
import { AuditFields, idSchema, isoDateSchema } from './common'

export const WorkKindSchema = z.enum([
  'novel',
  'worldbook',
  'setting',
  'characterbook',
  'chronicle',
  'custom'
])
export type WorkKind = z.infer<typeof WorkKindSchema>

export const WorkTargetKindSchema = z.enum(['document', 'worldEntry', 'currency', 'chart'])
export type WorkTargetKind = z.infer<typeof WorkTargetKindSchema>

export const WorkNodeTypeSchema = z.enum(['article', 'folder'])
export type WorkNodeType = z.infer<typeof WorkNodeTypeSchema>

export const WorkViewModeSchema = z.enum(['tree', 'list'])
export type WorkViewMode = z.infer<typeof WorkViewModeSchema>

export const WorkGroupBySchema = z.enum(['none', 'status', 'tag', 'category'])
export type WorkGroupBy = z.infer<typeof WorkGroupBySchema>

export const WorkSortSchema = z.enum(['manual', 'updatedAt', 'title', 'wordCount'])
export type WorkSort = z.infer<typeof WorkSortSchema>

export const WorkViewFilterSchema = z.object({
  statuses: z.array(z.string()).optional(),
  tags: z.array(z.string()).optional(),
  categories: z.array(z.string()).optional(),
  nodeTypes: z.array(WorkNodeTypeSchema).optional(),
  targetKinds: z.array(z.union([WorkTargetKindSchema, z.literal('folder')])).optional(),
  text: z.string().optional()
})
export type WorkViewFilter = z.infer<typeof WorkViewFilterSchema>

export const WorkViewSchema = z.object({
  id: idSchema,
  name: z.string().min(1),
  mode: WorkViewModeSchema,
  groupBy: WorkGroupBySchema,
  sort: WorkSortSchema,
  filter: WorkViewFilterSchema.optional(),
  /** 内置视图不可删除，但仍可复制与调整。 */
  builtin: z.boolean().optional()
})
export type WorkView = z.infer<typeof WorkViewSchema>

export const WorkArticleKindSchema = z.enum(['document', 'worldEntry'])
export type WorkArticleKind = z.infer<typeof WorkArticleKindSchema>

export const WorkStatusSchema = z.enum(['active', 'archived'])
export type WorkStatus = z.infer<typeof WorkStatusSchema>

export const WorkSchema = z.object({
  id: idSchema,
  kind: WorkKindSchema,
  title: z.string().min(1),
  description: z.string(),
  icon: z.string().optional(),
  color: z.string().optional(),
  order: z.number().int(),
  status: WorkStatusSchema,
  articleKind: WorkArticleKindSchema,
  views: z.array(WorkViewSchema).default([]),
  defaultViewId: idSchema.optional(),
  deletedAt: z.string().optional(),
  ...AuditFields
})
export type Work = z.infer<typeof WorkSchema>

export const WorkNodeSchema = z.object({
  id: idSchema,
  workId: idSchema,
  nodeType: WorkNodeTypeSchema,
  targetKind: WorkTargetKindSchema.optional(),
  targetId: idSchema.optional(),
  parentId: idSchema.optional(),
  order: z.number().int(),
  /** 仅目录节点使用；文章标题始终以实体为准。 */
  title: z.string().optional(),
  description: z.string().optional(),
  icon: z.string().optional(),
  color: z.string().optional(),
  deletedAt: z.string().optional(),
  ...AuditFields
})
export type WorkNode = z.infer<typeof WorkNodeSchema>

export const DEFAULT_WORLDBOOK_WORK_ID = 'wrk_default_worldbook'
export const DEFAULT_NOVEL_WORK_ID = 'wrk_default_novel'

/** @deprecated 保留类型别名避免导入断裂；时间字段以 isoDateSchema 为准。 */
export const workTimestampSchema = isoDateSchema
