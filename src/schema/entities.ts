import { z } from 'zod'
import {
  AuditFields,
  EntityRefSchema,
  EntityStatusSchema,
  RichDocSchema,
  fieldsSchema,
  idSchema
} from './common'

export const CharacterSchema = z.object({
  id: idSchema,
  name: z.string().min(1),
  aliases: z.array(z.string()),
  avatarAssetId: idSchema.optional(),
  colorKey: z.string().optional(),
  tagline: z.string(),
  summary: z.string(),
  fields: fieldsSchema,
  bio: RichDocSchema,
  bioText: z.string(),
  gallery: z.array(idSchema),
  tags: z.array(z.string()),
  status: EntityStatusSchema,
  deletedAt: z.string().optional(),
  ...AuditFields
})
export type Character = z.infer<typeof CharacterSchema>

export const WorldEntrySchema = z.object({
  id: idSchema,
  categoryId: idSchema,
  title: z.string().min(1),
  aliases: z.array(z.string()),
  summary: z.string(),
  body: RichDocSchema,
  bodyText: z.string(),
  fields: fieldsSchema,
  parentId: idSchema.optional(),
  tags: z.array(z.string()),
  colorKey: z.string().optional(),
  status: EntityStatusSchema,
  linkedEntityRefs: z.array(EntityRefSchema),
  deletedAt: z.string().optional(),
  ...AuditFields
})
export type WorldEntry = z.infer<typeof WorldEntrySchema>
