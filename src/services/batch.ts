import type { EntityKind, EntityStatus, Project } from '../schema'
import { ENTITY_KIND_TO_COLLECTION } from '../schema'
import { cascadeRestore, cascadeSoftDelete } from './trash'
import { nowIso } from '../utils/id'

export type BatchOp =
  | { type: 'setStatus'; status: EntityStatus }
  | { type: 'addTags'; tags: string[] }
  | { type: 'removeTags'; tags: string[] }
  | { type: 'setCategory'; categoryId: string }
  | { type: 'softDelete' }
  | { type: 'restore' }
  | { type: 'purge' }

export interface BatchResult {
  project: Project
  changed: number
}

type MutableEntity = {
  id: string
  deletedAt?: string
  tags?: string[]
  status?: string
  categoryId?: string
}

function collectionEntities(project: Project, kind: EntityKind): MutableEntity[] {
  return project.entities[ENTITY_KIND_TO_COLLECTION[kind]] as unknown as MutableEntity[]
}

/**
 * 批量修改实体。删除/恢复复用级联逻辑，其余操作直接在克隆工程上修改。
 * 返回新工程与实际变更数量，调用方负责一次性入队提交。
 */
export function applyBatch(
  project: Project,
  kind: EntityKind,
  ids: string[],
  op: BatchOp,
  at: string = nowIso()
): BatchResult {
  if (ids.length === 0) return { project, changed: 0 }
  const idSet = new Set(ids)

  if (op.type === 'softDelete' || op.type === 'restore') {
    let current = project
    let changed = 0
    for (const id of ids) {
      const next = op.type === 'softDelete' ? cascadeSoftDelete(current, kind, id, at) : cascadeRestore(current, kind, id)
      if (next !== current) changed += 1
      current = next
    }
    if (changed === 0) return { project, changed: 0 }
    return { project: { ...current, updatedAt: at }, changed }
  }

  const collection = ENTITY_KIND_TO_COLLECTION[kind]
  const sourceList = collectionEntities(project, kind)

  if (op.type === 'purge') {
    const kept = sourceList.filter((entity) => !idSet.has(entity.id))
    const changed = sourceList.length - kept.length
    if (changed === 0) return { project, changed: 0 }
    let entities: Project['entities'] = { ...project.entities, [collection]: kept as never }
    if (kind === 'character' || kind === 'worldEntry') {
      entities = {
        ...entities,
        relations: entities.relations.filter(
          (relation) =>
            !(
              (relation.from.kind === kind && idSet.has(relation.from.id)) ||
              (relation.to.kind === kind && idSet.has(relation.to.id))
            )
        )
      }
    }
    const next: Project = {
      ...project,
      entities,
      revision: project.revision + 1,
      updatedAt: at
    }
    return { project: next, changed }
  }

  const nextList = sourceList.slice()
  let changed = 0
  for (let index = 0; index < nextList.length; index += 1) {
    const entity = nextList[index]!
    if (!idSet.has(entity.id)) continue
    if (op.type === 'setStatus') {
      if (!('status' in entity)) continue
      nextList[index] = { ...entity, status: op.status }
      changed += 1
    } else if (op.type === 'addTags' || op.type === 'removeTags') {
      if (!Array.isArray(entity.tags)) continue
      if (op.type === 'addTags') {
        const merged = new Set([...entity.tags, ...op.tags.filter(Boolean)])
        nextList[index] = { ...entity, tags: Array.from(merged) }
      } else {
        const removing = new Set(op.tags)
        nextList[index] = { ...entity, tags: entity.tags.filter((tag) => !removing.has(tag)) }
      }
      changed += 1
    } else if (op.type === 'setCategory') {
      if (kind !== 'worldEntry') continue
      nextList[index] = { ...entity, categoryId: op.categoryId }
      changed += 1
    }
  }

  if (changed === 0) return { project, changed: 0 }
  const next: Project = {
    ...project,
    entities: { ...project.entities, [collection]: nextList as never },
    revision: project.revision + 1,
    updatedAt: at
  }
  return { project: next, changed }
}

/** 供回收站使用的批量恢复/彻底删除（跨类型）。 */
export function applyTrashBatch(
  project: Project,
  items: Array<{ kind: EntityKind; id: string }>,
  op: 'restore' | 'purge',
  at: string = nowIso()
): BatchResult {
  const byKind = new Map<EntityKind, string[]>()
  for (const item of items) {
    const list = byKind.get(item.kind) ?? []
    list.push(item.id)
    byKind.set(item.kind, list)
  }
  let current = project
  let changed = 0
  for (const [kind, ids] of byKind) {
    const result = applyBatch(current, kind, ids, op === 'restore' ? { type: 'restore' } : { type: 'purge' }, at)
    current = result.project
    changed += result.changed
  }
  return { project: current, changed }
}
