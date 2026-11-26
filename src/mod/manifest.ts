import { z } from 'zod'
import { EntityKindSchema } from '../schema/common'

/** 模组包与清单的强约束；任何一项不满足都不得安装。 */
export const MOD_ID_PATTERN = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/
export const SEMVER_PATTERN = /^\d+\.\d+\.\d+$/
export const SHA256_PATTERN = /^[a-f0-9]{64}$/

export const CapabilityNameSchema = z.enum([
  'repoRead',
  'repoWrite',
  'entity',
  'hooks',
  'search',
  'assets',
  'export',
  'ui',
  'theme',
  'storage',
  'notify',
  'modData'
])
export type CapabilityName = z.infer<typeof CapabilityNameSchema>

/** 模组自有 SQL：mode=commit 随工程提交，mode=self 自行管理事务。 */
export const ModSqlConfigSchema = z
  .object({
    mode: z.enum(['commit', 'self']).default('self'),
    tables: z.array(z.string().regex(/^[a-z][a-z0-9_]{0,40}$/)).max(32).default([]),
    quotaBytes: z.number().int().positive().max(64 * 1024 * 1024).optional()
  })
  .strict()
export type ModSqlConfig = z.infer<typeof ModSqlConfigSchema>

export const ModDataSchema = z
  .object({
    sql: ModSqlConfigSchema.optional()
  })
  .strict()
export type ModData = z.infer<typeof ModDataSchema>

/** 声明式标签页：view type 是封闭枚举，由各宿主映射到原生控件。 */
export const ModViewSchema = z
  .object({
    type: z.enum(['list', 'detail', 'form', 'table', 'markdown']),
    source: z
      .object({
        kind: z.literal('entity'),
        entityKind: EntityKindSchema
      })
      .optional(),
    fields: z.array(z.string().min(1).max(64)).max(32).default([])
  })
  .strict()

export const ModTabSchema = z
  .object({
    id: z.string().regex(MOD_ID_PATTERN),
    titleKey: z.string().min(1).max(120),
    icon: z.string().min(1).max(32),
    placement: z.enum(['project', 'global']).default('project'),
    view: ModViewSchema
  })
  .strict()
export type ModTab = z.infer<typeof ModTabSchema>

export const ModCommandSchema = z
  .object({
    id: z.string().regex(MOD_ID_PATTERN),
    titleKey: z.string().min(1).max(120),
    action: z.object({ type: z.literal('call'), name: z.string().min(1).max(64) }).strict()
  })
  .strict()
export type ModCommand = z.infer<typeof ModCommandSchema>

export const ModUiSchema = z
  .object({
    tabs: z.array(ModTabSchema).max(16).default([]),
    commands: z.array(ModCommandSchema).max(64).default([])
  })
  .passthrough()
export type ModUi = z.infer<typeof ModUiSchema>

export const ModManifestSchema = z
  .object({
    schemaVersion: z.literal(1),
    id: z.string().regex(MOD_ID_PATTERN, '模组 ID 必须是小写点分标识'),
    name: z.string().min(1).max(80),
    version: z.string().regex(SEMVER_PATTERN, '版本必须是 x.y.z'),
    publisher: z.string().min(1).max(80),
    minHost: z.string().regex(SEMVER_PATTERN),
    abiMajor: z.literal(1),
    capabilities: z.array(CapabilityNameSchema).max(16).default([]),
    entry: z
      .object({
        wasm: z.string().min(1).max(200),
        sha256: z.string().regex(SHA256_PATTERN)
      })
      .strict(),
    locales: z.array(z.string().min(2).max(20)).max(32).default([]),
    data: ModDataSchema.optional(),
    signature: z.string().min(1).max(512).optional()
  })
  .passthrough()
export type ModManifest = z.infer<typeof ModManifestSchema>

/** 主题只允许覆盖语义 token，不能注入任意样式。 */
export const ModThemeSchema = z.record(z.string(), z.string().max(64))
export type ModTheme = z.infer<typeof ModThemeSchema>
