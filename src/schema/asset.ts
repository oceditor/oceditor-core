import { z } from 'zod'
import { idSchema, isoDateSchema } from './common'

export const AssetMetaSchema = z.object({
  id: idSchema,
  projectId: idSchema,
  name: z.string().min(1),
  mime: z.string().min(1),
  size: z.number().int().nonnegative(),
  sha256: z.string().min(16),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  createdAt: isoDateSchema
})
export type AssetMeta = z.infer<typeof AssetMetaSchema>

export const SnapshotKindSchema = z.enum([
  'auto',
  'manual',
  'pre-restore',
  'pre-migrate',
  'branch-base'
])
export type SnapshotKind = z.infer<typeof SnapshotKindSchema>

export const SnapshotMetaSchema = z.object({
  id: idSchema,
  projectId: idSchema,
  kind: SnapshotKindSchema,
  label: z.string().optional(),
  createdAt: isoDateSchema,
  revision: z.number().int().nonnegative(),
  sizeBytes: z.number().int().nonnegative(),
  entityCount: z.number().int().nonnegative(),
  assetHashes: z.array(z.string())
})
export type SnapshotMeta = z.infer<typeof SnapshotMetaSchema>
