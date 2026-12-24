import { describe, expect, it } from 'vitest'
import { createArticleWithNode, createChartEntry, createChartTemplate, createProject } from '../src/model/factories'
import { applyEntityPatch, richTextToPlain, validateContentBatch } from '../src/services/contentCommit'
import { ContentValidationError, ContentRevisionConflictError } from '../src/store/errors'
import { MemoryStore } from '../src/store/MemoryStore'
import type { ContentCommitBatch } from '../src/store/contentTypes'
import type { DocumentDoc, WorkNode } from '../src/schema'

function docWithText(title: string, text: string): DocumentDoc {
  return {
    id: 'doc_test0000000000000000000000',
    title,
    order: 0,
    content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] },
    contentText: text,
    wordCount: text.length,
    status: 'draft',
    tags: [],
    entityRefs: [],
    summary: '',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    revision: 1
  }
}

describe('内容增量提交纯函数', () => {
  it('applyEntityPatch 只合并提交的字段并重算派生文本与字数', () => {
    const doc = docWithText('原标题', '正文内容')
    const patched = applyEntityPatch(doc, {
      kind: 'document',
      id: doc.id,
      baseRevision: 1,
      set: {
        content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '新的正文内容' }] }] }
      }
    }) as DocumentDoc
    expect(patched.title).toBe('原标题')
    expect(patched.contentText).toBe('新的正文内容')
    expect(patched.wordCount).toBe(6)
    expect(richTextToPlain({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '你好 world' }] }] })).toBe('你好 world')
    // 提交 title 不会覆盖正文
    const renamed = applyEntityPatch(patched, {
      kind: 'document',
      id: doc.id,
      baseRevision: 2,
      set: { title: '新标题' }
    }) as DocumentDoc
    expect(renamed.title).toBe('新标题')
    expect(renamed.contentText).toBe('新的正文内容')
  })

  it('validateContentBatch 捕获环、重复 target、不允许的类型与重复绑定', () => {
    const project = createProject({ name: '校验' })
    const novel = project.entities.works.find((w) => w.id === 'wrk_default_novel')!
    const world = project.entities.works.find((w) => w.id === 'wrk_default_worldbook')!
    const a = createArticleWithNode({ workId: novel.id, targetKind: 'document', title: 'A' })
    const b = createArticleWithNode({ workId: novel.id, targetKind: 'document', title: 'B' })
    const folder1: WorkNode = {
      id: 'nod_folder0000000000000000a',
      workId: novel.id,
      nodeType: 'folder',
      title: '目录1',
      order: 1024,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      revision: 1
    }
    const folder2: WorkNode = {
      ...folder1,
      id: 'nod_folder0000000000000000b',
      title: '目录2',
      parentId: folder1.id
    }
    const badCurrencyInNovel: WorkNode = {
      ...folder1,
      id: 'nod_currency00000000000000a',
      nodeType: 'article',
      targetKind: 'currency',
      targetId: 'cur_abcdefghij',
      title: undefined
    }
    const duplicate: WorkNode = {
      ...a.node,
      id: 'nod_duplicate0000000000000a'
    }
    const template = createChartTemplate({ title: '五维' })
    const chart1 = createChartEntry({
      templateId: template.id,
      dimensions: template.dimensions,
      target: { kind: 'document', id: a.article.id }
    })
    const chart2 = createChartEntry({
      templateId: template.id,
      dimensions: template.dimensions,
      target: { kind: 'document', id: a.article.id }
    })
    const batch: ContentCommitBatch = {
      patches: [{ kind: 'workNode', id: folder1.id, baseRevision: 999, set: { parentId: folder2.id } }],
      puts: [
        { kind: 'document', entity: a.article },
        { kind: 'document', entity: b.article },
        { kind: 'workNode', entity: { ...a.node, baseRevision: 1 } as unknown as WorkNode },
        { kind: 'workNode', entity: b.node },
        { kind: 'workNode', entity: duplicate },
        { kind: 'workNode', entity: badCurrencyInNovel },
        { kind: 'work', entity: world },
        { kind: 'chartTemplate', entity: template },
        { kind: 'chart', entity: chart1 },
        { kind: 'chart', entity: chart2 }
      ],
      deletes: []
    }
    // 先放一个存在的 folder1/folder2 到工程中
    project.entities.workNodes.push(folder1, folder2)
    project.entities.works = project.entities.works.map((w) => (w.id === world.id ? { ...w } : w))
    const issues = validateContentBatch(project, batch)
    const codes = issues.map((item) => item.code)
    expect(codes).toEqual(
      expect.arrayContaining([
        'node_parent_invalid',
        'duplicate_target',
        'target_kind_not_allowed',
        'chart_binding_duplicate'
      ])
    )
  })
})

describe('MemoryStore 内容提交', () => {
  it('实体级乐观锁：同实体冲突不写入，不同实体并发都成功', async () => {
    const store = new MemoryStore()
    const meta = await store.createProject({ name: '提交测试' })
    const shell = await store.loadShell(meta.id)
    const novel = shell.works.find((w) => w.id === 'wrk_default_novel')!
    const articleA = createArticleWithNode({ workId: novel.id, targetKind: 'document', title: 'A' })
    const articleB = createArticleWithNode({ workId: novel.id, targetKind: 'document', title: 'B' })
    const first = await store.commitContent(meta.id, {
      patches: [],
      puts: [
        { kind: 'document', entity: articleA.article },
        { kind: 'workNode', entity: articleA.node },
        { kind: 'document', entity: articleB.article },
        { kind: 'workNode', entity: articleB.node }
      ],
      deletes: []
    })
    expect(first.entityRevisions[`document:${articleA.article.id}`]).toBe(first.revision)
    const baseRevisionA = first.entityRevisions[`document:${articleA.article.id}`]!
    const baseRevisionB = first.entityRevisions[`document:${articleB.article.id}`]!

    // 两个客户端同时改不同文章：第二次提交使用旧的工程 revision 也应成功
    const updatedA = await store.commitContent(meta.id, {
      patches: [{ kind: 'document', id: articleA.article.id, baseRevision: baseRevisionA, set: { title: 'A改' } }],
      puts: [],
      deletes: [],
      commit: { source: 'local' }
    })
    expect(updatedA.revision).toBe(first.revision + 1)
    const updatedB = await store.commitContent(meta.id, {
      patches: [{ kind: 'document', id: articleB.article.id, baseRevision: baseRevisionB, set: { title: 'B改' } }],
      puts: [],
      deletes: []
    })
    expect(updatedB.revision).toBe(first.revision + 2)
    expect((await store.readArticle(meta.id, 'document', articleA.article.id)).title).toBe('A改')
    expect((await store.readArticle(meta.id, 'document', articleB.article.id)).title).toBe('B改')
    // 修改后的摘要返回
    expect(updatedB.summaries.some((s) => s.targetId === articleB.article.id && s.title === 'B改')).toBe(true)

    // 同一篇文章使用过期 revision 冲突且不写入
    await expect(
      store.commitContent(meta.id, {
        patches: [{ kind: 'document', id: articleA.article.id, baseRevision: baseRevisionA, set: { title: '覆盖' } }],
        puts: [],
        deletes: []
      })
    ).rejects.toBeInstanceOf(ContentRevisionConflictError)
    expect((await store.readArticle(meta.id, 'document', articleA.article.id)).title).toBe('A改')
    // 历史记录包含字段级差异
    const commits = await store.listCommits(meta.id)
    expect(commits.some((c) => c.changes.some((ch) => ch.kind === 'document' && ch.action === 'modified'))).toBe(true)
  })

  it('结构非法批次整体拒绝', async () => {
    const store = new MemoryStore()
    const meta = await store.createProject({ name: '结构校验' })
    const shell = await store.loadShell(meta.id)
    const novel = shell.works.find((w) => w.id === 'wrk_default_novel')!
    const before = await store.loadShell(meta.id)
    const created = createArticleWithNode({ workId: novel.id, targetKind: 'document' })
    const badNode: WorkNode = {
      ...createArticleWithNode({ workId: novel.id, targetKind: 'document' }).node,
      targetKind: 'currency',
      targetId: 'cur_abcdefghij'
    }
    let caught: unknown
    try {
      await store.commitContent(meta.id, {
        patches: [],
        puts: [
          { kind: 'document', entity: created.article },
          { kind: 'workNode', entity: badNode }
        ],
        deletes: []
      })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(ContentValidationError)
    const after = await store.loadShell(meta.id)
    expect(after.revision).toBe(before.revision)
    expect(after.counts.documents).toBe(0)
  })
})
