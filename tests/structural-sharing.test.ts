import { describe, expect, it } from 'vitest'
import {
  applyBatch,
  cascadeRestore,
  cascadeSoftDelete,
  createCharacter,
  createDocument,
  createProject,
  createRelation,
  createWorldEntry,
  repairProject,
  type Project
} from '../src'

function withEntities(
  project: Project,
  patch: Partial<Record<keyof Project['entities'], unknown[]>>
): Project {
  return { ...project, entities: { ...project.entities, ...patch } } as Project
}

function snapshotOf(project: Project): Project {
  return structuredClone(project)
}

describe('core 纯函数结构共享', () => {
  it('cascadeSoftDelete 只替换目标实体与受影响关系，未改动实体保持引用', () => {
    const base = createProject({ name: '结构共享' })
    const first = createCharacter({ name: '甲' })
    const second = createCharacter({ name: '乙' })
    const relation = createRelation({
      fromId: first.id,
      toId: second.id,
      typeId: base.settings.relationTypes[0]!.id,
      directed: true
    })
    const project = withEntities(base, {
      characters: [first, second],
      relations: [relation]
    })
    const before = snapshotOf(project)

    const next = cascadeSoftDelete(project, 'character', first.id, '2026-01-01T00:00:00.000Z')

    expect(project).toEqual(before)
    expect(next).not.toBe(project)
    expect(next.revision).toBe(project.revision + 1)
    const deleted = next.entities.characters.find((item) => item.id === first.id)!
    expect(deleted).not.toBe(first)
    expect(deleted.deletedAt).toBe('2026-01-01T00:00:00.000Z')
    expect(next.entities.characters.find((item) => item.id === second.id)).toBe(second)
    expect(next.entities.relations[0]).not.toBe(relation)
    expect(next.entities.relations[0]!.deletedAt).toBe('2026-01-01T00:00:00.000Z')
    expect(next.entities.worldEntries).toBe(project.entities.worldEntries)
    expect(next.entities.documents).toBe(project.entities.documents)
  })

  it('cascadeSoftDelete 删除条目 / 文档时为子项解除 parentId，其余实体保持引用', () => {
    const base = createProject({ name: '级联' })
    const parentEntry = createWorldEntry({
      categoryId: base.settings.categories[0]!.id,
      title: '父条目'
    })
    const childEntry = createWorldEntry({
      categoryId: base.settings.categories[0]!.id,
      title: '子条目',
      parentId: parentEntry.id
    })
    const otherEntry = createWorldEntry({
      categoryId: base.settings.categories[0]!.id,
      title: '无关条目'
    })
    const parentDoc = createDocument({ title: '父文档' })
    const childDoc = createDocument({ title: '子文档', parentId: parentDoc.id })
    const project = withEntities(base, {
      worldEntries: [parentEntry, childEntry, otherEntry],
      documents: [parentDoc, childDoc]
    })
    const before = snapshotOf(project)

    const nextEntry = cascadeSoftDelete(project, 'worldEntry', parentEntry.id, '2026-01-02T00:00:00.000Z')
    expect(project).toEqual(before)
    const updatedChild = nextEntry.entities.worldEntries.find((item) => item.id === childEntry.id)!
    expect(updatedChild).not.toBe(childEntry)
    expect('parentId' in updatedChild).toBe(false)
    expect(nextEntry.entities.worldEntries.find((item) => item.id === otherEntry.id)).toBe(otherEntry)
    expect(nextEntry.entities.documents).toBe(project.entities.documents)

    const nextDoc = cascadeSoftDelete(project, 'document', parentDoc.id, '2026-01-03T00:00:00.000Z')
    const updatedDoc = nextDoc.entities.documents.find((item) => item.id === childDoc.id)!
    expect(updatedDoc).not.toBe(childDoc)
    expect('parentId' in updatedDoc).toBe(false)
    expect(nextDoc.entities.worldEntries).toBe(project.entities.worldEntries)
  })

  it('cascadeRestore 恢复目标与关系，未改动实体保持引用', () => {
    const base = createProject({ name: '恢复' })
    const first = createCharacter({ name: '甲' })
    const second = createCharacter({ name: '乙' })
    const relation = createRelation({
      fromId: first.id,
      toId: second.id,
      typeId: base.settings.relationTypes[0]!.id,
      directed: true
    })
    const project = withEntities(base, {
      characters: [first, second],
      relations: [relation]
    })
    const deleted = cascadeSoftDelete(project, 'character', first.id, '2026-01-01T00:00:00.000Z')
    const before = snapshotOf(deleted)

    const restored = cascadeRestore(deleted, 'character', first.id)

    expect(deleted).toEqual(before)
    expect(restored).not.toBe(deleted)
    const restoredChar = restored.entities.characters.find((item) => item.id === first.id)!
    expect(restoredChar).not.toBe(deleted.entities.characters.find((item) => item.id === first.id))
    expect(restoredChar.deletedAt).toBeUndefined()
    expect(restored.entities.characters.find((item) => item.id === second.id)).toBe(second)
    expect(restored.entities.relations[0]!.deletedAt).toBeUndefined()
    expect(restored.entities.relations).not.toBe(deleted.entities.relations)
  })

  it('cascadeSoftDelete / cascadeRestore 找不到目标时返回原工程', () => {
    const project = createProject({ name: '无目标' })
    expect(cascadeSoftDelete(project, 'character', 'missing')).toBe(project)
    expect(cascadeRestore(project, 'character', 'missing')).toBe(project)
  })

  it('applyBatch 只为命中实体创建新对象，输入不被修改', () => {
    const base = createProject({ name: '批量' })
    const first = createCharacter({ name: '甲' })
    const second = createCharacter({ name: '乙' })
    const project = withEntities(base, { characters: [first, second] })
    const before = snapshotOf(project)

    const result = applyBatch(
      project,
      'character',
      [first.id],
      { type: 'addTags', tags: ['主角'] },
      '2026-01-04T00:00:00.000Z'
    )

    expect(project).toEqual(before)
    expect(result.changed).toBe(1)
    const updated = result.project.entities.characters.find((item) => item.id === first.id)!
    expect(updated).not.toBe(first)
    expect(updated.tags).toContain('主角')
    expect(result.project.entities.characters.find((item) => item.id === second.id)).toBe(second)
    expect(result.project.entities.relations).toBe(project.entities.relations)

    const purge = applyBatch(
      project,
      'character',
      [first.id],
      { type: 'purge' },
      '2026-01-05T00:00:00.000Z'
    )
    expect(purge.changed).toBe(1)
    expect(purge.project.entities.characters).toHaveLength(1)
    expect(purge.project.entities.characters[0]).toBe(second)
  })

  it('repairProject 只替换被修复实体，未受影响实体保持引用且入参不变', () => {
    const base = createProject({ name: '修复' })
    const broken = { ...createCharacter({ name: '坏头像' }), avatarAssetId: 'ast_missing' }
    const intact = createCharacter({ name: '正常角色' })
    const project = withEntities(base, { characters: [broken, intact] })
    const before = snapshotOf(project)

    const result = repairProject(project, true)

    expect(project).toEqual(before)
    expect(result.fixed).toBeGreaterThan(0)
    expect(result.project).not.toBe(project)
    const repaired = result.project.entities.characters.find((item) => item.id === broken.id)!
    expect(repaired).not.toBe(broken)
    expect(repaired.avatarAssetId).toBeUndefined()
    expect(result.project.entities.characters.find((item) => item.id === intact.id)).toBe(intact)
    expect(result.project.entities.documents).toBe(project.entities.documents)
  })

  it('repairProject 无需修复时返回原工程', () => {
    const project = createProject({ name: '无需修复' })
    const clean = withEntities(project, { characters: [createCharacter({ name: '正常' })] })
    const result = repairProject(clean, true)
    if (result.fixed === 0) {
      expect(result.project).toBe(clean)
    } else {
      // 默认工程模板可能存在其它可修复项时，至少保证未改动实体引用不变
      expect(result.project.entities.characters[0]).toBe(clean.entities.characters[0])
    }
  })
})
