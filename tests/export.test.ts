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

  it('导出包含作品目录、货币与五维图', () => {
    const base = sample()
    const doc = base.entities.documents[0]!
    base.entities.workNodes.push({
      id: 'nod_export0000000000000000000a',
      workId: 'wrk_default_novel',
      nodeType: 'article',
      targetKind: 'document',
      targetId: doc.id,
      order: 1024,
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
      revision: 1
    })
    base.entities.currencies.push({
      id: 'cur_export0000000000000000000a',
      title: '金币',
      code: 'GOLD',
      symbol: 'G',
      description: '',
      anchors: [{ id: 'a1', type: 'currency', targetCurrencyId: 'cur_export0000000000000000000b', rate: 20 }],
      customRates: [],
      body: { type: 'doc', content: [] },
      bodyText: '',
      tags: [],
      status: 'concept',
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
      revision: 1
    })
    base.entities.currencies.push({
      id: 'cur_export0000000000000000000b',
      title: '银币',
      description: '',
      anchors: [],
      customRates: [],
      body: { type: 'doc', content: [] },
      bodyText: '',
      tags: [],
      status: 'concept',
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
      revision: 1
    })
    base.entities.chartTemplates.push({
      id: 'ctp_export0000000000000000000a',
      title: '战斗五维',
      description: '',
      dimensions: [
        { id: 'dim_1', label: '力量', max: 10, order: 0 },
        { id: 'dim_2', label: '敏捷', max: 20, order: 1 },
        { id: 'dim_3', label: '智力', max: 30, order: 2 }
      ],
      tags: [],
      status: 'concept',
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
      revision: 1
    })
    base.entities.charts.push({
      id: 'cht_export0000000000000000000a',
      title: '艾琳属性图',
      templateId: 'ctp_export0000000000000000000a',
      dimensions: [],
      values: { dim_1: 8, dim_2: 15, dim_3: 20 },
      target: { kind: 'character', id: base.entities.characters[0]!.id },
      note: '',
      tags: [],
      status: 'concept',
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
      revision: 1
    })
    const files = toMarkdown(base)
    expect(Object.keys(files).some((name) => name.startsWith('works/正文作品/'))).toBe(true)
    expect(files['works/正文作品/第一章.md']).toContain('风从 [[风语森林]] 吹来')
    expect(files['currencies/README.md']).toContain('1 金币 = 20 银币')
    expect(files['charts/README.md']).toContain('艾琳属性图')
    const html = toHtml(base)
    expect(html).toContain('<svg')
    expect(html).toContain('金币')
    expect(html).toContain('正文作品')
    const parsed = fromOce(toOce(base))
    expect(parsed.project.entities.currencies).toHaveLength(2)
    expect(parsed.project.entities.charts[0]!.values.dim_2).toBe(15)
    // 导入时旧条目（风语森林）也补建节点，文档节点保持唯一
    expect(parsed.project.entities.workNodes.some((node) => node.targetId === doc.id && node.workId === 'wrk_default_novel')).toBe(true)
    expect(parsed.project.entities.workNodes).toHaveLength(2)
  })
})
