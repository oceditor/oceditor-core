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

/** 按路径修复常见的数据问题。safeOnly=true 时只处理确定安全的项。 */
export function repairProject(project: Project, safeOnly = true): RepairResult {
  const before = inspectProject(project)
  const targets = before.issues.filter((issue) => (safeOnly ? issue.safe : true))
  if (targets.length === 0) {
    return { project, report: before, fixed: 0, remaining: before.issues.length }
  }

  const next = structuredClone(project) as Project
  const at = nowIso()
  const fallbackCategory = next.settings.categories[0]?.id
  const fallbackRelationType = next.settings.relationTypes[0]?.id
  let fixed = 0

  for (const issue of targets) {
    const segments = issue.path.split('.')
    const [collection, id, field] = segments
    if (!collection || !id) continue

    if (collection === 'worldEntries' && field === 'categoryId' && fallbackCategory) {
      const entry = next.entities.worldEntries.find((item) => item.id === id)
      if (entry && entry.categoryId !== fallbackCategory) {
        entry.categoryId = fallbackCategory
        entry.updatedAt = at
        fixed += 1
      }
      continue
    }
    if (collection === 'worldEntries' && field === 'parentId') {
      const entry = next.entities.worldEntries.find((item) => item.id === id)
      if (entry?.parentId) {
        entry.parentId = undefined
        entry.updatedAt = at
        fixed += 1
      }
      continue
    }
    if (collection === 'worldEntries' && field === 'linkedEntityRefs') {
      const entry = next.entities.worldEntries.find((item) => item.id === id)
      if (entry) {
        const known = knownRefs(next)
        const kept = entry.linkedEntityRefs.filter((ref) => known(ref.kind, ref.id))
        if (kept.length !== entry.linkedEntityRefs.length) {
          entry.linkedEntityRefs = kept
          entry.updatedAt = at
          fixed += 1
        }
      }
      continue
    }
    if (collection === 'documents' && field === 'parentId') {
      const doc = next.entities.documents.find((item) => item.id === id)
      if (doc?.parentId) {
        doc.parentId = undefined
        doc.updatedAt = at
        fixed += 1
      }
      continue
    }
    if (collection === 'events' && field === 'date') {
      const event = next.entities.events.find((item) => item.id === id)
      if (event?.date.eraId) {
        event.date.eraId = undefined
        event.updatedAt = at
        fixed += 1
      }
      continue
    }
    if (collection === 'events' && field === 'entityRefs') {
      const event = next.entities.events.find((item) => item.id === id)
      if (event) {
        const known = knownRefs(next)
        const kept = event.entityRefs.filter((ref) => known(ref.kind, ref.id))
        if (kept.length !== event.entityRefs.length) {
          event.entityRefs = kept
          event.updatedAt = at
          fixed += 1
        }
      }
      continue
    }
    if (collection === 'relations' && (!field || field === 'typeId')) {
      const relation = next.entities.relations.find((item) => item.id === id)
      if (!relation || isDeleted(relation)) continue
      const known = knownRefs(next)
      const dangling = !known(relation.from.kind, relation.from.id) || !known(relation.to.kind, relation.to.id)
      const selfLoop = relation.from.kind === relation.to.kind && relation.from.id === relation.to.id
      if (dangling || selfLoop) {
        relation.deletedAt = at
        relation.updatedAt = at
        fixed += 1
      } else if (field === 'typeId' && !next.settings.relationTypes.some((type) => type.id === relation.typeId)) {
        if (fallbackRelationType) {
          relation.typeId = fallbackRelationType
          relation.updatedAt = at
          fixed += 1
        } else {
          relation.deletedAt = at
          relation.updatedAt = at
          fixed += 1
        }
      }
      continue
    }
    if (collection === 'characters' && field === 'avatarAssetId') {
      const character = next.entities.characters.find((item) => item.id === id)
      if (character?.avatarAssetId) {
        character.avatarAssetId = undefined
        character.updatedAt = at
        fixed += 1
      }
      continue
    }
    if (collection === 'characters' && field === 'gallery') {
      const character = next.entities.characters.find((item) => item.id === id)
      if (character) {
        const assetIds = new Set(next.assetIndex.map((asset) => asset.id))
        const kept = character.gallery.filter((assetId) => assetIds.has(assetId))
        if (kept.length !== character.gallery.length) {
          character.gallery = kept
          character.updatedAt = at
          fixed += 1
        }
      }
      continue
    }
    if (collection === 'maps' && field === 'imageAssetId') {
      const map = next.entities.maps.find((item) => item.id === id)
      if (map?.imageAssetId) {
        map.imageAssetId = undefined
        map.updatedAt = at
        fixed += 1
      }
      continue
    }
    if (collection === 'maps' && field === 'markers' && segments[3]) {
      const map = next.entities.maps.find((item) => item.id === id)
      const marker = map?.markers.find((item) => item.id === segments[3])
      if (marker?.entityRef) {
        marker.entityRef = undefined
        fixed += 1
      }
      continue
    }
    if (collection === 'workNodes') {
      const node = next.entities.workNodes?.find((item) => item.id === id)
      if (!node || node.deletedAt) continue
      if (field === 'parentId') {
        delete node.parentId
        node.updatedAt = at
        fixed += 1
        continue
      }
      if (field === 'targetId' || field === 'targetKind' || field === 'workId') {
        const work = next.entities.works?.find((item) => item.id === node.workId && !item.deletedAt)
        const known = knownRefs(next)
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
          node.deletedAt = at
          node.updatedAt = at
          fixed += 1
        }
      }
      continue
    }
    if (collection === 'currencies') {
      const currency = next.entities.currencies?.find((item) => item.id === id)
      if (!currency || currency.deletedAt) continue
      const ids = new Set(
        (next.entities.currencies ?? []).filter((item) => !item.deletedAt).map((item) => item.id)
      )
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
      if (keptAnchors.length !== currency.anchors.length || keptRates.length !== currency.customRates.length) {
        currency.anchors = keptAnchors
        currency.customRates = keptRates
        currency.updatedAt = at
        fixed += 1
      }
      continue
    }
    if (collection === 'charts') {
      const chart = next.entities.charts?.find((item) => item.id === id)
      if (!chart || chart.deletedAt) continue
      if (field === 'templateId') {
        const template = (next.entities.chartTemplates ?? []).find((item) => item.id === chart.templateId)
        if (chart.templateId && (!template || template.deletedAt)) {
          delete chart.templateId
          chart.updatedAt = at
          fixed += 1
        }
        continue
      }
      if (field === 'target') {
        if (chart.target) {
          const known = knownRefs(next)
          if (!known(chart.target.kind, chart.target.id)) {
            delete chart.target
            chart.updatedAt = at
            fixed += 1
          }
        }
        continue
      }
      if (field === 'values') {
        const template = chart.templateId
          ? (next.entities.chartTemplates ?? []).find((item) => item.id === chart.templateId && !item.deletedAt)
          : undefined
        const dimensions = template ? template.dimensions : chart.dimensions
        let changed = false
        for (const dimension of dimensions) {
          const value = chart.values[dimension.id]
          if (value === undefined) continue
          if (!Number.isFinite(value) || value < 0) {
            chart.values[dimension.id] = 0
            changed = true
          } else if (value > dimension.max) {
            chart.values[dimension.id] = dimension.max
            changed = true
          }
        }
        if (changed) {
          chart.updatedAt = at
          fixed += 1
        }
      }
      continue
    }
  }

  if (fixed > 0) {
    next.revision = project.revision + 1
    next.updatedAt = at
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
