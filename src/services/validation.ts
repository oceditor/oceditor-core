import type { Project } from '../schema'
import { ProjectSchema } from '../schema'
import { isDeleted } from './mutation'
import { findAnchorIssues } from './currency'
import { validateChartValues } from './charts'
import { canMoveNode } from './workTree'
import { WORK_KIND_DEFS } from '../model/defaults'
import { migrateProjectContent } from './contentMigration'

export interface ValidationIssue {
  path: string
  message: string
  severity: 'error' | 'warning'
}

export interface ValidationResult {
  ok: boolean
  project?: Project
  issues: ValidationIssue[]
}

export function validateProject(raw: unknown): ValidationResult {
  const candidate =
    raw && typeof raw === 'object' && (raw as { entities?: unknown }).entities && typeof (raw as { entities?: unknown }).entities === 'object'
      ? migrateProjectContent(raw as Project)
      : raw
  const parsed = ProjectSchema.safeParse(candidate)
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
        severity: 'error' as const
      }))
    }
  }
  return { ok: true, project: parsed.data, issues: semanticIssues(parsed.data) }
}

function semanticIssues(project: Project): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  const characterIds = new Set(project.entities.characters.filter((c) => !isDeleted(c)).map((c) => c.id))
  const entryIds = new Set(project.entities.worldEntries.filter((e) => !isDeleted(e)).map((e) => e.id))
  const docIds = new Set(project.entities.documents.filter((d) => !isDeleted(d)).map((d) => d.id))
  const eventIds = new Set(project.entities.events.filter((e) => !isDeleted(e)).map((e) => e.id))
  const mapIds = new Set(project.entities.maps.filter((m) => !isDeleted(m)).map((m) => m.id))
  const assetIds = new Set(project.assetIndex.map((a) => a.id))
  const categoryIds = new Set(project.settings.categories.map((c) => c.id))
  const relationTypeIds = new Set(project.settings.relationTypes.map((t) => t.id))
  const eraIds = new Set(project.settings.eras.map((e) => e.id))

  const currencyIds = new Set((project.entities.currencies ?? []).filter((c) => !isDeleted(c)).map((c) => c.id))
  const chartIds = new Set((project.entities.charts ?? []).filter((c) => !isDeleted(c)).map((c) => c.id))
  const known = (kind: string, id: string): boolean => {
    if (kind === 'character') return characterIds.has(id)
    if (kind === 'worldEntry') return entryIds.has(id)
    if (kind === 'document') return docIds.has(id)
    if (kind === 'event') return eventIds.has(id)
    if (kind === 'map') return mapIds.has(id)
    if (kind === 'currency') return currencyIds.has(id)
    if (kind === 'chart') return chartIds.has(id)
    return false
  }

  for (const character of project.entities.characters) {
    if (isDeleted(character)) continue
    if (character.avatarAssetId && !assetIds.has(character.avatarAssetId)) {
      issues.push({
        path: `characters.${character.id}.avatarAssetId`,
        message: '头像引用的资产不存在',
        severity: 'warning'
      })
    }
    for (const assetId of character.gallery) {
      if (!assetIds.has(assetId)) {
        issues.push({
          path: `characters.${character.id}.gallery`,
          message: `图集引用的资产不存在：${assetId}`,
          severity: 'warning'
        })
      }
    }
  }

  for (const entry of project.entities.worldEntries) {
    if (isDeleted(entry)) continue
    if (!categoryIds.has(entry.categoryId)) {
      issues.push({
        path: `worldEntries.${entry.id}.categoryId`,
        message: '分类不存在',
        severity: 'error'
      })
    }
    if (entry.parentId && !entryIds.has(entry.parentId)) {
      issues.push({
        path: `worldEntries.${entry.id}.parentId`,
        message: '父级条目不存在',
        severity: 'error'
      })
    }
    for (const ref of entry.linkedEntityRefs) {
      if (!known(ref.kind, ref.id)) {
        issues.push({
          path: `worldEntries.${entry.id}.linkedEntityRefs`,
          message: `关联实体不存在：${ref.kind}/${ref.id}`,
          severity: 'warning'
        })
      }
    }
  }

  for (const relation of project.entities.relations) {
    if (isDeleted(relation)) continue
    if (!known(relation.from.kind, relation.from.id) || !known(relation.to.kind, relation.to.id)) {
      issues.push({
        path: `relations.${relation.id}`,
        message: '关系端点实体不存在',
        severity: 'error'
      })
    }
    if (!relationTypeIds.has(relation.typeId)) {
      issues.push({
        path: `relations.${relation.id}.typeId`,
        message: '关系类型不存在',
        severity: 'error'
      })
    }
    if (relation.from.kind === relation.to.kind && relation.from.id === relation.to.id) {
      issues.push({
        path: `relations.${relation.id}`,
        message: '不允许自环关系',
        severity: 'error'
      })
    }
  }

  for (const event of project.entities.events) {
    if (isDeleted(event)) continue
    if (event.date.eraId && !eraIds.has(event.date.eraId)) {
      issues.push({
        path: `events.${event.id}.date.eraId`,
        message: '纪年不存在',
        severity: 'warning'
      })
    }
    for (const ref of event.entityRefs) {
      if (!known(ref.kind, ref.id)) {
        issues.push({
          path: `events.${event.id}.entityRefs`,
          message: `关联实体不存在：${ref.kind}/${ref.id}`,
          severity: 'warning'
        })
      }
    }
  }

  for (const doc of project.entities.documents) {
    if (isDeleted(doc)) continue
    if (doc.parentId && !docIds.has(doc.parentId)) {
      issues.push({
        path: `documents.${doc.id}.parentId`,
        message: '父级章节不存在',
        severity: 'error'
      })
    }
  }

  for (const map of project.entities.maps) {
    if (isDeleted(map)) continue
    if (map.imageAssetId && !assetIds.has(map.imageAssetId)) {
      issues.push({
        path: `maps.${map.id}.imageAssetId`,
        message: '地图底图资产不存在',
        severity: 'warning'
      })
    }
    for (const marker of map.markers) {
      if (marker.entityRef && !known(marker.entityRef.kind, marker.entityRef.id)) {
        issues.push({
          path: `maps.${map.id}.markers.${marker.id}`,
          message: '标记关联的实体不存在',
          severity: 'warning'
        })
      }
    }
  }

  // 作品与文章树
  const works = project.entities.works ?? []
  const nodes = project.entities.workNodes ?? []
  const workMap = new Map(works.map((work) => [work.id, work]))
  const seenTargets = new Map<string, string>()
  for (const node of nodes) {
    if (isDeleted(node)) continue
    const work = workMap.get(node.workId)
    if (!work || work.deletedAt) {
      issues.push({
        path: `workNodes.${node.id}.workId`,
        message: '所属作品不存在',
        severity: 'error'
      })
    } else if (node.nodeType === 'article' && node.targetKind) {
      if (!WORK_KIND_DEFS[work.kind].allowedTargetKinds.includes(node.targetKind)) {
        issues.push({
          path: `workNodes.${node.id}.targetKind`,
          message: `作品「${work.title}」不允许 ${node.targetKind} 类型条目`,
          severity: 'error'
        })
      }
    }
    if (node.nodeType === 'article' && node.targetKind && node.targetId) {
      if (!known(node.targetKind, node.targetId)) {
        issues.push({
          path: `workNodes.${node.id}.targetId`,
          message: `节点指向的文章不存在：${node.targetKind}/${node.targetId}`,
          severity: 'warning'
        })
      }
      const key = `${node.targetKind}:${node.targetId}`
      if (seenTargets.has(key)) {
        issues.push({
          path: `workNodes.${node.id}.targetId`,
          message: `同一文章被多个节点指向：${node.targetKind}/${node.targetId}`,
          severity: 'warning'
        })
      } else {
        seenTargets.set(key, node.id)
      }
    }
    if (node.parentId) {
      const move = canMoveNode(nodes, node.id, node.parentId)
      if (!move.ok) {
        issues.push({
          path: `workNodes.${node.id}.parentId`,
          message: `节点父子关系非法：${move.reason ?? ''}`,
          severity: 'error'
        })
      }
    }
  }

  // 货币锚定与自定义汇率
  for (const issue of findAnchorIssues(project.entities.currencies ?? [], {
    entries: project.entities.worldEntries
  })) {
    issues.push({
      path: `currencies.${issue.currencyId}`,
      message: issue.message,
      severity: issue.severity
    })
  }

  // 五维图模板与图表绑定
  const templates = project.entities.chartTemplates ?? []
  const templateMap = new Map(templates.map((template) => [template.id, template]))
  const bindingKeys = new Set<string>()
  for (const chart of project.entities.charts ?? []) {
    if (isDeleted(chart)) continue
    const template = chart.templateId ? templateMap.get(chart.templateId) : undefined
    if (chart.templateId && (!template || template.deletedAt)) {
      issues.push({
        path: `charts.${chart.id}.templateId`,
        message: '引用的五维图模板不存在，已回退内联维度',
        severity: 'warning'
      })
    }
    const dimensions = template && !template.deletedAt ? template.dimensions : chart.dimensions
    const validation = validateChartValues(dimensions, chart.values)
    for (const error of validation.errors) {
      issues.push({ path: `charts.${chart.id}.values`, message: error, severity: 'error' })
    }
    for (const item of validation.overMax) {
      issues.push({
        path: `charts.${chart.id}.values.${item.id}`,
        message: `「${item.label}」分值 ${item.value} 超出满分 ${item.max}，绘图按满分封顶`,
        severity: 'warning'
      })
    }
    if (chart.target) {
      if (!known(chart.target.kind, chart.target.id)) {
        issues.push({
          path: `charts.${chart.id}.target`,
          message: `绑定目标不存在：${chart.target.kind}/${chart.target.id}`,
          severity: 'warning'
        })
      }
      if (chart.templateId) {
        const key = `${chart.target.kind}:${chart.target.id}:${chart.templateId}`
        if (bindingKeys.has(key)) {
          issues.push({
            path: `charts.${chart.id}`,
            message: '同一实体重复绑定相同模板',
            severity: 'error'
          })
        }
        bindingKeys.add(key)
      }
    }
  }

  return issues
}

/** 校验字段值是否与字段定义类型匹配（表单提交前调用）。 */
export function validateFieldValue(
  type: string,
  value: unknown
): { ok: boolean; message?: string } {
  if (value === null || value === undefined || value === '') return { ok: true }
  switch (type) {
    case 'number':
    case 'rating':
      return typeof value === 'number' && Number.isFinite(value)
        ? { ok: true }
        : { ok: false, message: '需要数字' }
    case 'boolean':
      return typeof value === 'boolean' ? { ok: true } : { ok: false, message: '需要布尔值' }
    case 'tags':
    case 'multiSelect':
      return Array.isArray(value) ? { ok: true } : { ok: false, message: '需要字符串列表' }
    default:
      return typeof value === 'string' ? { ok: true } : { ok: false, message: '需要文本' }
  }
}
