import { z } from 'zod'
import { idSchema, isoDateSchema } from './common'

/** 历史分支：一条独立的提交轨道，headSnapshotId 指向可恢复的分支快照。 */
export const HistoryBranchSchema = z.object({
  id: idSchema,
  projectId: idSchema,
  name: z.string().min(1),
  color: z.string(),
  headRevision: z.number().int().nonnegative(),
  headSnapshotId: idSchema.optional(),
  baseRevision: z.number().int().nonnegative(),
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
  deletedAt: z.string().optional()
})
export type HistoryBranch = z.infer<typeof HistoryBranchSchema>

export const BranchInputSchema = z.object({
  name: z.string().min(1).max(80),
  color: z.string().optional()
})
export type BranchInput = z.infer<typeof BranchInputSchema>

export const BranchPatchSchema = z.object({
  name: z.string().min(1).max(80).optional(),
  color: z.string().optional()
})
export type BranchPatch = z.infer<typeof BranchPatchSchema>

/** 搜索索引缓存：payload 为 MiniSearch 序列化后的 JSON。 */
export const SearchCacheRecordSchema = z.object({
  projectId: idSchema,
  revision: z.number().int().nonnegative(),
  docCount: z.number().int().nonnegative(),
  payload: z.string(),
  updatedAt: isoDateSchema
})
export type SearchCacheRecord = z.infer<typeof SearchCacheRecordSchema>
