import { z } from 'zod'
import { EntityKindSchema, idSchema, isoDateSchema } from './common'

/** 一次提交的来源：用于在历史记录里区分人工推送、自动推送、本地保存与回滚。 */
export const CommitSourceSchema = z.enum([
  'local',
  'manual-push',
  'auto-push',
  'snapshot-restore',
  'settings',
  'import',
  'repair',
  'branch-switch',
  'project-restore'
])
export type CommitSource = z.infer<typeof CommitSourceSchema>

export const ChangeActionSchema = z.enum(['added', 'removed', 'modified'])
export type ChangeAction = z.infer<typeof ChangeActionSchema>

export const FieldChangeSchema = z.object({
  /** 稳定的字段路径，如 `name` / `fields.fld_xxx` / `bioText`。 */
  path: z.string(),
  before: z.string().optional(),
  after: z.string().optional(),
  /** 任一侧展示值被截断时为 true。 */
  truncated: z.boolean().optional()
})
export type FieldChange = z.infer<typeof FieldChangeSchema>

export const ChangeKindSchema = z.union([
  EntityKindSchema,
  z.literal('settings'),
  z.literal('meta')
])
export type ChangeKind = z.infer<typeof ChangeKindSchema>

export const EntityChangeRecordSchema = z.object({
  kind: ChangeKindSchema,
  id: z.string(),
  label: z.string(),
  action: ChangeActionSchema,
  fields: z.array(FieldChangeSchema).optional()
})
export type EntityChangeRecord = z.infer<typeof EntityChangeRecordSchema>

export const ChangeCountSchema = z.object({
  added: z.number().int().nonnegative(),
  removed: z.number().int().nonnegative(),
  modified: z.number().int().nonnegative()
})
export type ChangeCount = z.infer<typeof ChangeCountSchema>

export const CommitSummarySchema = z.object({
  added: z.number().int().nonnegative(),
  removed: z.number().int().nonnegative(),
  modified: z.number().int().nonnegative(),
  byKind: z.record(z.string(), ChangeCountSchema)
})
export type CommitSummary = z.infer<typeof CommitSummarySchema>

export const CommitRecordSchema = z.object({
  id: idSchema,
  projectId: idSchema,
  revision: z.number().int().nonnegative(),
  source: CommitSourceSchema,
  label: z.string().optional(),
  branchId: z.string().optional(),
  createdAt: isoDateSchema,
  summary: CommitSummarySchema,
  changes: z.array(EntityChangeRecordSchema),
  /** changes 超过条数或体积上限时为 true。 */
  truncated: z.boolean()
})
export type CommitRecord = z.infer<typeof CommitRecordSchema>

/** 客户端上报的提交元信息（历史来源与已算好的差异）。 */
export const CommitInputSchema = z.object({
  source: CommitSourceSchema,
  label: z.string().max(200).optional(),
  branchId: z.string().optional(),
  changes: z.array(EntityChangeRecordSchema).max(2000).optional()
})
export type CommitInput = z.infer<typeof CommitInputSchema>
