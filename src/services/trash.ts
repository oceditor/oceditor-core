import type { EntityKind, Project } from '../schema'
import { ENTITY_KIND_TO_COLLECTION } from '../schema'
import { isDeleted, liveList, markDeleted, restoreDeleted } from './mutation'
import { nowIso } from '../utils/id'

export const DEFAULT_TRASH_RETENTION_DAYS = 30

export function retentionDaysOf(project: Project): number {
  const configured = project.settings.trashRetentionDays
  return typeof configured === 'number' && configured > 0 ? configured : DEFAULT_TRASH_RETENTION_DAYS
}

export interface TrashItem {
  kind: EntityKind
  id: string
  label: string
  deletedAt: string
  detail?: string
}

const KIND_LABELS: Record<EntityKind, string> = {
  character: '角色',
  worldEntry: '条目',
  relation: '关系',
  event: '事件',
  map: '地图',
  document: '文档',
  work: '作品',
  workNode: '目录节点',
  currency: '货币',
  chartTemplate: '五维图模板',
  chart: '五维图'
}

export function trashEntityLabel(entity: { name?: string; title?: string }): string {
  return entity.name ?? entity.title ?? '未命名'
}

/** 汇总工程内所有软删除实体，按删除时间倒序。 */
export function listTrashed(project: Project): TrashItem[] {
  const items: TrashItem[] = []
  for (const [kind, collection] of Object.entries(ENTITY_KIND_TO_COLLECTION) as Array<
    [EntityKind, keyof Project['entities']]
  >) {
    for (const entity of project.entities[collection] as Array<{
      id: string
      name?: string
      title?: string
      deletedAt?: string
      tags?: string[]
    }>) {
      if (!isDeleted(entity)) continue
      const tags = entity.tags?.filter(Boolean).join('、')
      items.push({
        kind,
        id: entity.id,
        label: trashEntityLabel(entity),
        deletedAt: entity.deletedAt!,
        ...(tags ? { detail: tags } : {})
      })
    }
  }
  return items.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt))
}

/** 超过保留天数的回收站条目（用于自动清理提示）。 */
export function purgeCandidates(
  project: Project,
  retentionDays: number,
  now: number = Date.now()
): TrashItem[] {
  if (!Number.isFinite(retentionDays) || retentionDays <= 0) return []
  const cutoff = now - retentionDays * 24 * 60 * 60 * 1000
  return listTrashed(project).filter((item) => {
    const time = Date.parse(item.deletedAt)
    return Number.isFinite(time) && time <= cutoff
  })
}

export function kindLabel(kind: EntityKind): string {
  return KIND_LABELS[kind]
}

/** 导出/公开视图：返回剔除回收站内容的工程副本。 */
export function withoutTrashed(project: Project): Project {
  return {
    ...project,
    entities: {
      characters: liveList(project.entities.characters),
      worldEntries: liveList(project.entities.worldEntries),
      relations: liveList(project.entities.relations),
      events: liveList(project.entities.events),
      maps: liveList(project.entities.maps),
      documents: liveList(project.entities.documents),
      works: liveList(project.entities.works ?? []),
      workNodes: liveList(project.entities.workNodes ?? []),
      currencies: liveList(project.entities.currencies ?? []),
      chartTemplates: liveList(project.entities.chartTemplates ?? []),
      charts: liveList(project.entities.charts ?? [])
    }
  }
}

/**
 * 软删除实体并级联处理引用关系：
 * - 删除角色/条目时，引用它的关系一并软删除；
 * - 删除条目时，子条目提升为根节点；
 * - 删除文档时，子文档提升为根节点。
 */
export function cascadeSoftDelete(
  project: Project,
  kind: EntityKind,
  id: string,
  at: string = nowIso()
): Project {
  const collection = ENTITY_KIND_TO_COLLECTION[kind]
  const sourceList = project.entities[collection] as Array<{ id: string; deletedAt?: string }>
  const index = sourceList.findIndex((item) => item.id === id)
  if (index < 0) return project
  const list = sourceList.slice()
  list[index] = markDeleted(sourceList[index]!, at)
  const entities: Project['entities'] = { ...project.entities, [collection]: list as never }

  if (kind === 'character' || kind === 'worldEntry') {
    let changed = false
    const relations = entities.relations.map((relation) => {
      const hit =
        (relation.from.kind === kind && relation.from.id === id) ||
        (relation.to.kind === kind && relation.to.id === id)
      if (!hit || relation.deletedAt) return relation
      changed = true
      return { ...relation, deletedAt: at }
    })
    if (changed) entities.relations = relations
  }

  if (kind === 'worldEntry') {
    let changed = false
    const entries = entities.worldEntries.map((entry) => {
      if (entry.parentId !== id) return entry
      changed = true
      const copy = { ...entry }
      delete copy.parentId
      return copy
    })
    if (changed) entities.worldEntries = entries
  }

  if (kind === 'document') {
    let changed = false
    const docs = entities.documents.map((doc) => {
      if (doc.parentId !== id) return doc
      changed = true
      const copy = { ...doc }
      delete copy.parentId
      return copy
    })
    if (changed) entities.documents = docs
  }

  return {
    ...project,
    entities,
    revision: project.revision + 1,
    updatedAt: at
  }
}

/** 恢复软删除实体，并恢复两端都已存活的关联关系。 */
export function cascadeRestore(project: Project, kind: EntityKind, id: string): Project {
  const collection = ENTITY_KIND_TO_COLLECTION[kind]
  const sourceList = project.entities[collection] as Array<{ id: string; deletedAt?: string }>
  const index = sourceList.findIndex((item) => item.id === id)
  if (index < 0) return project
  const list = sourceList.slice()
  list[index] = restoreDeleted(sourceList[index]!)
  const entities: Project['entities'] = { ...project.entities, [collection]: list as never }

  if (kind === 'character' || kind === 'worldEntry') {
    const liveIds = new Map<EntityKind, Set<string>>()
    const isLive = (refKind: EntityKind, refId: string): boolean => {
      let set = liveIds.get(refKind)
      if (!set) {
        const refCollection = ENTITY_KIND_TO_COLLECTION[refKind]
        const refList = (entities[refCollection] ?? []) as Array<{ id: string; deletedAt?: string }>
        set = new Set(refList.filter((item) => !isDeleted(item)).map((item) => item.id))
        liveIds.set(refKind, set)
      }
      return set.has(refId)
    }
    let changed = false
    const relations = entities.relations.map((relation) => {
      if (!relation.deletedAt) return relation
      if (isLive(relation.from.kind, relation.from.id) && isLive(relation.to.kind, relation.to.id)) {
        changed = true
        const copy = { ...relation }
        delete copy.deletedAt
        return copy
      }
      return relation
    })
    if (changed) entities.relations = relations
  }

  return {
    ...project,
    entities,
    revision: project.revision + 1,
    updatedAt: nowIso()
  }
}
