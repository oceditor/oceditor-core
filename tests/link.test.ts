import { describe, expect, it } from 'vitest'
import { createCharacter, createDocument, createProject, createWorldEntry } from '../src/model/factories'
import { applyCommit } from '../src/services/mutation'
import { computeBacklinks, extractLinks, findRenameImpacts, resolveText } from '../src/services/link'

function projectWithData() {
  const project = createProject({ name: '双链测试' })
  const character = createCharacter({ name: '艾琳' })
  const entry = createWorldEntry({ categoryId: project.settings.categories[0]!.id, title: '风语森林' })
  const doc = createDocument({ title: '第一章' })
  const next = applyCommit(project, {
    baseRevision: project.revision,
    puts: [
      { kind: 'character', entity: character },
      { kind: 'worldEntry', entity: entry },
      { kind: 'document', entity: doc }
    ],
    deletes: []
  })
  return { project: next, character, entry, doc }
}

describe('双链服务', () => {
  it('解析 [[条目]] 与 @角色', () => {
    const links = extractLinks('在 [[风语森林]] 遇见了 @艾琳，她来自 @艾琳 的故乡。')
    expect(links.filter((l) => l.type === 'wiki')).toHaveLength(1)
    expect(links.filter((l) => l.type === 'mention')).toHaveLength(2)
  })

  it('按标题与别名解析到实体', () => {
    const { project, character } = projectWithData()
    const refs = resolveText(project, '[[风语森林]] @艾琳')
    expect(refs.map((r) => r.id)).toContain(character.id)
    expect(refs.some((r) => r.kind === 'worldEntry')).toBe(true)
  })

  it('计算反链并统计出现次数', () => {
    const { project, character, entry } = projectWithData()
    const updated = {
      ...project,
      entities: {
        ...project.entities,
        characters: project.entities.characters.map((c) =>
          c.id === character.id
            ? { ...c, bioText: '我来自 [[风语森林]]，也守护 [[风语森林]]。', summary: '来自 @艾琳 的故乡' }
            : c
        ),
        worldEntries: project.entities.worldEntries.map((e) =>
          e.id === entry.id ? { ...e, bodyText: '@艾琳 曾在森林中迷路' } : e
        )
      }
    }
    const groups = computeBacklinks(updated)
    const entryGroup = groups.find((g) => g.target.id === entry.id)
    expect(entryGroup?.sources.some((s) => s.id === character.id && s.count === 2)).toBe(true)
  })

  it('重命名前给出引用影响清单', () => {
    const { project, character, entry } = projectWithData()
    const updated = {
      ...project,
      entities: {
        ...project.entities,
        characters: project.entities.characters.map((c) =>
          c.id === character.id ? { ...c, bioText: '来自 [[风语森林]]' } : c
        )
      }
    }
    const impacts = findRenameImpacts(updated, entry.title)
    expect(impacts.some((i) => i.id === character.id && i.count === 1)).toBe(true)
  })
})
