import { z } from 'zod'
import { AuditFields, EntityRefSchema, RichDocSchema, idSchema } from './common'

export const eventDateSchema = z.object({
  eraId: idSchema.optional(),
  year: z.number().int(),
  month: z.number().int().min(1).max(12).optional(),
  day: z.number().int().min(1).max(31).optional(),
  display: z.string().optional(),
  precision: z.enum(['year', 'month', 'day'])
})
export type EventDate = z.infer<typeof eventDateSchema>

export const TimelineEventSchema = z.object({
  id: idSchema,
  title: z.string().min(1),
  date: eventDateSchema,
  description: RichDocSchema,
  descriptionText: z.string(),
  entityRefs: z.array(EntityRefSchema),
  importance: z.number().int().min(1).max(3),
  tags: z.array(z.string()),
  deletedAt: z.string().optional(),
  ...AuditFields
})
export type TimelineEvent = z.infer<typeof TimelineEventSchema>
