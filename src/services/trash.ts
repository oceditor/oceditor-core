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
  const next = structuredClone(project)
  const collection = ENTITY_KIND_TO_COLLECTION[kind]
  const list = next.entities[collection] as Array<{ id: string; deletedAt?: string }>
  const index = list.findIndex((item) => item.id === id)
  if (index < 0) return project
  list[index] = markDeleted(list[index]!, at)

  if (kind === 'character' || kind === 'worldEntry') {
    for (const relation of next.entities.relations) {
      if (
        (relation.from.kind === kind && relation.from.id === id) ||
        (relation.to.kind === kind && relation.to.id === id)
      ) {
        if (!relation.deletedAt) relation.deletedAt = at
      }
    }
  }

  if (kind === 'worldEntry') {
    for (const entry of next.entities.worldEntries) {
      if (entry.parentId === id) delete entry.parentId
    }
  }

  if (kind === 'document') {
    for (const doc of next.entities.documents) {
      if (doc.parentId === id) delete doc.parentId
    }
  }

  next.revision = project.revision + 1
  next.updatedAt = at
  return next
}

/** 恢复软删除实体，并恢复两端都已存活的关联关系。 */
export function cascadeRestore(project: Project, kind: EntityKind, id: string): Project {
  const next = structuredClone(project)
  const collection = ENTITY_KIND_TO_COLLECTION[kind]
  const list = next.entities[collection] as Array<{ id: string; deletedAt?: string }>
  const index = list.findIndex((item) => item.id === id)
  if (index < 0) return project
  list[index] = restoreDeleted(list[index]!)

  if (kind === 'character' || kind === 'worldEntry') {
    const isLive = (refKind: EntityKind, refId: string) => {
      const refCollection = ENTITY_KIND_TO_COLLECTION[refKind]
      const target = (next.entities[refCollection] as Array<{ id: string; deletedAt?: string }>).find(
        (item) => item.id === refId
      )
      return Boolean(target) && !isDeleted(target)
    }
    for (const relation of next.entities.relations) {
      if (!relation.deletedAt) continue
      if (isLive(relation.from.kind, relation.from.id) && isLive(relation.to.kind, relation.to.id)) {
        delete relation.deletedAt
      }
    }
  }

  next.revision = project.revision + 1
  next.updatedAt = nowIso()
  return next
}
