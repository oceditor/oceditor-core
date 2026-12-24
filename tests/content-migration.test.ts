import { describe, expect, it } from 'vitest'
import type { Project } from '../src/schema'
import { createDocument, createProject, createWorldEntry } from '../src/model/factories'
import { migrateProjectContent } from '../src/services/contentMigration'

function legacyProject(): Project {
  const base = createProject({ name: '旧工程' })
  const root = createDocument({ title: '第一卷', order: 0 })
  const chapter = createDocument({ title: '第一章', parentId: root.id, order: 0 })
  const chapter2 = createDocument({ title: '第二章', parentId: root.id, order: 0 })
  const deletedDoc = { ...createDocument({ title: '已删除章节', order: 1 }), deletedAt: '2025-01-01T00:00:00.000Z' }
  const geo = createWorldEntry({ categoryId: 'cat_geo', title: '地理总览' })
  const forest = { ...createWorldEntry({ categoryId: 'cat_geo', title: '风语森林', parentId: geo.id }), bodyText: '森林正文' }
  const trashEntry = { ...createWorldEntry({ categoryId: 'cat_other', title: '旧条目' }), deletedAt: '2025-02-01T00:00:00.000Z' }
  // 模拟旧工程：完全没有新集合
  const legacy = {
    ...base,
    entities: {
      characters: [],
      worldEntries: [geo, forest, trashEntry],
      relations: [],
      events: [],
      maps: [],
      documents: [root, chapter, chapter2, deletedDoc]
    }
  } as unknown as Project
  return legacy
}

describe('内容迁移', () => {
  it('旧工程补齐默认作品、新集合与文章树节点', () => {
    const legacy = legacyProject()
    const migrated = migrateProjectContent(legacy)
    // 不修改入参
    expect((legacy.entities as unknown as Record<string, unknown>).works).toBeUndefined()
    expect(migrated.entities.works.map((w) => w.id)).toEqual(['wrk_default_worldbook', 'wrk_default_novel'])
    expect(migrated.entities.currencies).toEqual([])
    expect(migrated.entities.chartTemplates).toEqual([])
    expect(migrated.entities.charts).toEqual([])
    expect(migrated.entities.workNodes).toHaveLength(7)
    // 正文与分类逐字节保留
    expect(migrated.entities.documents).toHaveLength(4)
    expect(migrated.entities.worldEntries[1]!.bodyText).toBe('森林正文')
    expect(migrated.entities.worldEntries[1]!.categoryId).toBe('cat_geo')
    // 层级保留
    const nodes = migrated.entities.workNodes
    const rootNode = nodes.find((n) => n.targetId === legacy.entities.documents[0]!.id)!
    const chapterNode = nodes.find((n) => n.targetId === legacy.entities.documents[1]!.id)!
    const chapter2Node = nodes.find((n) => n.targetId === legacy.entities.documents[2]!.id)!
    expect(chapterNode.parentId).toBe(rootNode.id)
    expect(chapter2Node.parentId).toBe(rootNode.id)
    expect(chapterNode.order).not.toBe(chapter2Node.order)
    const geoNode = nodes.find((n) => n.targetId === legacy.entities.worldEntries[0]!.id)!
    const forestNode = nodes.find((n) => n.targetId === legacy.entities.worldEntries[1]!.id)!
    expect(geoNode.workId).toBe('wrk_default_worldbook')
    expect(forestNode.parentId).toBe(geoNode.id)
    // 软删除状态保留
    const trashedNode = nodes.find((n) => n.targetId === legacy.entities.worldEntries[2]!.id)!
    expect(trashedNode.deletedAt).toBe('2025-02-01T00:00:00.000Z')
  })

  it('重复迁移幂等，不产生重复作品或节点', () => {
    const once = migrateProjectContent(legacyProject())
    const twice = migrateProjectContent(once)
    expect(twice.entities.works).toHaveLength(2)
    expect(twice.entities.workNodes).toHaveLength(once.entities.workNodes.length)
    expect(twice.entities.workNodes.map((n) => n.id).sort()).toEqual(
      once.entities.workNodes.map((n) => n.id).sort()
    )
    expect(twice).toEqual(once)
  })

  it('已有部分作品与节点时只补缺失部分', () => {
    const migrated = migrateProjectContent(legacyProject())
    // 模拟已迁移后又由旧客户端新增无节点文档
    const extra = { ...createDocument({ title: '旧客户端新增' }), order: 99 }
    const withExtra: Project = {
      ...migrated,
      entities: { ...migrated.entities, documents: [...migrated.entities.documents, extra] }
    }
    const next = migrateProjectContent(withExtra)
    expect(next.entities.works).toHaveLength(2)
    expect(next.entities.workNodes).toHaveLength(migrated.entities.workNodes.length + 1)
    const extraNode = next.entities.workNodes.find((n) => n.targetId === extra.id)!
    expect(extraNode.workId).toBe('wrk_default_novel')
  })
})
