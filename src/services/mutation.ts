import type { EntityKind, Project } from '../schema'
import { ENTITY_KIND_TO_COLLECTION } from '../schema'
import type { CommitBatch } from '../store/types'
import { nowIso } from '../utils/id'

type MutableEntity = { id: string; revision: number; updatedAt: string }

function collectionOf(project: Project, kind: EntityKind): MutableEntity[] {
  const key = ENTITY_KIND_TO_COLLECTION[kind]
  return project.entities[key] as unknown as MutableEntity[]
}

/** 纯函数式提交：返回新工程对象，不修改入参。 */
export function applyCommit(project: Project, batch: CommitBatch, committedAt: string = nowIso()): Project {
  const next = structuredClone(project)
  const revision = project.revision + 1

  for (const put of batch.puts) {
    const list = collectionOf(next, put.kind)
    const entity = put.entity as unknown as MutableEntity
    entity.revision = revision
    entity.updatedAt = committedAt
    const index = list.findIndex((item) => item.id === entity.id)
    if (index >= 0) list[index] = entity
    else list.push(entity)
  }

  for (const del of batch.deletes) {
    const list = collectionOf(next, del.kind)
    const index = list.findIndex((item) => item.id === del.id)
    if (index >= 0) list.splice(index, 1)
  }

  if (batch.settings) {
    next.settings = { ...next.settings, ...batch.settings }
  }

  if (batch.project) {
    const patch = batch.project
    if (typeof patch.name === 'string' && patch.name.trim()) next.name = patch.name.trim()
    if (typeof patch.description === 'string') next.description = patch.description
    if (patch.coverAssetId === null) delete next.coverAssetId
    else if (typeof patch.coverAssetId === 'string') next.coverAssetId = patch.coverAssetId
  }

  next.revision = revision
  next.updatedAt = committedAt
  return next
}

export function countEntities(project: Project): number {
  const entities = project.entities
  return (
    entities.characters.length +
    entities.worldEntries.length +
    entities.relations.length +
    entities.events.length +
    entities.maps.length +
    entities.documents.length +
    (entities.currencies?.length ?? 0) +
    (entities.chartTemplates?.length ?? 0) +
    (entities.charts?.length ?? 0)
  )
}

export type SoftDeletable = { deletedAt?: string }

export function isDeleted(entity: SoftDeletable | null | undefined): boolean {
  return Boolean(entity?.deletedAt)
}

/** 回收站：返回过滤掉软删除项的列表（不改变入参）。 */
export function liveList<T extends SoftDeletable>(list: T[]): T[] {
  return list.filter((item) => !isDeleted(item))
}

export function markDeleted<T extends SoftDeletable>(entity: T, at: string = nowIso()): T {
  return { ...entity, deletedAt: at }
}

export function restoreDeleted<T extends SoftDeletable>(entity: T): T {
  const next = { ...entity }
  delete next.deletedAt
  return next
}

export function countLiveEntities(project: Project): number {
  const { entities } = project
  return (
    liveList(entities.characters).length +
    liveList(entities.worldEntries).length +
    liveList(entities.relations).length +
    liveList(entities.events).length +
    liveList(entities.maps).length +
    liveList(entities.documents).length +
    liveList(entities.currencies ?? []).length +
    liveList(entities.chartTemplates ?? []).length +
    liveList(entities.charts ?? []).length
  )
}

/** 合并同一实体的多次编辑，保持稳定顺序，便于自动保存去抖。 */
export function mergeBatches(baseRevision: number, batches: CommitBatch[]): CommitBatch {
  const puts = new Map<string, CommitBatch['puts'][number]>()
  const deletes = new Map<string, CommitBatch['deletes'][number]>()
  for (const batch of batches) {
    for (const put of batch.puts) {
      const key = `${put.kind}:${put.entity.id}`
      puts.set(key, put)
      deletes.delete(key)
    }
    for (const del of batch.deletes) {
      const key = `${del.kind}:${del.id}`
      deletes.set(key, del)
      puts.delete(key)
    }
  }
  return {
    baseRevision,
    puts: Array.from(puts.values()),
    deletes: Array.from(deletes.values())
  }
}
