import { z } from 'zod'
import {
  CharacterSchema,
  ChartEntrySchema,
  ChartTemplateSchema,
  CurrencySchema,
  DocumentSchema,
  EntityKindSchema,
  MapSchema,
  RelationSchema,
  SettingsSchema,
  TimelineEventSchema,
  WorkNodeSchema,
  WorkSchema,
  WorldEntrySchema,
  type EntityKind
} from '../schema'
import type { CommitBatch, Entity, EntityPut } from '../store/types'

/** commit.before 钩子的载荷版本；与 mod-abi 事件 kind=2 一起使用。 */
export const COMMIT_HOOK_VERSION = 1

const ENTITY_SCHEMAS: Record<EntityKind, z.ZodType<Entity>> = {
  character: CharacterSchema as unknown as z.ZodType<Entity>,
  worldEntry: WorldEntrySchema as unknown as z.ZodType<Entity>,
  relation: RelationSchema as unknown as z.ZodType<Entity>,
  event: TimelineEventSchema as unknown as z.ZodType<Entity>,
  map: MapSchema as unknown as z.ZodType<Entity>,
  document: DocumentSchema as unknown as z.ZodType<Entity>,
  work: WorkSchema as unknown as z.ZodType<Entity>,
  workNode: WorkNodeSchema as unknown as z.ZodType<Entity>,
  currency: CurrencySchema as unknown as z.ZodType<Entity>,
  chartTemplate: ChartTemplateSchema as unknown as z.ZodType<Entity>,
  chart: ChartEntrySchema as unknown as z.ZodType<Entity>
}

const EntityPutSchema = z
  .object({
    kind: EntityKindSchema,
    entity: z.record(z.unknown())
  })
  .strict()

const EntityDeleteSchema = z
  .object({
    kind: EntityKindSchema,
    id: z.string().min(1)
  })
  .strict()

const ProjectPatchSchema = z
  .object({
    name: z.string().min(1).max(120).optional(),
    description: z.string().max(2000).optional(),
    coverAssetId: z.string().min(1).nullable().optional()
  })
  .strict()

/**
 * 钩子返回的补丁：只允许追加/覆盖实体与设置，或中止本次提交。
 * 返回空结果（0 字节）表示不做任何修改。
 */
export const CommitHookPatchSchema = z
  .object({
    v: z.literal(COMMIT_HOOK_VERSION),
    puts: z.array(EntityPutSchema).max(256).optional(),
    deletes: z.array(EntityDeleteSchema).max(256).optional(),
    settings: SettingsSchema.partial().optional(),
    project: ProjectPatchSchema.optional(),
    abort: z.boolean().optional(),
    reason: z.string().max(200).optional()
  })
  .strict()

export type CommitHookPatch = z.infer<typeof CommitHookPatchSchema>

export interface CommitHookOutcome {
  batch: CommitBatch
  aborted: boolean
  reason?: string
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()

/** 宿主 → guest 的事件体（JSON，UTF-8）；帧头由宿主按 mod-abi 追加。 */
export function buildCommitHookBody(batch: CommitBatch, projectId: string): Uint8Array {
  return encoder.encode(
    JSON.stringify({
      v: COMMIT_HOOK_VERSION,
      event: 'commit.before',
      projectId,
      baseRevision: batch.baseRevision,
      puts: batch.puts,
      deletes: batch.deletes,
      ...(batch.settings ? { settings: batch.settings } : {}),
      ...(batch.project ? { project: batch.project } : {})
    })
  )
}

/** 解析并校验 guest 返回的补丁；非法或空结果返回 null（视为不改写）。 */
export function parseCommitHookPatch(bytes: Uint8Array): CommitHookPatch | null {
  if (bytes.byteLength === 0) return null
  let json: unknown
  try {
    json = JSON.parse(decoder.decode(bytes))
  } catch {
    return null
  }
  const result = CommitHookPatchSchema.safeParse(json)
  return result.success ? result.data : null
}

function validatedHookPuts(extra: NonNullable<CommitHookPatch['puts']>): EntityPut[] {
  const puts: EntityPut[] = []
  for (const put of extra) {
    const parsed = ENTITY_SCHEMAS[put.kind].safeParse(put.entity)
    if (parsed.success) puts.push({ kind: put.kind, entity: parsed.data })
  }
  return puts
}

function mergePuts(base: EntityPut[], extra: EntityPut[]): EntityPut[] {
  if (extra.length === 0) return base
  const merged = new Map(base.map((put) => [`${put.kind}:${put.entity.id}`, put] as const))
  for (const put of extra) merged.set(`${put.kind}:${put.entity.id}`, put)
  return [...merged.values()]
}

function mergeDeletes(base: CommitBatch['deletes'], extra: CommitBatch['deletes']): CommitBatch['deletes'] {
  if (extra.length === 0) return base
  const seen = new Set(base.map((item) => `${item.kind}:${item.id}`))
  const merged = [...base]
  for (const item of extra) {
    const key = `${item.kind}:${item.id}`
    if (seen.has(key)) continue
    seen.add(key)
    merged.push(item)
  }
  return merged
}

/**
 * 把钩子补丁合并进提交批次：补丁优先级高于原批次；
 * 被钩子删除的实体不会再出现在 puts 里，保证语义不冲突。
 */
export function applyCommitHookPatch(
  batch: CommitBatch,
  patch: CommitHookPatch | null
): CommitHookOutcome {
  if (!patch) return { batch, aborted: false }
  if (patch.abort) return { batch, aborted: true, ...(patch.reason ? { reason: patch.reason } : {}) }

  const deletes = mergeDeletes(batch.deletes, patch.deletes ?? [])
  const deleted = new Set(deletes.map((item) => `${item.kind}:${item.id}`))
  const puts = mergePuts(batch.puts, validatedHookPuts(patch.puts ?? [])).filter(
    (put) => !deleted.has(`${put.kind}:${put.entity.id}`)
  )
  return {
    batch: {
      ...batch,
      puts,
      deletes,
      ...(patch.settings ? { settings: { ...(batch.settings ?? {}), ...patch.settings } } : {}),
      ...(patch.project ? { project: { ...(batch.project ?? {}), ...patch.project } } : {})
    },
    aborted: false
  }
}
