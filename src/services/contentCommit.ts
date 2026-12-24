import type {
  ChartEntry,
  ChartTemplate,
  Currency,
  EntityChangeRecord,
  Project,
  RichDoc,
  WorkNode
} from '../schema'
import { ENTITY_KIND_TO_COLLECTION } from '../schema'
import type { ContentCommitBatch, EntityPatch } from '../store/contentTypes'
import type { ContentValidationIssue } from '../store/errors'
import type { Entity } from '../store/types'
import { countWords } from '../utils/text'
import { diffEntity } from './history'
import { WORK_KIND_DEFS } from '../model/defaults'
import { findAnchorIssues } from './currency'
import { validateChartValues } from './charts'
import { CHART_MAX_DIMENSIONS, CHART_MIN_DIMENSIONS } from '../schema'

type UnknownRecord = Record<string, unknown>

/** 从 TipTap 风格富文本中提取纯文本（节点 text 拼接）。 */
export function richTextToPlain(content: RichDoc | undefined): string {
  if (!content) return ''
  const parts: string[] = []
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') return
    const record = node as UnknownRecord
    if (typeof record.text === 'string' && record.text) parts.push(record.text)
    if (Array.isArray(record.content)) {
      for (const child of record.content) walk(child)
    }
    const type = record.type
    if (type === 'paragraph' || type === 'heading' || type === 'blockquote' || type === 'listItem') {
      parts.push('\n')
    }
  }
  walk(content)
  return parts
    .join('')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** 顶层字段合并 + 派生字段重算；不修改入参。 */
export function applyEntityPatch(entity: Entity, patch: EntityPatch, at?: string): Entity {
  const base = structuredClone(entity) as unknown as UnknownRecord
  for (const [key, value] of Object.entries(patch.set ?? {})) {
    if (value === undefined) delete base[key]
    else base[key] = structuredClone(value)
  }
  for (const key of patch.unset ?? []) {
    delete base[key]
  }
  const kind = patch.kind
  if (kind === 'document') {
    const setHasContent = Object.prototype.hasOwnProperty.call(patch.set ?? {}, 'content')
    const setHasText = Object.prototype.hasOwnProperty.call(patch.set ?? {}, 'contentText')
    const setHasWordCount = Object.prototype.hasOwnProperty.call(patch.set ?? {}, 'wordCount')
    if (setHasContent && !setHasText) {
      base.contentText = richTextToPlain(base.content as RichDoc | undefined)
    }
    if ((setHasContent || setHasText) && !setHasWordCount) {
      const text = typeof base.contentText === 'string' ? base.contentText : ''
      base.wordCount = countWords(text)
    }
  } else if (kind === 'worldEntry') {
    const setHasBody = Object.prototype.hasOwnProperty.call(patch.set ?? {}, 'body')
    const setHasText = Object.prototype.hasOwnProperty.call(patch.set ?? {}, 'bodyText')
    if (setHasBody && !setHasText) {
      base.bodyText = richTextToPlain(base.body as RichDoc | undefined)
    }
  } else if (kind === 'currency') {
    const setHasBody = Object.prototype.hasOwnProperty.call(patch.set ?? {}, 'body')
    const setHasText = Object.prototype.hasOwnProperty.call(patch.set ?? {}, 'bodyText')
    if (setHasBody && !setHasText) {
      base.bodyText = richTextToPlain(base.body as RichDoc | undefined)
    }
  }
  if (patch.kind !== 'workNode' && patch.kind !== 'work' && patch.kind !== 'chartTemplate') {
    // 内容实体更新 updatedAt；revision 由存储层统一写入
  }
  if (at) base.updatedAt = at
  return base as unknown as Entity
}

function listOf<T>(project: Project, kind: keyof typeof ENTITY_KIND_TO_COLLECTION): T[] {
  return project.entities[ENTITY_KIND_TO_COLLECTION[kind]] as unknown as T[]
}

/** 校验内容提交的结构不变量；返回可读问题列表，不抛异常。 */
export function validateContentBatch(project: Project, batch: ContentCommitBatch): ContentValidationIssue[] {
  const after = applyBatchToClone(project, batch)
  const issues: ContentValidationIssue[] = []
  const works = after.entities.works.filter((work) => !work.deletedAt)
  const workMap = new Map(works.map((work) => [work.id, work]))
  const nodes = after.entities.workNodes
  const liveNodes = nodes.filter((node) => !node.deletedAt)

  // 节点归属、target 类型允许、唯一 target
  const seenTargets = new Map<string, string>()
  const nodeMap = new Map(liveNodes.map((node) => [node.id, node]))
  for (const node of liveNodes) {
    const work = workMap.get(node.workId)
    if (!work) {
      issues.push({ code: 'work_missing', message: `节点 ${node.id} 所属作品不存在`, path: `workNodes.${node.id}.workId` })
      continue
    }
    if (node.nodeType === 'article') {
      if (!node.targetKind || !node.targetId) {
        issues.push({
          code: 'node_target_missing',
          message: `文章节点 ${node.id} 缺少 targetKind/targetId`,
          path: `workNodes.${node.id}`
        })
      } else {
        const def = WORK_KIND_DEFS[work.kind]
        if (!def.allowedTargetKinds.includes(node.targetKind)) {
          issues.push({
            code: 'target_kind_not_allowed',
            message: `作品「${work.title}」不允许放置 ${node.targetKind} 类型条目`,
            path: `workNodes.${node.id}.targetKind`
          })
        }
        const key = `${node.targetKind}:${node.targetId}`
        const existing = seenTargets.get(key)
        if (existing) {
          issues.push({
            code: 'duplicate_target',
            message: `同一文章/条目被多个节点指向：${node.targetKind}/${node.targetId}`,
            path: `workNodes.${node.id}`
          })
        } else {
          seenTargets.set(key, node.id)
        }
      }
    } else if (node.nodeType === 'folder' && (node.targetKind || node.targetId)) {
      issues.push({
        code: 'folder_has_target',
        message: `目录节点 ${node.id} 不能指向文章实体`,
        path: `workNodes.${node.id}`
      })
    }
    if (node.parentId) {
      const parent = nodeMap.get(node.parentId)
      let reason = ''
      if (node.parentId === node.id) reason = '不能把节点移动到自身下面'
      else if (!parent) reason = '目标父节点不存在'
      else if (parent.workId !== node.workId) reason = '不能跨作品移动节点'
      if (reason) {
        issues.push({
          code: 'node_parent_invalid',
          message: `节点 ${node.id} 的父节点非法：${reason}`,
          path: `workNodes.${node.id}.parentId`
        })
      }
    }
  }

  // O(n) 环检测（三色标记）：仅对父子链走到自身的节点报告一次
  const color = new Map<string, number>()
  for (const node of liveNodes) {
    if ((color.get(node.id) ?? 0) !== 0) continue
    const trail: string[] = []
    let cursor: WorkNode | undefined = node
    while (cursor) {
      const state = color.get(cursor.id) ?? 0
      if (state === 1) {
        issues.push({
          code: 'node_parent_invalid',
          message: `节点 ${cursor.id} 的父子关系形成环`,
          path: `workNodes.${cursor.id}.parentId`
        })
        break
      }
      if (state === 2) break
      color.set(cursor.id, 1)
      trail.push(cursor.id)
      cursor = cursor.parentId ? nodeMap.get(cursor.parentId) : undefined
    }
    for (const id of trail) color.set(id, 2)
  }

  // 物理删除目录节点时不允许留下孤立子节点
  for (const deletedNode of batch.deletes) {
    if (deletedNode.kind !== 'workNode') continue
    const hasChildren = liveNodes.some((node) => node.parentId === deletedNode.id)
    if (hasChildren) {
      issues.push({
        code: 'delete_has_children',
        message: `目录节点 ${deletedNode.id} 仍有子节点，请先级联删除或软删除`,
        path: `workNodes.${deletedNode.id}`
      })
    }
  }

  // 货币校验
  const entries = after.entities.worldEntries.map((entry) => ({ id: entry.id }))
  for (const issue of findAnchorIssues(after.entities.currencies, { entries })) {
    if (issue.severity === 'error') {
      issues.push({
        code: `currency_${issue.code}`,
        message: issue.message,
        path: `currencies.${issue.currencyId}`
      })
    }
  }

  // 五维图模板与绑定
  for (const template of after.entities.chartTemplates) {
    if (template.deletedAt) continue
    if (
      template.dimensions.length < CHART_MIN_DIMENSIONS ||
      template.dimensions.length > CHART_MAX_DIMENSIONS
    ) {
      issues.push({
        code: 'chart_template_dimensions',
        message: `模板「${template.title}」维度数量需在 ${CHART_MIN_DIMENSIONS}~${CHART_MAX_DIMENSIONS} 之间`,
        path: `chartTemplates.${template.id}.dimensions`
      })
    }
    const ids = new Set<string>()
    for (const dimension of template.dimensions) {
      if (ids.has(dimension.id)) {
        issues.push({
          code: 'chart_template_duplicate_dimension',
          message: `模板「${template.title}」存在重复维度 id：${dimension.id}`,
          path: `chartTemplates.${template.id}.dimensions`
        })
      }
      ids.add(dimension.id)
      if (!Number.isFinite(dimension.max) || dimension.max <= 0) {
        issues.push({
          code: 'chart_template_dimension_max',
          message: `模板「${template.title}」的维度「${dimension.label}」满分必须是有限正数`,
          path: `chartTemplates.${template.id}.dimensions`
        })
      }
    }
  }

  const templates = new Map(after.entities.chartTemplates.map((template) => [template.id, template]))
  const bindingKeys = new Set<string>()
  for (const chart of after.entities.charts) {
    if (chart.deletedAt) continue
    const template = chart.templateId ? templates.get(chart.templateId) : undefined
    if (chart.templateId && (!template || template.deletedAt)) {
      // 模板已删除时允许保留内联维度快照，不作为错误
    }
    const dimensions = template && !template.deletedAt ? template.dimensions : chart.dimensions
    const validation = validateChartValues(dimensions, chart.values)
    if (!validation.ok) {
      for (const error of validation.errors) {
        issues.push({ code: 'chart_value_invalid', message: error, path: `charts.${chart.id}.values` })
      }
    }
    if (chart.target) {
      if (!targetExists(after, chart.target.kind, chart.target.id)) {
        issues.push({
          code: 'chart_target_missing',
          message: `五维图「${chart.title}」绑定的目标不存在：${chart.target.kind}/${chart.target.id}`,
          path: `charts.${chart.id}.target`
        })
      }
    }
    if (chart.target && chart.templateId) {
      const key = `${chart.target.kind}:${chart.target.id}:${chart.templateId}`
      if (bindingKeys.has(key)) {
        issues.push({
          code: 'chart_binding_duplicate',
          message: `同一实体重复绑定同一模板：${chart.templateId}`,
          path: `charts.${chart.id}`
        })
      }
      bindingKeys.add(key)
    }
  }

  return issues
}

function targetExists(project: Project, kind: string, id: string): boolean {
  const map: Record<string, Array<{ id: string; deletedAt?: string }>> = {
    character: project.entities.characters,
    worldEntry: project.entities.worldEntries,
    document: project.entities.documents,
    currency: project.entities.currencies,
    event: project.entities.events,
    map: project.entities.maps
  }
  const list = map[kind]
  if (!list) return false
  const found = list.find((item) => item.id === id)
  return Boolean(found && !found.deletedAt)
}

/** 纯函数：应用一批 patch/put/delete 到工程副本（不做 revision 校验），供校验与测试使用。 */
export function applyBatchToClone<T extends Pick<ContentCommitBatch, 'patches' | 'puts' | 'deletes' | 'settings' | 'project'>>(
  project: Project,
  batch: T
): Project {
  const next = structuredClone(project) as Project
  for (const put of batch.puts ?? []) {
    const list = listOf<Entity>(next, put.kind)
    const index = list.findIndex((item) => item.id === put.entity.id)
    if (index >= 0) list[index] = structuredClone(put.entity)
    else list.push(structuredClone(put.entity))
  }
  for (const patch of batch.patches ?? []) {
    const list = listOf<Entity>(next, patch.kind)
    const index = list.findIndex((item) => item.id === patch.id)
    if (index >= 0) list[index] = applyEntityPatch(list[index]!, patch)
  }
  for (const del of batch.deletes ?? []) {
    const list = listOf<Entity>(next, del.kind)
    const index = list.findIndex((item) => item.id === del.id)
    if (index >= 0) list.splice(index, 1)
  }
  if (batch.settings) next.settings = { ...next.settings, ...batch.settings }
  if (batch.project) {
    if (typeof batch.project.name === 'string' && batch.project.name.trim()) next.name = batch.project.name.trim()
    if (typeof batch.project.description === 'string') next.description = batch.project.description
    if (batch.project.coverAssetId === null) delete next.coverAssetId
    else if (typeof batch.project.coverAssetId === 'string') next.coverAssetId = batch.project.coverAssetId
  }
  return next
}

/** 对比提交前后实体，生成字段级历史 changes。 */
export function buildContentCommitChanges(
  beforeMap: Map<string, Entity | undefined>,
  afterMap: Map<string, Entity | undefined>,
  settings?: Project['settings']
): EntityChangeRecord[] {
  const changes: EntityChangeRecord[] = []
  const keys = new Set([...beforeMap.keys(), ...afterMap.keys()])
  for (const key of keys) {
    const [kind, ...rest] = key.split(':')
    const id = rest.join(':')
    if (!kind || !id) continue
    if (!(kind in ENTITY_KIND_TO_COLLECTION)) continue
    const record = diffEntity(
      kind as keyof typeof ENTITY_KIND_TO_COLLECTION,
      beforeMap.get(key) as Entity | undefined,
      afterMap.get(key) as Entity | undefined,
      settings
    )
    if (record) changes.push(record)
  }
  return changes
}

export function isWorkNode(entity: Entity): entity is WorkNode {
  return 'nodeType' in entity
}

export function isCurrency(entity: Entity): entity is Currency {
  return 'anchors' in entity && 'customRates' in entity
}

export function isChartTemplate(entity: Entity): entity is ChartTemplate {
  return 'dimensions' in entity && !('values' in entity)
}

export function isChartEntry(entity: Entity): entity is ChartEntry {
  return 'values' in entity && 'dimensions' in entity
}
