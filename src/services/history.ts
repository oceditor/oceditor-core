import type {
  CommitRecord,
  CommitSource,
  CommitSummary,
  EntityChangeRecord,
  FieldChange,
  Project,
  Settings,
  Terrain
} from '../schema'
import { ENTITY_KIND_TO_COLLECTION } from '../schema'
import type { CommitBatch, Entity } from '../store/types'
import { terrainSummary } from '../terrain/params'
import { newId } from '../utils/id'

/** 每个工程保留的推送记录条数。 */
export const HISTORY_LIMIT = 300
/** 单次提交最多保留的变化条数。 */
export const HISTORY_MAX_CHANGES = 500
/** 单个字段展示值最多保留的字符数。 */
export const HISTORY_MAX_FIELD_CHARS = 200
/** 单次提交 changes 序列化后的体积上限（256KB）。 */
export const HISTORY_MAX_BYTES = 256 * 1024

const ENTITY_KINDS = Object.keys(ENTITY_KIND_TO_COLLECTION) as Array<keyof typeof ENTITY_KIND_TO_COLLECTION>

const SCALAR_FIELDS: Record<keyof typeof ENTITY_KIND_TO_COLLECTION, string[]> = {
  character: ['name', 'tagline', 'summary', 'aliases', 'tags', 'status', 'colorKey', 'avatarAssetId', 'gallery'],
  worldEntry: [
    'title',
    'summary',
    'aliases',
    'tags',
    'categoryId',
    'parentId',
    'status',
    'colorKey',
    'linkedEntityRefs'
  ],
  relation: ['from', 'to', 'typeId', 'label', 'directed', 'notes', 'strength', 'tags'],
  event: ['title', 'date', 'importance', 'tags', 'entityRefs'],
  map: ['name', 'imageAssetId', 'width', 'height', 'markers'],
  document: ['title', 'parentId', 'order', 'status', 'tags', 'entityRefs', 'summary'],
  work: ['kind', 'title', 'description', 'icon', 'color', 'order', 'status', 'articleKind', 'views', 'defaultViewId'],
  workNode: ['workId', 'nodeType', 'targetKind', 'targetId', 'parentId', 'order', 'title', 'description', 'icon', 'color'],
  currency: ['title', 'code', 'symbol', 'description', 'anchors', 'customRates', 'tags', 'status'],
  chartTemplate: ['title', 'description', 'dimensions', 'style', 'tags', 'status'],
  chart: ['title', 'templateId', 'dimensions', 'target', 'values', 'note', 'tags', 'status']
}

/** 富文本正文只记录字数变化，避免历史表膨胀。 */
const TEXT_FIELDS: Record<keyof typeof ENTITY_KIND_TO_COLLECTION, string[]> = {
  character: ['bioText'],
  worldEntry: ['bodyText'],
  relation: [],
  event: ['descriptionText'],
  map: [],
  document: ['contentText'],
  work: [],
  workNode: [],
  currency: ['bodyText'],
  chartTemplate: [],
  chart: []
}

type UnknownRecord = Record<string, unknown>

function displayValue(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number') return String(value)
  if (typeof value === 'boolean') return value ? '是' : '否'
  if (Array.isArray(value)) {
    return value
      .map((item) => (typeof item === 'object' && item !== null ? JSON.stringify(item) : displayValue(item)))
      .join('、')
  }
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

function cap(value: string): { value: string; truncated: boolean } {
  if (value.length <= HISTORY_MAX_FIELD_CHARS) return { value, truncated: false }
  return { value: `${value.slice(0, HISTORY_MAX_FIELD_CHARS)}…`, truncated: true }
}

function makeField(path: string, before: unknown, after: unknown): FieldChange | undefined {
  const left = displayValue(before)
  const right = displayValue(after)
  if (left === right) return undefined
  const cappedLeft = cap(left)
  const cappedRight = cap(right)
  return {
    path,
    before: cappedLeft.value,
    after: cappedRight.value,
    ...(cappedLeft.truncated || cappedRight.truncated ? { truncated: true } : {})
  }
}

/** 实体在界面上的显示名。 */
export function entityLabel(kind: keyof typeof ENTITY_KIND_TO_COLLECTION, entity: Entity): string {
  const record = entity as unknown as UnknownRecord
  const candidate = record.name ?? record.title ?? record.label
  if (typeof candidate === 'string' && candidate.trim()) return candidate
  if (kind === 'relation') return '关系'
  return entity.id
}

function fieldPath(id: string, settings?: Settings): string {
  const def = settings?.fieldDefs.find((item) => item.id === id)
  return `fields.${def?.label ?? id}`
}

function compareEntities(
  kind: keyof typeof ENTITY_KIND_TO_COLLECTION,
  before: Entity,
  after: Entity,
  settings?: Settings
): FieldChange[] {
  const fields: FieldChange[] = []
  const left = before as unknown as UnknownRecord
  const right = after as unknown as UnknownRecord

  for (const key of SCALAR_FIELDS[kind]) {
    const change = makeField(key, left[key], right[key])
    if (change) fields.push(change)
  }

  // 地形参数较多，历史里用可读摘要而不是完整 JSON。
  if (kind === 'map') {
    const change = makeField(
      'terrain',
      terrainSummary(left.terrain as Terrain | undefined),
      terrainSummary(right.terrain as Terrain | undefined)
    )
    if (change) fields.push(change)
  }

  for (const key of TEXT_FIELDS[kind]) {
    const beforeText = typeof left[key] === 'string' ? (left[key] as string) : ''
    const afterText = typeof right[key] === 'string' ? (right[key] as string) : ''
    if (beforeText.length === afterText.length) continue
    fields.push({ path: key, before: `共 ${beforeText.length} 字`, after: `共 ${afterText.length} 字` })
  }

  const beforeFields = (left.fields ?? {}) as Record<string, { value?: unknown }>
  const afterFields = (right.fields ?? {}) as Record<string, { value?: unknown }>
  const fieldIds = new Set([...Object.keys(beforeFields), ...Object.keys(afterFields)])
  for (const id of fieldIds) {
    const change = makeField(fieldPath(id, settings), beforeFields[id]?.value, afterFields[id]?.value)
    if (change) fields.push(change)
  }
  return fields
}

/** 生成单个实体的变化记录；无实质变化时返回 undefined。 */
export function diffEntity(
  kind: keyof typeof ENTITY_KIND_TO_COLLECTION,
  before: Entity | undefined,
  after: Entity | undefined,
  settings?: Settings
): EntityChangeRecord | undefined {
  if (!before && !after) return undefined
  if (!before && after) {
    return {
      kind,
      id: after.id,
      label: entityLabel(kind, after),
      action: 'added',
      fields: describeEntity(kind, after, settings)
    }
  }
  if (before && !after) {
    return { kind, id: before.id, label: entityLabel(kind, before), action: 'removed' }
  }
  const fields = compareEntities(kind, before as Entity, after as Entity, settings)
  if (fields.length === 0) return undefined
  return { kind, id: (after as Entity).id, label: entityLabel(kind, after as Entity), action: 'modified', fields }
}

/** 新增实体的说明字段：只保留可读的少量信息，避免新增记录过长。 */
function describeEntity(
  kind: keyof typeof ENTITY_KIND_TO_COLLECTION,
  entity: Entity,
  settings?: Settings
): FieldChange[] {
  const record = entity as unknown as UnknownRecord
  const fields: FieldChange[] = []
  for (const key of ['name', 'title', 'summary', 'status', 'tags']) {
    if (record[key] === undefined) continue
    const change = makeField(key, '', record[key])
    if (change) fields.push(change)
  }
  const fieldEntries = (record.fields ?? {}) as Record<string, { value?: unknown }>
  for (const [id, entry] of Object.entries(fieldEntries)) {
    const change = makeField(fieldPath(id, settings), '', entry.value)
    if (change) fields.push(change)
  }
  return fields
}

function countChanges(changes: EntityChangeRecord[]): CommitSummary {
  const summary: CommitSummary = {
    added: 0,
    removed: 0,
    modified: 0,
    byKind: {}
  }
  for (const change of changes) {
    summary[change.action] += 1
    const bucket = (summary.byKind[change.kind] ??= { added: 0, removed: 0, modified: 0 })
    bucket[change.action] += 1
  }
  return summary
}

function arrayDiff(path: string, before: Array<{ id: string; name?: string; label?: string }> = [], after: Array<{ id: string; name?: string; label?: string }> = []): FieldChange | undefined {
  const beforeIds = new Set(before.map((item) => item.id))
  const afterIds = new Set(after.map((item) => item.id))
  const removed = before.filter((item) => !afterIds.has(item.id))
  const added = after.filter((item) => !beforeIds.has(item.id))
  if (removed.length === 0 && added.length === 0) return undefined
  const parts: string[] = []
  if (added.length) parts.push(`+${added.length}`)
  if (removed.length) parts.push(`-${removed.length}`)
  return {
    path,
    before: `${before.length} 项`,
    after: `${after.length} 项（${parts.join(' ')}）`
  }
}

/** 工程设置的变化（字段定义/分类/关系类型/纪年/主题）。 */
export function diffSettings(before: Settings, after: Settings): EntityChangeRecord | undefined {
  const fields: FieldChange[] = []
  const locale = makeField('locale', before.locale, after.locale)
  if (locale) fields.push(locale)
  const theme = makeField('theme', before.theme, after.theme)
  if (theme) fields.push(theme)
  for (const key of ['fieldDefs', 'categories', 'relationTypes', 'eras'] as const) {
    const change = arrayDiff(key, before[key], after[key])
    if (change) fields.push(change)
  }
  if (fields.length === 0) return undefined
  return { kind: 'settings', id: 'settings', label: '工程设置', action: 'modified', fields }
}

/** 工程元信息（名称/简介/封面）的变化。 */
export function diffProjectMeta(before: Project, after: Project): EntityChangeRecord | undefined {
  const fields: FieldChange[] = []
  for (const key of ['name', 'description', 'coverAssetId']) {
    const change = makeField(key, (before as unknown as UnknownRecord)[key], (after as unknown as UnknownRecord)[key])
    if (change) fields.push(change)
  }
  if (fields.length === 0) return undefined
  return { kind: 'meta', id: after.id, label: '工程信息', action: 'modified', fields }
}

function collectionOf(project: Project, kind: keyof typeof ENTITY_KIND_TO_COLLECTION): Entity[] {
  return project.entities[ENTITY_KIND_TO_COLLECTION[kind]] as unknown as Entity[]
}

/** 全量对比两个工程快照，用于回滚等「一次性整体替换」的场景。 */
export function diffProject(before: Project, after: Project, settings?: Settings): EntityChangeRecord[] {
  const changes: EntityChangeRecord[] = []
  for (const kind of ENTITY_KINDS) {
    const afterMap = new Map(collectionOf(after, kind).map((entity) => [entity.id, entity]))
    const beforeMap = new Map(collectionOf(before, kind).map((entity) => [entity.id, entity]))
    for (const [id, entity] of afterMap) {
      const record = diffEntity(kind, beforeMap.get(id), entity, settings)
      if (record) changes.push(record)
    }
    for (const [id, entity] of beforeMap) {
      if (afterMap.has(id)) continue
      changes.push({ kind, id, label: entityLabel(kind, entity), action: 'removed' })
    }
  }
  const settingsChange = diffSettings(before.settings, after.settings)
  if (settingsChange) changes.push(settingsChange)
  const metaChange = diffProjectMeta(before, after)
  if (metaChange) changes.push(metaChange)
  return changes
}

/** 缺少客户端上报的 changes 时的兜底：只知道 put/delete，无法区分新增与修改。 */
function deriveChanges(batch: CommitBatch): EntityChangeRecord[] {
  const changes: EntityChangeRecord[] = []
  for (const put of batch.puts) {
    changes.push({
      kind: put.kind,
      id: put.entity.id,
      label: entityLabel(put.kind, put.entity),
      action: 'modified'
    })
  }
  for (const del of batch.deletes) {
    changes.push({ kind: del.kind, id: del.id, label: del.id, action: 'removed' })
  }
  if (batch.settings) {
    changes.push({ kind: 'settings', id: 'settings', label: '工程设置', action: 'modified' })
  }
  if (batch.project) {
    changes.push({ kind: 'meta', id: 'meta', label: '工程信息', action: 'modified' })
  }
  return changes
}

export function limitChanges(changes: EntityChangeRecord[]): {
  changes: EntityChangeRecord[]
  truncated: boolean
} {
  let truncated = changes.length > HISTORY_MAX_CHANGES
  let list = truncated ? changes.slice(0, HISTORY_MAX_CHANGES) : changes.slice()
  while (list.length > 1 && JSON.stringify(list).length > HISTORY_MAX_BYTES) {
    list = list.slice(0, Math.max(1, Math.floor(list.length / 2)))
    truncated = true
  }
  return { changes: list, truncated }
}

export interface BuildCommitRecordInput {
  projectId: string
  revision: number
  createdAt: string
  batch: CommitBatch
}

/** 由提交批次生成一条可持久化的推送记录。 */
export function buildCommitRecord(input: BuildCommitRecordInput): CommitRecord {
  const source: CommitSource = input.batch.commit?.source ?? 'local'
  const raw = input.batch.commit?.changes ?? deriveChanges(input.batch)
  const limited = limitChanges(raw)
  const label = input.batch.commit?.label
  return {
    id: newId('cmt'),
    projectId: input.projectId,
    revision: input.revision,
    source,
    ...(label ? { label } : {}),
    createdAt: input.createdAt,
    summary: countChanges(limited.changes),
    changes: limited.changes,
    truncated: limited.truncated
  }
}
