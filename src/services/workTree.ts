import type { WorkNode, WorkTargetKind } from '../schema'
import { createWorkNode } from '../model/factories'
import { nowIso } from '../utils/id'

export const ORDER_STEP = 1024

export interface TreeNode {
  node: WorkNode
  children: TreeNode[]
}

export interface NodeOrderPatch {
  id: string
  /** null 表示移动到根节点（移除 parentId）。 */
  parentId?: string | null
  order: number
}

export interface TreeEntityPatch {
  kind: 'workNode' | WorkTargetKind
  id: string
  set?: Record<string, unknown>
  unset?: string[]
}

export interface InsertOrderResult {
  order: number
  memberId?: string
  reorder: Array<{ id: string; order: number }>
}

function byOrder(a: WorkNode, b: WorkNode): number {
  return a.order - b.order || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)
}

export function liveNodes(nodes: WorkNode[]): WorkNode[] {
  return nodes.filter((node) => !node.deletedAt)
}

export function childrenOf(nodes: WorkNode[], workId: string, parentId?: string | null): WorkNode[] {
  const targetParent = parentId ?? undefined
  return nodes
    .filter((node) => !node.deletedAt && node.workId === workId && (node.parentId ?? undefined) === targetParent)
    .sort(byOrder)
}

/** 构建某作品（或全部作品）的节点森林；只包含未删除节点。 */
export function buildTree(nodes: WorkNode[], workId?: string): TreeNode[] {
  const list = liveNodes(nodes).filter((node) => !workId || node.workId === workId)
  const childrenMap = new Map<string, WorkNode[]>()
  for (const node of list) {
    const key = node.parentId ?? ''
    const bucket = childrenMap.get(key)
    if (bucket) bucket.push(node)
    else childrenMap.set(key, [node])
  }
  const visited = new Set<string>()
  const build = (parentKey: string): TreeNode[] => {
    const direct = (childrenMap.get(parentKey) ?? []).slice().sort(byOrder)
    return direct
      .filter((node) => {
        if (visited.has(node.id)) return false
        visited.add(node.id)
        return true
      })
      .map((node) => ({ node, children: build(node.id) }))
  }
  return build('')
}

export function collectDescendantNodes(nodes: WorkNode[], nodeId: string, includeSelf = false): WorkNode[] {
  const childrenMap = new Map<string, WorkNode[]>()
  for (const node of nodes) {
    if (!node.parentId) continue
    const bucket = childrenMap.get(node.parentId)
    if (bucket) bucket.push(node)
    else childrenMap.set(node.parentId, [node])
  }
  const result: WorkNode[] = []
  const queue: string[] = [nodeId]
  const seen = new Set<string>()
  while (queue.length > 0) {
    const current = queue.shift()!
    if (seen.has(current)) continue
    seen.add(current)
    for (const child of childrenMap.get(current) ?? []) {
      result.push(child)
      queue.push(child.id)
    }
  }
  if (includeSelf) {
    const self = nodes.find((node) => node.id === nodeId)
    if (self) return [self, ...result]
  }
  return result
}

/** 环检测 + 同作品校验；移动前调用。 */
export function canMoveNode(
  nodes: WorkNode[],
  nodeId: string,
  newParentId?: string | null
): { ok: boolean; reason?: string } {
  const node = nodes.find((item) => item.id === nodeId && !item.deletedAt)
  if (!node) return { ok: false, reason: '节点不存在' }
  const parentId = newParentId ?? undefined
  if (!parentId) return { ok: true }
  if (parentId === nodeId) return { ok: false, reason: '不能把节点移动到自身下面' }
  const parent = nodes.find((item) => item.id === parentId && !item.deletedAt)
  if (!parent) return { ok: false, reason: '目标父节点不存在' }
  if (parent.workId !== node.workId) return { ok: false, reason: '不能跨作品移动节点' }
  const descendants = collectDescendantNodes(nodes, nodeId)
  if (descendants.some((item) => item.id === parentId)) {
    return { ok: false, reason: '不能把节点移动到自身后代下面' }
  }
  return { ok: true }
}

/** 末尾追加时的排序值。 */
export function nextNodeOrder(nodes: WorkNode[], workId: string, parentId?: string | null): number {
  const siblings = childrenOf(nodes, workId, parentId)
  if (siblings.length === 0) return ORDER_STEP
  return Math.max(...siblings.map((item) => item.order)) + ORDER_STEP
}

/**
 * 为新节点计算插入位置的 order；相邻间隔不足 2 时给出兄弟重排列表。
 * memberId 用于重排时把新节点也纳入占位。
 */
export function insertOrder(
  siblingsInput: WorkNode[],
  targetIndex?: number,
  memberId?: string
): InsertOrderResult {
  const siblings = [...siblingsInput].sort(byOrder)
  if (siblings.length === 0) return { order: ORDER_STEP, reorder: [] }
  if (targetIndex === undefined || targetIndex >= siblings.length) {
    return { order: Math.max(...siblings.map((item) => item.order)) + ORDER_STEP, reorder: [] }
  }
  const index = Math.max(0, targetIndex)
  const prev = index > 0 ? siblings[index - 1] : undefined
  const next = siblings[index]
  if (!prev && next) {
    return { order: next.order - ORDER_STEP, reorder: [] }
  }
  if (prev && !next) {
    return { order: prev.order + ORDER_STEP, reorder: [] }
  }
  if (prev && next) {
    const gap = next.order - prev.order
    if (gap >= 2) {
      return { order: Math.floor((prev.order + next.order) / 2), reorder: [] }
    }
    const reordered = [...siblings]
    const placeholder: WorkNode = {
      ...siblings[0]!,
      id: memberId ?? '__new__',
      order: 0
    }
    reordered.splice(index, 0, placeholder)
    const reorder = reordered.map((item, position) => ({
      id: item.id,
      order: (position + 1) * ORDER_STEP
    }))
    return {
      order: (index + 1) * ORDER_STEP,
      ...(memberId ? { memberId } : {}),
      reorder
    }
  }
  return { order: ORDER_STEP, reorder: [] }
}

/** 计算移动节点（含跨目录、同级重排）所需的 patch 列表。 */
export function computeMovePatch(
  nodes: WorkNode[],
  nodeId: string,
  newParentId?: string | null,
  targetIndex?: number
): NodeOrderPatch[] {
  const check = canMoveNode(nodes, nodeId, newParentId)
  if (!check.ok) throw new Error(check.reason ?? '无法移动节点')
  const node = nodes.find((item) => item.id === nodeId)!
  const parentId = newParentId ?? undefined
  const siblings = childrenOf(nodes, node.workId, parentId).filter((item) => item.id !== nodeId)
  let insertion: InsertOrderResult
  if (targetIndex === undefined) {
    const order = siblings.length === 0 ? ORDER_STEP : Math.max(...siblings.map((item) => item.order)) + ORDER_STEP
    insertion = { order, reorder: [] }
  } else {
    insertion = insertOrder(siblings, targetIndex)
  }
  const patches: NodeOrderPatch[] = []
  for (const item of insertion.reorder) {
    if (item.id === nodeId) continue
    patches.push({ id: item.id, order: item.order })
  }
  patches.push({
    id: nodeId,
    parentId: parentId ?? null,
    order: insertion.order
  })
  return patches
}

/** 供新建节点计算 order（不产生 patch）。 */
export function orderForNewNode(
  nodes: WorkNode[],
  workId: string,
  parentId?: string | null,
  targetIndex?: number
): number {
  const siblings = childrenOf(nodes, workId, parentId)
  if (targetIndex === undefined) {
    return siblings.length === 0 ? ORDER_STEP : Math.max(...siblings.map((item) => item.order)) + ORDER_STEP
  }
  return insertOrder(siblings, targetIndex).order
}

export function createNodeForArticle(
  article: { id: string },
  workId: string,
  options: {
    targetKind: WorkTargetKind
    parentId?: string
    order?: number
  }
): WorkNode {
  return createWorkNode({
    workId,
    nodeType: 'article',
    targetKind: options.targetKind,
    targetId: article.id,
    ...(options.parentId ? { parentId: options.parentId } : {}),
    order: options.order ?? ORDER_STEP
  })
}

/** 生成目录子树软删除的节点与文章实体 patch；重复调用幂等。 */
export function softDeleteSubtreePatches(
  nodes: WorkNode[],
  nodeId: string,
  at: string = nowIso()
): TreeEntityPatch[] {
  const target = nodes.find((item) => item.id === nodeId)
  if (!target) return []
  const affected = collectDescendantNodes(nodes, nodeId, true)
  const patches: TreeEntityPatch[] = []
  const seenTargets = new Set<string>()
  for (const node of affected) {
    if (!node.deletedAt) {
      patches.push({ kind: 'workNode', id: node.id, set: { deletedAt: at, updatedAt: at } })
    }
    if (node.nodeType === 'article' && node.targetKind && node.targetId) {
      const key = `${node.targetKind}:${node.targetId}`
      if (!seenTargets.has(key)) {
        seenTargets.add(key)
        patches.push({
          kind: node.targetKind,
          id: node.targetId,
          set: { deletedAt: at, updatedAt: at }
        })
      }
    }
  }
  return patches
}

/** 生成恢复目录子树的 patch；仅恢复被删除的节点/实体，仍存活的后代不受影响。 */
export function restoreSubtreePatches(nodes: WorkNode[], nodeId: string): TreeEntityPatch[] {
  const target = nodes.find((item) => item.id === nodeId)
  if (!target) return []
  const affected = collectDescendantNodes(nodes, nodeId, true)
  const patches: TreeEntityPatch[] = []
  const seenTargets = new Set<string>()
  for (const node of affected) {
    const include = node.id === nodeId || Boolean(node.deletedAt)
    if (!include) continue
    if (node.deletedAt) {
      patches.push({ kind: 'workNode', id: node.id, unset: ['deletedAt'] })
      if (node.nodeType === 'article' && node.targetKind && node.targetId) {
        const key = `${node.targetKind}:${node.targetId}`
        if (!seenTargets.has(key)) {
          seenTargets.add(key)
          patches.push({ kind: node.targetKind, id: node.targetId, unset: ['deletedAt'] })
        }
      }
    }
  }
  return patches
}

/** 文章实体摘要变化时同步节点（目录标题以节点为准；文章节点无冗余字段）。 */
export function syncNodeSummary(
  node: WorkNode,
  data: { title?: string; deletedAt?: string }
): { id: string; set?: Record<string, unknown>; unset?: string[] } {
  if (node.nodeType === 'folder' && typeof data.title === 'string') {
    return { id: node.id, set: { title: data.title } }
  }
  return { id: node.id }
}
