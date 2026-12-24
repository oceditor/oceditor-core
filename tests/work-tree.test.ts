import { describe, expect, it } from 'vitest'
import type { WorkNode } from '../src/schema'
import {
  ORDER_STEP,
  buildTree,
  canMoveNode,
  childrenOf,
  collectDescendantNodes,
  computeMovePatch,
  insertOrder,
  orderForNewNode,
  restoreSubtreePatches,
  softDeleteSubtreePatches
} from '../src/services/workTree'
import { WORK_KIND_DEFS, assertTargetKindAllowed, defaultViewsForKind, isTargetKindAllowed } from '../src/services/works'
import { createFolderNode, createProject } from '../src/model/factories'

const T = '2026-01-01T00:00:00.000Z'
function node(partial: Partial<WorkNode> & { id: string }): WorkNode {
  return {
    workId: 'wrk_default_novel',
    nodeType: 'article',
    targetKind: 'document',
    targetId: `doc_${partial.id.slice(4)}`,
    order: ORDER_STEP,
    createdAt: T,
    updatedAt: T,
    revision: 1,
    ...partial
  } as WorkNode
}

describe('作品类型定义', () => {
  it('默认工程带两个默认作品与空的新集合', () => {
    const project = createProject({ name: '测试' })
    expect(project.entities.works.map((w) => w.id)).toEqual(['wrk_default_worldbook', 'wrk_default_novel'])
    expect(project.entities.workNodes).toEqual([])
    expect(project.entities.currencies).toEqual([])
    expect(project.entities.chartTemplates).toEqual([])
    expect(project.entities.charts).toEqual([])
    expect(project.entities.works[0]!.views.length).toBeGreaterThanOrEqual(2)
  })

  it('按作品 kind 限制可放入的条目类型', () => {
    expect(isTargetKindAllowed('worldbook', 'currency')).toBe(true)
    expect(isTargetKindAllowed('worldbook', 'chart')).toBe(true)
    expect(isTargetKindAllowed('novel', 'currency')).toBe(false)
    expect(() => assertTargetKindAllowed('novel', 'worldEntry')).toThrow()
    expect(() => assertTargetKindAllowed('worldbook', 'worldEntry')).not.toThrow()
    expect(WORK_KIND_DEFS.novel.allowedTargetKinds).toContain('document')
    expect(defaultViewsForKind('worldbook').some((v) => v.id === 'vw_currency')).toBe(true)
  })
})

describe('文章树纯函数', () => {
  const nodes: WorkNode[] = [
    node({ id: 'nod_a', order: 1024 }),
    node({ id: 'nod_b', order: 2048 }),
    node({ id: 'nod_c', order: 3072 }),
    node({ id: 'nod_f1', nodeType: 'folder', title: '第一卷', targetKind: undefined, targetId: undefined, order: 1536 }),
    node({ id: 'nod_a1', parentId: 'nod_f1', order: 1024 })
  ]

  it('构建森林并按顺序列出子节点', () => {
    expect(childrenOf(nodes, 'wrk_default_novel').map((n) => n.id)).toEqual(['nod_a', 'nod_f1', 'nod_b', 'nod_c'])
    const tree = buildTree(nodes, 'wrk_default_novel')
    const folder = tree.find((item) => item.node.id === 'nod_f1')!
    expect(folder.children.map((item) => item.node.id)).toEqual(['nod_a1'])
  })

  it('环检测与跨作品校验', () => {
    expect(canMoveNode(nodes, 'nod_f1', 'nod_a1').ok).toBe(false)
    expect(canMoveNode(nodes, 'nod_a', 'nod_a').ok).toBe(false)
    expect(canMoveNode(nodes, 'nod_a', 'nod_missing').ok).toBe(false)
    expect(canMoveNode(nodes, 'nod_a', 'nod_f1').ok).toBe(true)
    expect(canMoveNode([...nodes, node({ id: 'nod_x', workId: 'wrk_other', parentId: undefined })], 'nod_a', 'nod_x').ok).toBe(false)
    expect(collectDescendantNodes(nodes, 'nod_f1', true).map((n) => n.id)).toEqual(['nod_f1', 'nod_a1'])
  })

  it('移动到末尾与插入中间取中点，间隔不足时重排兄弟', () => {
    const append = computeMovePatch(nodes, 'nod_a', undefined, undefined)
    expect(append).toHaveLength(1)
    expect(append[0]!.order).toBe(3072 + ORDER_STEP)
    // 在 nod_f1 内末尾追加 nod_b
    const moveInside = computeMovePatch(nodes, 'nod_b', 'nod_f1')
    expect(moveInside).toEqual([{ id: 'nod_b', parentId: 'nod_f1', order: 2048 }])
    // 插入到 a(1024) 与 f1(1536) 之间 -> 1280
    const middle = computeMovePatch(nodes, 'nod_c', undefined, 1)
    expect(middle.find((p) => p.id === 'nod_c')!.order).toBe(1280)
    // 间隔不足 2 时重排兄弟
    const tight: WorkNode[] = [
      node({ id: 'nod_t1', order: 10 }),
      node({ id: 'nod_t2', order: 11 }),
      node({ id: 'nod_t3', order: 100 })
    ]
    const reorder = computeMovePatch(tight, 'nod_t3', undefined, 1)
    expect(reorder.length).toBeGreaterThan(1)
    expect(reorder.map((p) => p.id)).toEqual(expect.arrayContaining(['nod_t1', 'nod_t2', 'nod_t3']))
    expect(reorder.every((p) => p.order % ORDER_STEP === 0)).toBe(true)
    const insert = insertOrder(tight.slice(0, 2), 1)
    expect(insert.reorder.length).toBeGreaterThan(0)
    expect(orderForNewNode(nodes, 'wrk_default_novel')).toBe(3072 + ORDER_STEP)
  })

  it('目录级联软删除与恢复生成节点和实体 patch', () => {
    const del = softDeleteSubtreePatches(nodes, 'nod_f1', '2026-02-01T00:00:00.000Z')
    expect(del.map((p) => `${p.kind}:${p.id}`)).toEqual(
      expect.arrayContaining(['workNode:nod_f1', 'workNode:nod_a1', 'document:doc_a1'])
    )
    expect(del.every((p) => p.set?.deletedAt === '2026-02-01T00:00:00.000Z')).toBe(true)
    const deletedNodes = nodes.map((n) => {
      const patch = del.find((p) => p.kind === 'workNode' && p.id === n.id)
      return patch ? { ...n, deletedAt: patch.set!.deletedAt as string } : n
    })
    const restore = restoreSubtreePatches(deletedNodes, 'nod_f1')
    expect(restore.map((p) => `${p.kind}:${p.id}`)).toEqual(
      expect.arrayContaining(['workNode:nod_f1', 'workNode:nod_a1', 'document:doc_a1'])
    )
    expect(restore.every((p) => p.unset?.includes('deletedAt'))).toBe(true)
  })

  it('createFolderNode 生成目录节点', () => {
    const folder = createFolderNode({ workId: 'wrk_default_novel', title: '第二卷', order: 1024 })
    expect(folder.nodeType).toBe('folder')
    expect(folder.title).toBe('第二卷')
  })
})
