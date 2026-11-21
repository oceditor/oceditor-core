import { z } from 'zod'
import { AuditFields, EntityRefSchema, idSchema } from './common'

export const RelationSchema = z.object({
  id: idSchema,
  from: EntityRefSchema,
  to: EntityRefSchema,
  typeId: idSchema,
  label: z.string().optional(),
  directed: z.boolean(),
  notes: z.string(),
  strength: z.number().int().min(1).max(5).optional(),
  tags: z.array(z.string()),
  deletedAt: z.string().optional(),
  ...AuditFields
})
export type Relation = z.infer<typeof RelationSchema>
