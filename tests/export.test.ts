import { describe, expect, it } from 'vitest'
import { createCharacter, createDocument, createProject, createWorldEntry } from '../src/model/factories'
import { applyCommit } from '../src/services/mutation'
import { toHtml } from '../src/export/toHtml'
import { toMarkdown } from '../src/export/toMarkdown'
import { fromOce, toOce } from '../src/export/toOce'
import { blocksToText } from '../src/export/renderBlocks'
import { countWords } from '../src/utils/text'

function sample() {
  const project = createProject({ name: '导出测试', description: '一个用于测试的工程' })
  const character = createCharacter({ name: '艾琳' })
  const entry = createWorldEntry({ categoryId: 'cat_geo', title: '风语森林' })
  const doc = createDocument({ title: '第一章', order: 1 })
  return applyCommit(project, {
    baseRevision: project.revision,
    puts: [
      {
        kind: 'character',
        entity: {
          ...character,
          summary: '来自 [[风语森林]] 的旅人',
          bio: {
            type: 'doc',
            content: [
              {
                type: 'paragraph',
                content: [{ type: 'text', text: '她在 @艾琳 的故乡长大。' }]
              },
              {
                type: 'heading',
                attrs: { level: 2 },
                content: [{ type: 'text', text: '经历' }]
              },
              {
                type: 'bulletList',
                content: [
                  { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: '穿越森林' }] }] }
                ]
              }
            ]
          },
          bioText: '她在 @艾琳 的故乡长大。'
        }
      },
      { kind: 'worldEntry', entity: entry },
      {
        kind: 'document',
        entity: {
          ...doc,
          content: {
            type: 'doc',
            content: [
              { type: 'paragraph', content: [{ type: 'text', text: '风从 [[风语森林]] 吹来。' }] }
            ]
          },
          contentText: '风从 [[风语森林]] 吹来。',
          wordCount: 9
        }
      }
    ],
    deletes: []
  })
}

describe('导出服务', () => {
  it('抽取纯文本与统计字数', () => {
    const project = sample()
    const character = project.entities.characters[0]!
    expect(blocksToText(character.bio)).toContain('经历')
    expect(countWords('你好 world 世界')).toBe(5)
  })

  it('Markdown 导出包含全部实体', () => {
    const files = toMarkdown(sample())
    expect(Object.keys(files).some((f) => f.startsWith('characters/'))).toBe(true)
    expect(files['documents/01-第一章.md']).toContain('风从 [[风语森林]] 吹来')
    expect(files['README.md']).toContain('导出测试')
  })

  it('HTML 导出可独立打开', () => {
    const html = toHtml(sample())
    expect(html).toContain('<!doctype html>')
    expect(html).toContain('艾琳')
    expect(html).toContain('风语森林')
  })

  it('.oce 工程包可往返', () => {
    const project = sample()
    const bytes = toOce(project, [{ path: 'assets/a.png', bytes: new Uint8Array([1, 2, 3]) }])
    const parsed = fromOce(bytes)
    expect(parsed.project.id).toBe(project.id)
    expect(parsed.project.entities.characters).toHaveLength(1)
    expect(parsed.assets).toHaveLength(1)
  })
})
