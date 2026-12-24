import type { DocumentDoc, Project, Work, WorkNode, WorldEntry } from '../schema'
import { DEFAULT_NOVEL_WORK_ID, DEFAULT_WORLDBOOK_WORK_ID } from '../schema'
import { createDefaultWorks } from '../model/factories'
import { defaultViewsForKind, WORK_KIND_DEFS } from '../model/defaults'
import { ORDER_STEP } from './workTree'

type RawEntities = Project['entities'] & Record<string, unknown>

function ensureArrays(entities: RawEntities): void {
  if (!Array.isArray(entities.works)) entities.works = []
  if (!Array.isArray(entities.workNodes)) entities.workNodes = []
  if (!Array.isArray(entities.currencies)) entities.currencies = []
  if (!Array.isArray(entities.chartTemplates)) entities.chartTemplates = []
  if (!Array.isArray(entities.charts)) entities.charts = []
  if (!Array.isArray(entities.documents)) entities.documents = []
  if (!Array.isArray(entities.worldEntries)) entities.worldEntries = []
}

function makeWork(kind: 'novel' | 'worldbook', id: string, title: string, order: number, at: string): Work {
  const def = WORK_KIND_DEFS[kind]
  const views = defaultViewsForKind(kind)
  return {
    id,
    kind,
    title,
    description: '',
    icon: def.icon,
    color: def.color,
    order,
    status: 'active',
    articleKind: def.articleKind,
    views,
    defaultViewId: views[0]?.id,
    createdAt: at,
    updatedAt: at,
    revision: 1
  }
}

function migrationNodeId(articleId: string): string {
  const candidate = `nod_mig_${articleId}`
  if (/^nod_[A-Za-z0-9_]{3,40}$/.test(candidate)) return candidate
  return `nod_mig_${articleId.replace(/[^A-Za-z0-9_]/g, '').slice(-28)}`
}

interface PendingNode {
  node: WorkNode
  legacyOrder: number
  updatedAt: string
  id: string
}

function sortKey(node: { order: number; updatedAt: string; id: string }): string {
  return `${String(node.order).padStart(12, '0')}|${node.updatedAt}|${node.id}`
}

/**
 * 旧工程内容迁移：补默认作品与新集合、为 documents/worldEntries 补建 WorkNode。
 * 幂等、不修改入参、不丢正文与软删除状态。
 */
export function migrateProjectContent(project: Project): Project {
  const next = structuredClone(project) as Project
  const entities = next.entities as RawEntities
  ensureArrays(entities)
  const at = next.updatedAt || next.createdAt || new Date(0).toISOString()

  const documents = entities.documents as DocumentDoc[]
  const worldEntries = entities.worldEntries as WorldEntry[]
  const workNodes = entities.workNodes as WorkNode[]
  const works = entities.works as Work[]

  const existingTargetNodeIds = new Map<string, string>()
  for (const node of workNodes) {
    if (node.nodeType === 'article' && node.targetKind && node.targetId) {
      existingTargetNodeIds.set(`${node.targetKind}:${node.targetId}`, node.id)
    }
  }

  const pendingDocs = documents.filter((doc) => !existingTargetNodeIds.has(`document:${doc.id}`))
  const pendingEntries = worldEntries.filter((entry) => !existingTargetNodeIds.has(`worldEntry:${entry.id}`))

  let worksChanged = false
  if (works.length === 0) {
    works.push(...createDefaultWorks(at))
    worksChanged = true
  } else {
    if (pendingDocs.length > 0 && !works.some((work) => work.id === DEFAULT_NOVEL_WORK_ID)) {
      works.push(
        makeWork('novel', DEFAULT_NOVEL_WORK_ID, '正文作品', works.length, at)
      )
      worksChanged = true
    }
    if (pendingEntries.length > 0 && !works.some((work) => work.id === DEFAULT_WORLDBOOK_WORK_ID)) {
      works.push(
        makeWork('worldbook', DEFAULT_WORLDBOOK_WORK_ID, '世界观文档库', works.length, at)
      )
      worksChanged = true
    }
  }

  if (pendingDocs.length === 0 && pendingEntries.length === 0) {
    return { ...next, entities } as Project
  }

  const targetNodeId = new Map<string, string>(existingTargetNodeIds)
  const pending: PendingNode[] = []

  const enqueue = (article: DocumentDoc | WorldEntry, targetKind: 'document' | 'worldEntry', workId: string) => {
    const nodeId = migrationNodeId(article.id)
    targetNodeId.set(`${targetKind}:${article.id}`, nodeId)
    const legacyParent = 'parentId' in article ? article.parentId : undefined
    const parentNodeId = legacyParent ? targetNodeId.get(`${targetKind}:${legacyParent}`) : undefined
    const node: WorkNode = {
      id: nodeId,
      workId,
      nodeType: 'article',
      targetKind,
      targetId: article.id,
      ...(parentNodeId && parentNodeId !== nodeId ? { parentId: parentNodeId } : {}),
      order: typeof (article as { order?: number }).order === 'number' ? ((article as { order?: number }).order ?? 0) : 0,
      ...(article.deletedAt ? { deletedAt: article.deletedAt } : {}),
      createdAt: article.createdAt,
      updatedAt: article.updatedAt,
      revision: article.revision
    }
    pending.push({
      node,
      legacyOrder: node.order,
      updatedAt: article.updatedAt,
      id: nodeId
    })
  }

  for (const doc of pendingDocs) enqueue(doc, 'document', DEFAULT_NOVEL_WORK_ID)
  for (const entry of pendingEntries) enqueue(entry, 'worldEntry', DEFAULT_WORLDBOOK_WORK_ID)

  // 按 (workId, parentId) 分组，对已有兄弟 + 新节点统一按 legacy order 稳定排序后重新分配间隔
  const groups = new Map<string, Array<{ node: { order: number; updatedAt: string; id: string }; isNew: boolean; raw: WorkNode }>>()
  for (const node of workNodes) {
    const key = `${node.workId}|${node.parentId ?? ''}`
    const bucket = groups.get(key)
    const item = { node: { order: node.order, updatedAt: node.updatedAt, id: node.id }, isNew: false, raw: node }
    if (bucket) bucket.push(item)
    else groups.set(key, [item])
  }
  for (const item of pending) {
    const node = item.node
    const key = `${node.workId}|${node.parentId ?? ''}`
    const bucket = groups.get(key)
    const entry = {
      node: { order: item.legacyOrder, updatedAt: item.updatedAt, id: item.id },
      isNew: true,
      raw: node
    }
    if (bucket) bucket.push(entry)
    else groups.set(key, [entry])
  }

  for (const bucket of groups.values()) {
    bucket.sort((a, b) => sortKey(a.node).localeCompare(sortKey(b.node)))
    bucket.forEach((item, index) => {
      if (!item.isNew) return
      item.raw.order = (index + 1) * ORDER_STEP
    })
  }

  for (const item of pending) workNodes.push(item.node)

  return { ...next, entities, ...(worksChanged ? { updatedAt: next.updatedAt } : {}) } as Project
}
