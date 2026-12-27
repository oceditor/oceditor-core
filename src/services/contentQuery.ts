import type {
  ChartEntry,
  ChartTemplate,
  Currency,
  DocumentDoc,
  EntityKind,
  Project,
  RichDoc,
  WorkNode,
  WorldEntry
} from '../schema'
import type { Entity } from '../store/types'
import type {
  ContentArticleKind,
  ContentFilterKind,
  ContentListResult,
  ContentNodeSummary,
  ContentQuery,
  ContentQueryFilter
} from '../store/contentTypes'
import { InvalidCursorError } from '../store/errors'
import { countWords, truncate } from '../utils/text'

export interface SummarizeOptions {
  nodeId?: string
  workId?: string
  parentId?: string
  order?: number
  childCount?: number
}

function richDocTextOf(doc: RichDoc | undefined): string {
  if (!doc) return ''
  const parts: string[] = []
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') return
    const record = node as Record<string, unknown>
    if (typeof record.text === 'string' && record.text) parts.push(record.text)
    if (Array.isArray(record.content)) {
      for (const child of record.content) walk(child)
    }
  }
  walk(doc)
  return parts.join('').trim()
}

function summaryOf(kind: ContentArticleKind, entity: DocumentDoc | WorldEntry | Currency | ChartEntry): {
  title: string
  summary?: string
  status?: string
  tags?: string[]
  categoryId?: string
  wordCount?: number
  updatedAt: string
  revision?: number
  deletedAt?: string
  currency?: Currency
} {
  if (kind === 'document') {
    const doc = entity as DocumentDoc
    const text = doc.summary || doc.contentText || richDocTextOf(doc.content)
    return {
      title: doc.title,
      ...(text ? { summary: truncate(text, 160) } : {}),
      status: doc.status,
      tags: doc.tags,
      wordCount: doc.wordCount,
      updatedAt: doc.updatedAt,
      revision: doc.revision,
      ...(doc.deletedAt ? { deletedAt: doc.deletedAt } : {})
    }
  }
  if (kind === 'worldEntry') {
    const entry = entity as WorldEntry
    const text = entry.summary || entry.bodyText || richDocTextOf(entry.body)
    return {
      title: entry.title,
      ...(text ? { summary: truncate(text, 160) } : {}),
      status: entry.status,
      tags: entry.tags,
      categoryId: entry.categoryId,
      wordCount: countWords(entry.bodyText),
      updatedAt: entry.updatedAt,
      revision: entry.revision,
      ...(entry.deletedAt ? { deletedAt: entry.deletedAt } : {})
    }
  }
  if (kind === 'currency') {
    const currency = entity as Currency
    const text = currency.description || currency.bodyText || richDocTextOf(currency.body)
    return {
      title: currency.title,
      ...(text ? { summary: truncate(text, 160) } : {}),
      status: currency.status,
      tags: currency.tags,
      wordCount: countWords(currency.bodyText),
      updatedAt: currency.updatedAt,
      revision: currency.revision,
      ...(currency.deletedAt ? { deletedAt: currency.deletedAt } : {}),
      currency: structuredClone(currency)
    }
  }
  const chart = entity as ChartEntry
  const text = chart.note || chart.dimensions.map((item) => item.label).join('、')
  return {
    title: chart.title,
    ...(text ? { summary: truncate(text, 160) } : {}),
    status: chart.status,
    tags: chart.tags,
    wordCount: Object.keys(chart.values).length,
    updatedAt: chart.updatedAt,
    revision: chart.revision,
    ...(chart.deletedAt ? { deletedAt: chart.deletedAt } : {})
  }
}

export function summarizeEntity(
  kind: ContentArticleKind,
  entity: DocumentDoc | WorldEntry | Currency | ChartEntry,
  options: SummarizeOptions = {}
): ContentNodeSummary {
  const base = summaryOf(kind, entity)
  return {
    nodeId: options.nodeId ?? '',
    workId: options.workId ?? '',
    nodeType: 'article',
    ...(options.parentId ? { parentId: options.parentId } : {}),
    order: options.order ?? 0,
    targetKind: kind,
    targetId: entity.id,
    ...base,
    childCount: options.childCount ?? 0
  }
}

export function summarizeNode(
  node: WorkNode,
  entity: DocumentDoc | WorldEntry | Currency | ChartEntry | undefined,
  childCount = 0
): ContentNodeSummary {
  if (node.nodeType === 'folder') {
    return {
      nodeId: node.id,
      workId: node.workId,
      nodeType: 'folder',
      ...(node.parentId ? { parentId: node.parentId } : {}),
      order: node.order,
      title: node.title?.trim() || '未命名目录',
      summary: node.description ? truncate(node.description, 160) : undefined,
      childCount,
      updatedAt: node.updatedAt,
      revision: node.revision,
      nodeRevision: node.revision,
      ...(node.deletedAt ? { deletedAt: node.deletedAt } : {})
    }
  }
  if (!entity || !node.targetKind || !node.targetId) {
    return {
      nodeId: node.id,
      workId: node.workId,
      nodeType: 'article',
      ...(node.parentId ? { parentId: node.parentId } : {}),
      order: node.order,
      targetKind: node.targetKind,
      targetId: node.targetId,
      title: node.title?.trim() || '（已丢失的文章）',
      childCount,
      updatedAt: node.updatedAt,
      revision: node.revision,
      nodeRevision: node.revision,
      ...(node.deletedAt ? { deletedAt: node.deletedAt } : {})
    }
  }
  const base = summarizeEntity(node.targetKind, entity, {
    nodeId: node.id,
    workId: node.workId,
    ...(node.parentId ? { parentId: node.parentId } : {}),
    order: node.order,
    childCount
  })
  return {
    ...base,
    nodeRevision: node.revision,
    ...(node.deletedAt ? { deletedAt: node.deletedAt } : {})
  }
}

function includesText(haystack: string, needle: string): boolean {
  return haystack.toLowerCase().includes(needle.toLowerCase())
}

export function matchesContentQuery(summary: ContentNodeSummary, filter?: ContentQueryFilter): boolean {
  if (!filter) return true
  if (filter.statuses && filter.statuses.length > 0) {
    if (!summary.status || !filter.statuses.includes(summary.status)) return false
  }
  if (filter.tags && filter.tags.length > 0) {
    const tags = summary.tags ?? []
    if (!filter.tags.some((tag) => tags.includes(tag))) return false
  }
  if (filter.categories && filter.categories.length > 0) {
    if (!summary.categoryId || !filter.categories.includes(summary.categoryId)) return false
  }
  if (filter.nodeTypes && filter.nodeTypes.length > 0) {
    if (!filter.nodeTypes.includes(summary.nodeType)) return false
  }
  if (filter.targetKinds && filter.targetKinds.length > 0) {
    const kind: ContentFilterKind | undefined =
      summary.nodeType === 'folder' ? 'folder' : summary.targetKind
    if (!kind || !filter.targetKinds.includes(kind)) return false
  }
  if (filter.text && filter.text.trim()) {
    const needle = filter.text.trim()
    const currency = summary.currency
    const pieces = [
      summary.title,
      summary.summary ?? '',
      ...(summary.tags ?? []),
      currency?.code ?? '',
      currency?.symbol ?? '',
      ...(currency?.anchors.map((anchor) => (anchor.type === 'item' ? anchor.name : '')) ?? [])
    ]
    if (!pieces.some((piece) => piece && includesText(piece, needle))) return false
  }
  return true
}

export type ContentSort = NonNullable<ContentQuery['sort']>

function sortValue(summary: ContentNodeSummary, sort: ContentSort): string | number {
  switch (sort) {
    case 'updatedAt':
      return summary.updatedAt
    case 'title':
      return summary.title
    case 'wordCount':
      return summary.wordCount ?? 0
    case 'manual':
    default:
      return summary.order
  }
}

export function compareContentCursor(
  a: ContentNodeSummary,
  b: ContentNodeSummary,
  sort: ContentSort = 'manual'
): number {
  if (sort === 'manual') {
    return a.order - b.order || a.nodeId.localeCompare(b.nodeId)
  }
  if (sort === 'updatedAt') {
    return b.updatedAt.localeCompare(a.updatedAt) || a.nodeId.localeCompare(b.nodeId)
  }
  if (sort === 'wordCount') {
    return (b.wordCount ?? 0) - (a.wordCount ?? 0) || a.nodeId.localeCompare(b.nodeId)
  }
  return a.title.localeCompare(b.title, 'zh-CN') || a.nodeId.localeCompare(b.nodeId)
}

export function sortSummaries(items: ContentNodeSummary[], sort: ContentSort = 'manual'): ContentNodeSummary[] {
  return [...items].sort((a, b) => compareContentCursor(a, b, sort))
}

interface CursorPayload {
  s: ContentSort
  k: string | number
  id: string
}

function toBase64Url(input: string): string {
  const bytes = new TextEncoder().encode(input)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function fromBase64Url(input: string): string {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(input.length / 4) * 4, '=')
  const binary = atob(padded)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return new TextDecoder().decode(bytes)
}

export function encodeContentCursor(
  summary: ContentNodeSummary,
  sort: ContentSort = 'manual'
): string {
  const payload: CursorPayload = { s: sort, k: sortValue(summary, sort), id: summary.nodeId }
  return toBase64Url(JSON.stringify(payload))
}

export function decodeContentCursor(cursor: string): CursorPayload {
  try {
    const parsed = JSON.parse(fromBase64Url(cursor)) as Partial<CursorPayload>
    if (
      !parsed ||
      typeof parsed.id !== 'string' ||
      !['manual', 'updatedAt', 'title', 'wordCount'].includes(parsed.s ?? '') ||
      (typeof parsed.k !== 'string' && typeof parsed.k !== 'number')
    ) {
      throw new Error('bad cursor')
    }
    return { s: parsed.s as ContentSort, k: parsed.k!, id: parsed.id }
  } catch {
    throw new InvalidCursorError(cursor)
  }
}

function cursorKeyOf(summary: ContentNodeSummary, sort: ContentSort): string | number {
  return sortValue(summary, sort)
}

function isAfterCursor(summary: ContentNodeSummary, cursor: CursorPayload): boolean {
  const sort = cursor.s
  const currentKey = cursorKeyOf(summary, sort)
  if (sort === 'manual') {
    const diff = (currentKey as number) - (cursor.k as number)
    return diff > 0 || (diff === 0 && summary.nodeId.localeCompare(cursor.id) > 0)
  }
  if (sort === 'updatedAt') {
    const a = String(currentKey)
    const b = String(cursor.k)
    const diff = b.localeCompare(a)
    return diff < 0 || (diff === 0 && summary.nodeId.localeCompare(cursor.id) > 0)
  }
  if (sort === 'wordCount') {
    const diff = (cursor.k as number) - (currentKey as number)
    return diff < 0 || (diff === 0 && summary.nodeId.localeCompare(cursor.id) > 0)
  }
  const diff = String(currentKey).localeCompare(String(cursor.k), 'zh-CN')
  return diff > 0 || (diff === 0 && summary.nodeId.localeCompare(cursor.id) > 0)
}

/** 统一排序 + 游标分页，MemoryStore/IndexedDB/Remote 共用同一语义。 */
export function paginateSummaries(
  items: ContentNodeSummary[],
  query: Pick<ContentQuery, 'sort' | 'cursor' | 'limit'>
): ContentListResult {
  const sort = query.sort ?? 'manual'
  const sorted = sortSummaries(items, sort)
  let filtered = sorted
  if (query.cursor) {
    const cursor = decodeContentCursor(query.cursor)
    filtered = sorted.filter((item) => isAfterCursor(item, cursor))
  }
  const limit = Math.max(1, Math.min(500, Math.floor(query.limit ?? 100)))
  const page = filtered.slice(0, limit)
  const hasMore = filtered.length > limit
  const last = page[page.length - 1]
  return {
    items: page,
    ...(hasMore && last ? { nextCursor: encodeContentCursor(last, sort) } : {}),
    hasMore
  }
}

export function groupSummaries(
  items: ContentNodeSummary[],
  groupBy: ContentQuery['groupBy']
): Array<{ key: string; label: string; items: ContentNodeSummary[] }> {
  if (!groupBy || groupBy === 'none') return [{ key: 'all', label: '', items }]
  if (groupBy === 'status') {
    const groups = new Map<string, ContentNodeSummary[]>()
    for (const item of items) {
      const key = item.status ?? 'none'
      const bucket = groups.get(key)
      if (bucket) bucket.push(item)
      else groups.set(key, [item])
    }
    return Array.from(groups.entries()).map(([key, list]) => ({ key, label: key === 'none' ? '未设置' : key, items: list }))
  }
  if (groupBy === 'category') {
    const groups = new Map<string, ContentNodeSummary[]>()
    for (const item of items) {
      const key = item.categoryId ?? 'none'
      const bucket = groups.get(key)
      if (bucket) bucket.push(item)
      else groups.set(key, [item])
    }
    return Array.from(groups.entries()).map(([key, list]) => ({ key, label: key === 'none' ? '未分类' : key, items: list }))
  }
  const groups = new Map<string, ContentNodeSummary[]>()
  for (const item of items) {
    const tags = item.tags && item.tags.length > 0 ? item.tags : ['未标记']
    for (const tag of tags) {
      const bucket = groups.get(tag)
      if (bucket) bucket.push(item)
      else groups.set(tag, [item])
    }
  }
  return Array.from(groups.entries()).map(([key, list]) => ({ key, label: key, items: list }))
}

function emptyDoc(): RichDoc {
  return { type: 'doc', content: [] }
}

/** metadata 视图：清空文章/条目的富文本与正文，保留标题/摘要/标签等轻量字段。 */
export function stripHeavyEntity(kind: EntityKind, entity: Entity): Entity {
  if (kind === 'document') {
    const doc = entity as DocumentDoc
    return { ...doc, content: emptyDoc(), contentText: '' }
  }
  if (kind === 'worldEntry') {
    const entry = entity as WorldEntry
    return { ...entry, body: emptyDoc(), bodyText: '' }
  }
  if (kind === 'currency') {
    const currency = entity as Currency
    return { ...currency, body: emptyDoc(), bodyText: '' }
  }
  return entity
}

/** 把工程转换成 metadata 视图（供旧页面懒加载）。 */
export function buildMetadataProject(project: Project): Project {
  const next = structuredClone(project)
  next.entities.documents = next.entities.documents.map(
    (doc) => stripHeavyEntity('document', doc) as DocumentDoc
  )
  next.entities.worldEntries = next.entities.worldEntries.map(
    (entry) => stripHeavyEntity('worldEntry', entry) as WorldEntry
  )
  // 货币/五维图/模板不裁空：workNode 会引用它们，缺了会让数据检查误判并自动修复删节点
  next.entities.currencies = (next.entities.currencies ?? []).map(
    (currency) => stripHeavyEntity('currency', currency) as Currency
  )
  next.entities.chartTemplates = next.entities.chartTemplates ?? []
  next.entities.charts = next.entities.charts ?? []
  return next
}

export function buildChartTemplateSummary(template: ChartTemplate): {
  id: string
  title: string
  dimensionLabels: string[]
} {
  return {
    id: template.id,
    title: template.title,
    dimensionLabels: template.dimensions.map((item) => item.label)
  }
}
