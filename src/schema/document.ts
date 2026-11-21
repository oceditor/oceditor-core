import { z } from 'zod'
import {
  AuditFields,
  EntityRefSchema,
  RichDocSchema,
  documentStatusSchema,
  idSchema
} from './common'

export const DocumentSchema = z.object({
  id: idSchema,
  title: z.string().min(1),
  parentId: idSchema.optional(),
  order: z.number().int(),
  content: RichDocSchema,
  contentText: z.string(),
  wordCount: z.number().int().nonnegative(),
  status: documentStatusSchema,
  tags: z.array(z.string()),
  entityRefs: z.array(EntityRefSchema),
  summary: z.string(),
  deletedAt: z.string().optional(),
  ...AuditFields
})
export type DocumentDoc = z.infer<typeof DocumentSchema>
