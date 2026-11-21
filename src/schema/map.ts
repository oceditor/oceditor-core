import { z } from 'zod'
import { AuditFields, EntityRefSchema, idSchema } from './common'

export const MarkerSchema = z.object({
  id: idSchema,
  entityRef: EntityRefSchema.optional(),
  label: z.string(),
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  icon: z.string(),
  color: z.string(),
  notes: z.string()
})
export type Marker = z.infer<typeof MarkerSchema>

/**
 * 程序化地形参数。持久化时只保存种子与算法参数，渲染结果由算法确定性生成，
 * 因此不需要保存整张地形图片。
 */
export const TerrainSchema = z.object({
  algorithm: z.string().default('fbm-v1'),
  seed: z.number().int().min(0).max(0xffffffff),
  scale: z.number().min(0.5).max(16),
  octaves: z.number().int().min(1).max(8),
  persistence: z.number().min(0).max(1),
  lacunarity: z.number().min(1).max(4),
  waterLevel: z.number().min(0).max(1),
  ridge: z.number().min(0).max(1),
  lightAngle: z.number().min(0).max(360),
  lightStrength: z.number().min(0).max(1),
  palette: z.string().default('temperate')
})
export type Terrain = z.infer<typeof TerrainSchema>

export const MapSchema = z.object({
  id: idSchema,
  name: z.string().min(1),
  imageAssetId: idSchema.optional(),
  /** 程序化地形；与 imageAssetId 二选一，存在时优先渲染地形。 */
  terrain: TerrainSchema.optional(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  markers: z.array(MarkerSchema),
  deletedAt: z.string().optional(),
  ...AuditFields
})
export type MapDoc = z.infer<typeof MapSchema>
