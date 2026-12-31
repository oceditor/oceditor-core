import type { Project } from '../schema'
import { isDeleted } from './mutation'
import { validateProject, type ValidationIssue } from './validation'
import { nowIso } from '../utils/id'

export interface RepairIssue extends ValidationIssue {
  id: string
  /** 是否可以在「安全修复」模式下自动处理。 */
  safe: boolean
}

export interface RepairReport {
  issues: RepairIssue[]
  safeCount: number
  riskyCount: number
}

export interface RepairResult {
  project: Project
  report: RepairReport
  fixed: number
  remaining: number
}

function toRepairIssues(issues: ValidationIssue[]): RepairIssue[] {
  return issues.map((issue, index) => ({
    ...issue,
    id: `${index}:${issue.path}`,
    safe: isSafePath(issue.path, issue.message)
  }))
}

function isSafePath(path: string, message: string): boolean {
  if (path.endsWith('.categoryId')) return true
  if (path.endsWith('.parentId')) return true
  if (path.endsWith('.date.eraId')) return true
  if (path.endsWith('.avatarAssetId')) return true
  if (path.endsWith('.gallery')) return true
  if (path.endsWith('.imageAssetId')) return true
  if (path.includes('.markers.')) return true
  if (path.endsWith('.linkedEntityRefs') || path.endsWith('.entityRefs')) return true
  if (/^relations\.[^.]+$/.test(path)) return true
  if (message.includes('关系类型不存在')) return true
  if (path.startsWith('workNodes.')) return true
  if (path.startsWith('currencies.')) return true
  if (path.startsWith('charts.')) {
    if (path.endsWith('.templateId')) return true
    if (path.endsWith('.target')) return true
    if (path.includes('.values')) return true
    // 重复绑定由用户决定保留哪条
    return false
  }
  if (path.startsWith('chartTemplates.')) return false
  return false
}

export function inspectProject(project: Project): RepairReport {
  const result = validateProject(project)
  const issues = toRepairIssues(result.issues)
  return {
    issues,
    safeCount: issues.filter((issue) => issue.safe).length,
    riskyCount: issues.filter((issue) => !issue.safe).length
  }
}

type ProjectEntities = Project['entities']
type EntityCollectionKey = keyof ProjectEntities
type EntityOf<K extends EntityCollectionKey> = NonNullable<ProjectEntities[K]>[number]

/** 只复制命中的集合数组与被修改的实体，未改动实体保持同一引用。 */
function patchEntityAt<K extends EntityCollectionKey>(
  project: Project,
  collection: K,
  id: string,
  mutate: (entity: EntityOf<K>) => EntityOf<K> | null
): { project: Project; changed: boolean } {
  const list = project.entities[collection] as unknown as Array<{ id: string }> | undefined
  if (!list) return { project, changed: false }
  const index = list.findIndex((item) => item.id === id)
  if (index < 0) return { project, changed: false }
  const current = list[index] as unknown as EntityOf<K>
  const updated = mutate(current)
  if (!updated || updated === current) return { project, changed: false }
  const nextList = list.slice()
  nextList[index] = updated as unknown as { id: string }
  return {
    project: {
      ...project,
      entities: { ...project.entities, [collection]: nextList as never }
    },
    changed: true
  }
}

/** 按路径修复常见的数据问题。safeOnly=true 时只处理确定安全的项。 */
export function repairProject(project: Project, safeOnly = true): RepairResult {
  const before = inspectProject(project)
  const targets = before.issues.filter((issue) => (safeOnly ? issue.safe : true))
  if (targets.length === 0) {
    return { project, report: before, fixed: 0, remaining: before.issues.length }
  }

  let next: Project = project
  const at = nowIso()
  const fallbackCategory = next.settings.categories[0]?.id
  const fallbackRelationType = next.settings.relationTypes[0]?.id
  let fixed = 0

  const patch = <K extends EntityCollectionKey>(
    collection: K,
    id: string,
    mutate: (entity: EntityOf<K>) => EntityOf<K> | null
  ): boolean => {
    const result = patchEntityAt(next, collection, id, mutate)
    next = result.project
    return result.changed
  }

  for (const issue of targets) {
    const segments = issue.path.split('.')
    const [collection, id, field] = segments
    if (!collection || !id) continue

    if (collection === 'worldEntries' && field === 'categoryId' && fallbackCategory) {
      const targetCategory = fallbackCategory
      if (
        patch('worldEntries', id, (entry) =>
          entry.categoryId !== targetCategory
            ? { ...entry, categoryId: targetCategory, updatedAt: at }
            : null
        )
      ) {
        fixed += 1
      }
      continue
    }
    if (collection === 'worldEntries' && field === 'parentId') {
      if (patch('worldEntries', id, (entry) => (entry.parentId ? { ...entry, parentId: undefined, updatedAt: at } : null))) {
        fixed += 1
      }
      continue
    }
    if (collection === 'worldEntries' && field === 'linkedEntityRefs') {
      const known = knownRefs(next)
      if (
        patch('worldEntries', id, (entry) => {
          const kept = entry.linkedEntityRefs.filter((ref) => known(ref.kind, ref.id))
          if (kept.length === entry.linkedEntityRefs.length) return null
          return { ...entry, linkedEntityRefs: kept, updatedAt: at }
        })
      ) {
        fixed += 1
      }
      continue
    }
    if (collection === 'documents' && field === 'parentId') {
      if (patch('documents', id, (doc) => (doc.parentId ? { ...doc, parentId: undefined, updatedAt: at } : null))) {
        fixed += 1
      }
      continue
    }
    if (collection === 'events' && field === 'date') {
      if (
        patch('events', id, (event) =>
          event.date.eraId ? { ...event, date: { ...event.date, eraId: undefined }, updatedAt: at } : null
        )
      ) {
        fixed += 1
      }
      continue
    }
    if (collection === 'events' && field === 'entityRefs') {
      const known = knownRefs(next)
      if (
        patch('events', id, (event) => {
          const kept = event.entityRefs.filter((ref) => known(ref.kind, ref.id))
          if (kept.length === event.entityRefs.length) return null
          return { ...event, entityRefs: kept, updatedAt: at }
        })
      ) {
        fixed += 1
      }
      continue
    }
    if (collection === 'relations' && (!field || field === 'typeId')) {
      const known = knownRefs(next)
      const relationType = fallbackRelationType
      if (
        patch('relations', id, (relation) => {
          if (isDeleted(relation)) return null
          const dangling = !known(relation.from.kind, relation.from.id) || !known(relation.to.kind, relation.to.id)
          const selfLoop = relation.from.kind === relation.to.kind && relation.from.id === relation.to.id
          if (dangling || selfLoop) {
            return { ...relation, deletedAt: at, updatedAt: at }
          }
          if (
            field === 'typeId' &&
            !next.settings.relationTypes.some((type) => type.id === relation.typeId)
          ) {
            if (relationType) return { ...relation, typeId: relationType, updatedAt: at }
            return { ...relation, deletedAt: at, updatedAt: at }
          }
          return null
        })
      ) {
        fixed += 1
      }
      continue
    }
    if (collection === 'characters' && field === 'avatarAssetId') {
      if (
        patch('characters', id, (character) =>
          character.avatarAssetId ? { ...character, avatarAssetId: undefined, updatedAt: at } : null
        )
      ) {
        fixed += 1
      }
      continue
    }
    if (collection === 'characters' && field === 'gallery') {
      const assetIds = new Set(next.assetIndex.map((asset) => asset.id))
      if (
        patch('characters', id, (character) => {
          const kept = character.gallery.filter((assetId) => assetIds.has(assetId))
          if (kept.length === character.gallery.length) return null
          return { ...character, gallery: kept, updatedAt: at }
        })
      ) {
        fixed += 1
      }
      continue
    }
    if (collection === 'maps' && field === 'imageAssetId') {
      if (
        patch('maps', id, (map) => (map.imageAssetId ? { ...map, imageAssetId: undefined, updatedAt: at } : null))
      ) {
        fixed += 1
      }
      continue
    }
    if (collection === 'maps' && field === 'markers' && segments[3]) {
      const markerId = segments[3]
      if (
        patch('maps', id, (map) => {
          const marker = map.markers.find((item) => item.id === markerId)
          if (!marker?.entityRef) return null
          return {
            ...map,
            markers: map.markers.map((item) =>
              item.id === markerId ? { ...item, entityRef: undefined } : item
            )
          }
        })
      ) {
        fixed += 1
      }
      continue
    }
    if (collection === 'workNodes') {
      if (field === 'parentId') {
        if (patch('workNodes', id, (node) => (node.deletedAt ? null : { ...node, parentId: undefined, updatedAt: at }))) {
          fixed += 1
        }
        continue
      }
      if (field === 'targetId' || field === 'targetKind' || field === 'workId') {
        const known = knownRefs(next)
        if (
          patch('workNodes', id, (node) => {
            if (node.deletedAt) return null
            const work = next.entities.works?.find((item) => item.id === node.workId && !item.deletedAt)
            const missingTarget =
              node.nodeType === 'article' &&
              (!node.targetKind || !node.targetId || !known(node.targetKind, node.targetId))
            const disallowed =
              Boolean(work) &&
              node.nodeType === 'article' &&
              node.targetKind !== undefined &&
              work !== undefined &&
              !['novel', 'worldbook', 'setting', 'characterbook', 'chronicle', 'custom'].includes(work.kind)
            const duplicate =
              node.nodeType === 'article' &&
              node.targetKind &&
              node.targetId &&
              (next.entities.workNodes ?? []).some(
                (other) =>
                  other.id !== node.id &&
                  !other.deletedAt &&
                  other.targetKind === node.targetKind &&
                  other.targetId === node.targetId
              )
            if (missingTarget || disallowed || duplicate || !work) {
              return { ...node, deletedAt: at, updatedAt: at }
            }
            return null
          })
        ) {
          fixed += 1
        }
      }
      continue
    }
    if (collection === 'currencies') {
      const ids = new Set(
        (next.entities.currencies ?? []).filter((item) => !item.deletedAt).map((item) => item.id)
      )
      if (
        patch('currencies', id, (currency) => {
          if (currency.deletedAt) return null
          const seenCustom = new Set<string>()
          const keptAnchors = currency.anchors.filter((anchor) => {
            if (anchor.type === 'currency') {
              if (anchor.targetCurrencyId === currency.id || !ids.has(anchor.targetCurrencyId)) return false
              return Number.isFinite(anchor.rate) && anchor.rate > 0
            }
            if (!anchor.name.trim()) return false
            if (!Number.isFinite(anchor.quantityPerUnit) || anchor.quantityPerUnit <= 0) return false
            if (anchor.price) {
              if (!Number.isFinite(anchor.price.amount) || anchor.price.amount <= 0) return false
              if (anchor.price.currency.type === 'world') {
                const target = anchor.price.currency.currencyId
                if (target === currency.id || !ids.has(target)) return false
              } else if (!anchor.price.currency.code.trim()) return false
            }
            return true
          })
          const keptRates = currency.customRates.filter((rate) => {
            if (rate.targetCurrencyId === currency.id || !ids.has(rate.targetCurrencyId)) return false
            if (!Number.isFinite(rate.rate) || rate.rate <= 0) return false
            if (seenCustom.has(rate.targetCurrencyId)) return false
            seenCustom.add(rate.targetCurrencyId)
            return true
          })
          if (
            keptAnchors.length === currency.anchors.length &&
            keptRates.length === currency.customRates.length
          ) {
            return null
          }
          return { ...currency, anchors: keptAnchors, customRates: keptRates, updatedAt: at }
        })
      ) {
        fixed += 1
      }
      continue
    }
    if (collection === 'charts') {
      if (field === 'templateId') {
        if (
          patch('charts', id, (chart) => {
            if (chart.deletedAt) return null
            const template = (next.entities.chartTemplates ?? []).find((item) => item.id === chart.templateId)
            if (!chart.templateId || (template && !template.deletedAt)) return null
            return { ...chart, templateId: undefined, updatedAt: at }
          })
        ) {
          fixed += 1
        }
        continue
      }
      if (field === 'target') {
        const known = knownRefs(next)
        if (
          patch('charts', id, (chart) => {
            if (chart.deletedAt || !chart.target) return null
            if (known(chart.target.kind, chart.target.id)) return null
            return { ...chart, target: undefined, updatedAt: at }
          })
        ) {
          fixed += 1
        }
        continue
      }
      if (field === 'values') {
        if (
          patch('charts', id, (chart) => {
            if (chart.deletedAt) return null
            const template = chart.templateId
              ? (next.entities.chartTemplates ?? []).find(
                  (item) => item.id === chart.templateId && !item.deletedAt
                )
              : undefined
            const dimensions = template ? template.dimensions : chart.dimensions
            let nextValues: Record<string, number> | null = null
            for (const dimension of dimensions) {
              const value = chart.values[dimension.id]
              if (value === undefined) continue
              if (!Number.isFinite(value) || value < 0) {
                nextValues ??= { ...chart.values }
                nextValues[dimension.id] = 0
              } else if (value > dimension.max) {
                nextValues ??= { ...chart.values }
                nextValues[dimension.id] = dimension.max
              }
            }
            if (!nextValues) return null
            return { ...chart, values: nextValues, updatedAt: at }
          })
        ) {
          fixed += 1
        }
      }
      continue
    }
  }

  if (fixed > 0) {
    next = { ...next, revision: project.revision + 1, updatedAt: at }
  }

  const after = inspectProject(next)
  return {
    project: fixed > 0 ? next : project,
    report: after,
    fixed,
    remaining: after.issues.length
  }
}

function knownRefs(project: Project): (kind: string, id: string) => boolean {
  const characterIds = new Set(project.entities.characters.filter((c) => !isDeleted(c)).map((c) => c.id))
  const entryIds = new Set(project.entities.worldEntries.filter((e) => !isDeleted(e)).map((e) => e.id))
  const docIds = new Set(project.entities.documents.filter((d) => !isDeleted(d)).map((d) => d.id))
  const eventIds = new Set(project.entities.events.filter((e) => !isDeleted(e)).map((e) => e.id))
  const mapIds = new Set(project.entities.maps.filter((m) => !isDeleted(m)).map((m) => m.id))
  const currencyIds = new Set((project.entities.currencies ?? []).filter((c) => !isDeleted(c)).map((c) => c.id))
  const chartIds = new Set((project.entities.charts ?? []).filter((c) => !isDeleted(c)).map((c) => c.id))
  return (kind: string, id: string): boolean => {
    if (kind === 'character') return characterIds.has(id)
    if (kind === 'worldEntry') return entryIds.has(id)
    if (kind === 'document') return docIds.has(id)
    if (kind === 'event') return eventIds.has(id)
    if (kind === 'map') return mapIds.has(id)
    if (kind === 'currency') return currencyIds.has(id)
    if (kind === 'chart') return chartIds.has(id)
    return false
  }
}
