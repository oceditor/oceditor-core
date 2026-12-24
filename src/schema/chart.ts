import { z } from 'zod'
import { AuditFields, EntityStatusSchema, idSchema } from './common'

export const CHART_MIN_DIMENSIONS = 3
export const CHART_MAX_DIMENSIONS = 64

export const ChartDimensionSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  max: z.number().positive().finite(),
  color: z.string().optional(),
  description: z.string().optional(),
  order: z.number().int()
})
export type ChartDimension = z.infer<typeof ChartDimensionSchema>

export const ChartStyleSchema = z.object({
  shape: z.enum(['polygon', 'circle']).optional(),
  levels: z.number().int().min(1).max(10).optional(),
  showValues: z.boolean().optional(),
  showScale: z.boolean().optional(),
  fillOpacity: z.number().min(0).max(1).optional(),
  color: z.string().optional()
})
export type ChartStyle = z.infer<typeof ChartStyleSchema>

export const ChartTemplateSchema = z.object({
  id: idSchema,
  title: z.string().min(1),
  description: z.string(),
  dimensions: z
    .array(ChartDimensionSchema)
    .min(CHART_MIN_DIMENSIONS)
    .max(CHART_MAX_DIMENSIONS)
    .refine(
      (items) => new Set(items.map((item) => item.id)).size === items.length,
      '图表维度 id 必须唯一'
    ),
  style: ChartStyleSchema.optional(),
  tags: z.array(z.string()),
  status: EntityStatusSchema,
  deletedAt: z.string().optional(),
  ...AuditFields
})
export type ChartTemplate = z.infer<typeof ChartTemplateSchema>

export const ChartTargetKindSchema = z.enum([
  'character',
  'worldEntry',
  'document',
  'currency',
  'event',
  'map'
])
export type ChartTargetKind = z.infer<typeof ChartTargetKindSchema>

export const ChartTargetSchema = z.object({
  kind: ChartTargetKindSchema,
  id: idSchema
})
export type ChartTarget = z.infer<typeof ChartTargetSchema>

export const ChartEntrySchema = z.object({
  id: idSchema,
  title: z.string().min(1),
  templateId: idSchema.optional(),
  dimensions: z.array(ChartDimensionSchema).default([]),
  values: z.record(z.string(), z.number().finite()).default({}),
  target: ChartTargetSchema.optional(),
  note: z.string(),
  tags: z.array(z.string()),
  status: EntityStatusSchema,
  deletedAt: z.string().optional(),
  ...AuditFields
})
export type ChartEntry = z.infer<typeof ChartEntrySchema>
