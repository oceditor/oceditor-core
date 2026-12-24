import type {
  ChartDimension,
  ChartEntry,
  ChartTemplate,
  Currency,
  DocumentDoc,
  EntityKind,
  Project,
  WorkNode,
  WorldEntry
} from '../schema'
import type { ContentNodeSummary } from './contentTypes'
import { truncate, normalizeTitle } from '../utils/text'
import { extractLinkMentions } from '../services/link'
import { richTextToPlain } from '../services/contentCommit'
import { ARTICLE_KINDS, isArticleKind } from './contentStoreCore'

export interface ContentIndexRow {
  projectId: string
  kind: EntityKind
  id: string
  title: string
  summary: string
  status: string
  tags: string[]
  categoryId: string
  wordCount: number
  updatedAt: string
  revision: number
  deletedAt?: string
  workId?: string
  parentKey?: string
  order?: number
  nodeType?: string
  targetKind?: string
  targetId?: string
  targetTitle?: string
  targetSummary?: string
  targetStatus?: string
  targetTags?: string[]
  targetCategoryId?: string
  targetWordCount?: number
  targetUpdatedAt?: string
  targetRevision?: number
  targetDeletedAt?: string
  targetCurrency?: Currency
  currencyJson?: Currency
  templateId?: string
  chartTargetKey?: string
  dimensions?: ChartDimension[]
}

export interface LinkIndexRow {
  projectId: string
  targetKey: string
  sourceKind: string
  sourceId: string
  sourceTitle: string
}

function rowBase(projectId: string, kind: EntityKind, entity: { id: string; updatedAt: string; revision: number; deletedAt?: string }): ContentIndexRow {
  return {
    projectId,
    kind,
    id: entity.id,
    title: '',
    summary: '',
    status: '',
    tags: [],
    categoryId: '',
    wordCount: 0,
    updatedAt: entity.updatedAt,
    revision: entity.revision,
    ...(entity.deletedAt ? { deletedAt: entity.deletedAt } : {})
  }
}

export function buildArticleIndexRow(
  projectId: string,
  kind: 'document' | 'worldEntry' | 'currency' | 'chart',
  entity: DocumentDoc | WorldEntry | Currency | ChartEntry
): ContentIndexRow {
  const row = rowBase(projectId, kind, entity)
  if (kind === 'document') {
    const doc = entity as DocumentDoc
    row.title = doc.title
    row.summary = truncate(doc.summary || doc.contentText, 160)
    row.status = doc.status
    row.tags = doc.tags ?? []
    row.wordCount = doc.wordCount
    return row
  }
  if (kind === 'worldEntry') {
    const entry = entity as WorldEntry
    row.title = entry.title
    row.summary = truncate(entry.summary || entry.bodyText, 160)
    row.status = entry.status
    row.tags = entry.tags ?? []
    row.categoryId = entry.categoryId ?? ''
    row.wordCount = entry.bodyText.length
    return row
  }
  if (kind === 'currency') {
    const currency = entity as Currency
    row.title = currency.title
    row.summary = truncate(currency.description || currency.bodyText, 160)
    row.status = currency.status
    row.tags = currency.tags ?? []
    row.wordCount = currency.bodyText.length
    row.currencyJson = structuredClone(currency)
    return row
  }
  const chart = entity as ChartEntry
  row.title = chart.title
  row.summary = truncate(chart.note, 160)
  row.status = chart.status
  row.tags = chart.tags ?? []
  row.wordCount = Object.keys(chart.values ?? {}).length
  row.templateId = chart.templateId ?? ''
  row.chartTargetKey = chart.target ? `${chart.target.kind}:${chart.target.id}` : ''
  if (chart.target) {
    row.targetKind = chart.target.kind
    row.targetId = chart.target.id
  }
  return row
}

export function buildWorkIndexRow(projectId: string, work: Project['entities']['works'][number]): ContentIndexRow {
  const row = rowBase(projectId, 'work', work)
  row.title = work.title
  row.summary = work.description
  row.status = work.status
  row.order = work.order
  return row
}

export function buildChartTemplateIndexRow(projectId: string, template: ChartTemplate): ContentIndexRow {
  const row = rowBase(projectId, 'chartTemplate', template)
  row.title = template.title
  row.summary = template.description
  row.status = template.status
  row.tags = template.tags ?? []
  row.dimensions = structuredClone(template.dimensions)
  return row
}

export function buildNodeIndexRow(projectId: string, node: WorkNode, target?: ContentIndexRow): ContentIndexRow {
  const row = rowBase(projectId, 'workNode', node)
  row.title = node.title ?? ''
  row.summary = node.description ?? ''
  row.workId = node.workId
  row.parentKey = node.parentId ?? ''
  row.order = node.order
  row.nodeType = node.nodeType
  if (node.nodeType === 'article') {
    row.targetKind = node.targetKind ?? ''
    row.targetId = node.targetId ?? ''
    if (target) {
      row.targetTitle = target.title
      row.targetSummary = target.summary
      row.targetStatus = target.status
      row.targetTags = target.tags
      row.targetCategoryId = target.categoryId
      row.targetWordCount = target.wordCount
      row.targetUpdatedAt = target.updatedAt
      row.targetRevision = target.revision
      if (target.deletedAt) row.targetDeletedAt = target.deletedAt
      if (node.targetKind === 'currency' && target.currencyJson) {
        row.targetCurrency = target.currencyJson
      }
    }
  }
  return row
}

/** 构建整个工程的全部 contentIndex 行（用于 DB v4 迁移与重建）。 */
export function buildContentIndexRows(projectId: string, project: Project): ContentIndexRow[] {
  const articleRows = new Map<string, ContentIndexRow>()
  const rows: ContentIndexRow[] = []
  for (const kind of ARTICLE_KINDS) {
    const list = project.entities[
      kind === 'document'
        ? 'documents'
        : kind === 'worldEntry'
          ? 'worldEntries'
          : kind === 'currency'
            ? 'currencies'
            : 'charts'
    ] as unknown as Array<DocumentDoc | WorldEntry | Currency | ChartEntry>
    for (const entity of list) {
      const row = buildArticleIndexRow(projectId, kind, entity)
      articleRows.set(`${kind}:${entity.id}`, row)
      rows.push(row)
    }
  }
  for (const work of project.entities.works ?? []) rows.push(buildWorkIndexRow(projectId, work))
  for (const template of project.entities.chartTemplates ?? []) {
    rows.push(buildChartTemplateIndexRow(projectId, template))
  }
  for (const node of project.entities.workNodes ?? []) {
    const target =
      node.targetKind && node.targetId ? articleRows.get(`${node.targetKind}:${node.targetId}`) : undefined
    rows.push(buildNodeIndexRow(projectId, node, target))
  }
  return rows
}

export function indexRowToSummary(row: ContentIndexRow, childCount = 0): ContentNodeSummary {
  if (row.kind === 'workNode') {
    if (row.nodeType === 'folder') {
      return {
        nodeId: row.id,
        workId: row.workId ?? '',
        nodeType: 'folder',
        ...(row.parentKey ? { parentId: row.parentKey } : {}),
        order: row.order ?? 0,
        title: row.title || '未命名目录',
        ...(row.summary ? { summary: row.summary } : {}),
        childCount,
        updatedAt: row.updatedAt,
        revision: row.revision,
        nodeRevision: row.revision,
        ...(row.deletedAt ? { deletedAt: row.deletedAt } : {})
      }
    }
    return {
      nodeId: row.id,
      workId: row.workId ?? '',
      nodeType: 'article',
      ...(row.parentKey ? { parentId: row.parentKey } : {}),
      order: row.order ?? 0,
      ...(row.targetKind ? { targetKind: row.targetKind as ContentNodeSummary['targetKind'] } : {}),
      ...(row.targetId ? { targetId: row.targetId } : {}),
      title: row.targetTitle || row.title || '（已丢失的文章）',
      ...(row.targetSummary ? { summary: row.targetSummary } : {}),
      ...(row.targetStatus ? { status: row.targetStatus } : {}),
      ...(row.targetTags ? { tags: row.targetTags } : {}),
      ...(row.targetCategoryId ? { categoryId: row.targetCategoryId } : {}),
      ...(row.targetWordCount !== undefined ? { wordCount: row.targetWordCount } : {}),
      childCount,
      updatedAt: row.targetUpdatedAt || row.updatedAt,
      revision: row.targetRevision ?? row.revision,
      nodeRevision: row.revision,
      ...(row.targetCurrency ? { currency: structuredClone(row.targetCurrency) } : {}),
      ...(row.deletedAt || row.targetDeletedAt ? { deletedAt: row.deletedAt ?? row.targetDeletedAt } : {})
    }
  }
  if (isArticleKind(row.kind)) {
    return {
      nodeId: '',
      workId: '',
      nodeType: 'article',
      order: 0,
      targetKind: row.kind,
      targetId: row.id,
      title: row.title,
      ...(row.summary ? { summary: row.summary } : {}),
      ...(row.status ? { status: row.status } : {}),
      tags: row.tags ?? [],
      ...(row.categoryId ? { categoryId: row.categoryId } : {}),
      wordCount: row.wordCount,
      childCount: 0,
      updatedAt: row.updatedAt,
      revision: row.revision,
      ...(row.currencyJson ? { currency: structuredClone(row.currencyJson) } : {}),
      ...(row.deletedAt ? { deletedAt: row.deletedAt } : {})
    }
  }
  return {
    nodeId: '',
    workId: '',
    nodeType: 'article',
    order: 0,
    title: row.title,
    ...(row.summary ? { summary: row.summary } : {}),
    ...(row.status ? { status: row.status } : {}),
    tags: row.tags ?? [],
    childCount: 0,
    updatedAt: row.updatedAt,
    revision: row.revision,
    ...(row.deletedAt ? { deletedAt: row.deletedAt } : {})
  }
}

export function buildLinkRowsForEntity(projectId: string, kind: EntityKind, entity: unknown): LinkIndexRow[] {
  if (typeof entity !== 'object' || entity === null) return []
  const record = entity as Record<string, unknown>
  const id = typeof record.id === 'string' ? record.id : ''
  if (!id) return []
  const title = String(record.title ?? record.name ?? id)
  const texts: string[] = []
  const keys = new Set<string>()
  if (kind === 'document') {
    const doc = entity as DocumentDoc
    texts.push(doc.title, doc.summary, doc.contentText, richTextToPlain(doc.content))
    for (const ref of doc.entityRefs ?? []) keys.add(`${ref.kind}:${ref.id}`)
  } else if (kind === 'worldEntry') {
    const entry = entity as WorldEntry
    texts.push(entry.title, entry.summary, entry.bodyText, richTextToPlain(entry.body))
    for (const ref of entry.linkedEntityRefs ?? []) keys.add(`${ref.kind}:${ref.id}`)
  } else if (kind === 'currency') {
    const currency = entity as Currency
    texts.push(currency.title, currency.description, currency.bodyText, richTextToPlain(currency.body))
  } else if (kind === 'chart') {
    const chart = entity as ChartEntry
    texts.push(chart.title, chart.note, ...(chart.dimensions ?? []).map((item) => item.label))
  } else {
    return []
  }
  for (const text of texts) {
    if (!text) continue
    for (const mention of extractLinkMentions(text)) {
      keys.add(`title:${normalizeTitle(mention.label)}`)
    }
  }
  return Array.from(keys).map((targetKey) => ({
    projectId,
    targetKey,
    sourceKind: kind,
    sourceId: id,
    sourceTitle: title
  }))
}

export function buildLinkRowsForProject(projectId: string, project: Project): LinkIndexRow[] {
  const rows: LinkIndexRow[] = []
  for (const doc of project.entities.documents) rows.push(...buildLinkRowsForEntity(projectId, 'document', doc))
  for (const entry of project.entities.worldEntries) rows.push(...buildLinkRowsForEntity(projectId, 'worldEntry', entry))
  for (const currency of project.entities.currencies ?? []) {
    rows.push(...buildLinkRowsForEntity(projectId, 'currency', currency))
  }
  for (const chart of project.entities.charts ?? []) rows.push(...buildLinkRowsForEntity(projectId, 'chart', chart))
  return rows
}
