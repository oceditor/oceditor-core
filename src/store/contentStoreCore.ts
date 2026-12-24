import type {
  ChartEntry,
  ChartTemplate,
  Currency,
  DocumentDoc,
  EntityChangeRecord,
  Project,
  WorkNode,
  WorldEntry
} from '../schema'
import { ENTITY_KIND_TO_COLLECTION } from '../schema'
import type {
  ContentCommitBatch,
  ContentCommitResult,
  ContentListResult,
  ContentNodeSummary,
  ContentQuery,
  ContentSearchQuery,
  ContentSearchResult,
  ProjectShell,
  SearchResultItem
} from './contentTypes'
import type { Entity } from './types'
import {
  ContentRevisionConflictError,
  ContentValidationError,
  RevisionConflictError,
  StoreNotFoundError
} from './errors'
import { buildSearchDocs } from '../services/search'
import { extractLinkMentions } from '../services/link'
import {
  buildContentCommitChanges,
  applyEntityPatch,
  richTextToPlain,
  validateContentBatch
} from '../services/contentCommit'
import {
  matchesContentQuery,
  paginateSummaries,
  sortSummaries,
  summarizeEntity,
  summarizeNode
} from '../services/contentQuery'
import { countEntities } from '../services/mutation'
import { sortWorks } from '../services/works'
import { normalizeTitle, truncate } from '../utils/text'
import { nowIso } from '../utils/id'

export type ArticleEntity = DocumentDoc | WorldEntry | Currency | ChartEntry

export const ARTICLE_KINDS: Array<'document' | 'worldEntry' | 'currency' | 'chart'> = [
  'document',
  'worldEntry',
  'currency',
  'chart'
]

export function isArticleKind(kind: string): kind is 'document' | 'worldEntry' | 'currency' | 'chart' {
  return kind === 'document' || kind === 'worldEntry' || kind === 'currency' || kind === 'chart'
}

export function articleMapOf(project: Project): Map<string, ArticleEntity> {
  const map = new Map<string, ArticleEntity>()
  for (const kind of ARTICLE_KINDS) {
    const list = project.entities[ENTITY_KIND_TO_COLLECTION[kind]] as unknown as ArticleEntity[]
    for (const entity of list) map.set(`${kind}:${entity.id}`, entity)
  }
  return map
}

export function getEntityOf(
  project: Project,
  kind: keyof typeof ENTITY_KIND_TO_COLLECTION,
  id: string
): Entity | undefined {
  const list = project.entities[ENTITY_KIND_TO_COLLECTION[kind]] as unknown as Entity[] | undefined
  return list?.find((item) => item.id === id)
}

export function entityTitle(kind: string, entity: Record<string, unknown>): string {
  const candidate = entity.title ?? entity.name ?? entity.label
  if (typeof candidate === 'string' && candidate.trim()) return candidate
  return String(entity.id ?? kind)
}

function liveCount(list: Array<{ deletedAt?: string }> | undefined): number {
  return (list ?? []).filter((item) => !item.deletedAt).length
}

export function buildShell(project: Project): ProjectShell {
  const entities = project.entities
  return {
    id: project.id,
    name: project.name,
    description: project.description,
    ...(project.coverAssetId ? { coverAssetId: project.coverAssetId } : {}),
    formatVersion: 1,
    settings: structuredClone(project.settings),
    revision: project.revision,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    ...(project.access ? { access: project.access } : {}),
    works: sortWorks(entities.works ?? []).map((work) => structuredClone(work)),
    counts: {
      characters: liveCount(entities.characters),
      worldEntries: liveCount(entities.worldEntries),
      relations: liveCount(entities.relations),
      events: liveCount(entities.events),
      maps: liveCount(entities.maps),
      documents: liveCount(entities.documents),
      workNodes: liveCount(entities.workNodes),
      works: liveCount(entities.works),
      currencies: liveCount(entities.currencies),
      chartTemplates: liveCount(entities.chartTemplates),
      charts: liveCount(entities.charts)
    }
  }
}

export function childCountOf(project: Project, node: WorkNode): number {
  return (project.entities.workNodes ?? []).filter(
    (child) => !child.deletedAt && child.workId === node.workId && child.parentId === node.id
  ).length
}

export function summarizeNodeFromProject(project: Project, node: WorkNode): ContentNodeSummary {
  const articleMap = articleMapOf(project)
  const entity =
    node.nodeType === 'article' && node.targetKind && node.targetId
      ? articleMap.get(`${node.targetKind}:${node.targetId}`)
      : undefined
  return summarizeNode(node, entity, childCountOf(project, node))
}

export function summarizeArticleEntity(
  project: Project,
  kind: 'document' | 'worldEntry' | 'currency' | 'chart',
  entity: ArticleEntity
): ContentNodeSummary {
  const node = (project.entities.workNodes ?? []).find(
    (item) => !item.deletedAt && item.targetKind === kind && item.targetId === entity.id
  )
  if (node) return summarizeNodeFromProject(project, node)
  return summarizeEntity(kind, entity, { nodeId: '', workId: '', order: 0 })
}

export function buildSummariesForKeys(project: Project, keys: string[]): ContentNodeSummary[] {
  const results: ContentNodeSummary[] = []
  const nodes = project.entities.workNodes ?? []
  const articleMap = articleMapOf(project)
  const nodeById = new Map(nodes.map((node) => [node.id, node]))
  const nodeByTarget = new Map<string, WorkNode>()
  const childCounts = new Map<string, number>()
  for (const node of nodes) {
    if (!node.deletedAt && node.nodeType === 'article' && node.targetKind && node.targetId) {
      nodeByTarget.set(`${node.targetKind}:${node.targetId}`, node)
    }
    if (!node.deletedAt && node.parentId) {
      childCounts.set(node.parentId, (childCounts.get(node.parentId) ?? 0) + 1)
    }
  }
  const summarizeNodeCached = (node: WorkNode): ContentNodeSummary => {
    const articleMapLocal = articleMap
    const entity =
      node.nodeType === 'article' && node.targetKind && node.targetId
        ? articleMapLocal.get(`${node.targetKind}:${node.targetId}`)
        : undefined
    return summarizeNode(node, entity, childCounts.get(node.id) ?? 0)
  }
  const seen = new Set<string>()
  for (const key of keys) {
    const separator = key.indexOf(':')
    if (separator < 0) continue
    const kind = key.slice(0, separator)
    const id = key.slice(separator + 1)
    if (!kind || !id) continue
    if (kind === 'workNode') {
      const node = nodeById.get(id)
      if (!node) continue
      const summary = summarizeNodeCached(node)
      const dedupe = `${summary.nodeId}|${summary.targetKind ?? ''}:${summary.targetId ?? ''}`
      if (!seen.has(dedupe)) {
        seen.add(dedupe)
        results.push(summary)
      }
      continue
    }
    if (isArticleKind(kind)) {
      const entity = articleMap.get(`${kind}:${id}`)
      if (!entity) continue
      const node = nodeByTarget.get(`${kind}:${id}`)
      const summary = node
        ? summarizeNodeCached(node)
        : summarizeEntity(kind, entity, { nodeId: '', workId: '', order: 0 })
      const dedupe = `${summary.nodeId}|${summary.targetKind ?? ''}:${summary.targetId ?? ''}`
      if (!seen.has(dedupe)) {
        seen.add(dedupe)
        results.push(summary)
      }
    }
  }
  return results
}

export function collectQuerySummaries(project: Project, query: ContentQuery): ContentNodeSummary[] {
  const includeDeleted = Boolean(query.includeDeleted)
  const nodes = project.entities.workNodes ?? []
  const articleMap = articleMapOf(project)
  const items: ContentNodeSummary[] = []

  if (query.scope === 'unassigned') {
    const targeted = new Set(
      nodes
        .filter((node) => !node.deletedAt && node.nodeType === 'article' && node.targetKind && node.targetId)
        .map((node) => `${node.targetKind}:${node.targetId}`)
    )
    for (const kind of ARTICLE_KINDS) {
      if (query.kind && query.kind !== kind) continue
      const list = project.entities[ENTITY_KIND_TO_COLLECTION[kind]] as unknown as ArticleEntity[]
      for (const entity of list) {
        if (!includeDeleted && entity.deletedAt) continue
        if (targeted.has(`${kind}:${entity.id}`)) continue
        const summary = summarizeEntity(kind, entity, {
          nodeId: '',
          workId: query.workId ?? '',
          order: 0
        })
        if (query.updatedSince && summary.updatedAt < query.updatedSince) continue
        if (!matchesContentQuery(summary, query.filter)) continue
        items.push(summary)
      }
    }
    return items
  }

  const parentFilter = query.mode === 'tree' ? (query.parentId ?? undefined) : undefined
  const childCountMap = new Map<string, number>()
  for (const node of nodes) {
    if (!node.deletedAt && node.parentId) {
      childCountMap.set(node.parentId, (childCountMap.get(node.parentId) ?? 0) + 1)
    }
  }
  for (const node of nodes) {
    if (!includeDeleted && node.deletedAt) continue
    if (query.workId && node.workId !== query.workId) continue
    if (query.mode === 'tree' && (node.parentId ?? undefined) !== parentFilter) continue
    if (query.kind && node.targetKind !== query.kind) continue
    let entity: ArticleEntity | undefined
    if (node.nodeType === 'article' && node.targetKind && node.targetId) {
      entity = articleMap.get(`${node.targetKind}:${node.targetId}`)
      if (entity?.deletedAt && !includeDeleted) continue
    }
    const summary = summarizeNode(node, entity, childCountMap.get(node.id) ?? 0)
    if (query.updatedSince && summary.updatedAt < query.updatedSince) continue
    if (!matchesContentQuery(summary, query.filter)) continue
    items.push(summary)
  }
  return items
}

export function queryArticles(project: Project, query: ContentQuery): ContentListResult {
  const items = collectQuerySummaries(project, query)
  return paginateSummaries(items, query)
}

export function buildAllArticleSummaries(project: Project, includeDeleted = false): ContentNodeSummary[] {
  const items: ContentNodeSummary[] = []
  const nodes = project.entities.workNodes ?? []
  const articleMap = articleMapOf(project)
  const childCountMap = new Map<string, number>()
  for (const node of nodes) {
    if (!node.deletedAt && node.parentId) {
      childCountMap.set(node.parentId, (childCountMap.get(node.parentId) ?? 0) + 1)
    }
  }
  for (const node of nodes) {
    if (!includeDeleted && node.deletedAt) continue
    let entity: ArticleEntity | undefined
    if (node.nodeType === 'article' && node.targetKind && node.targetId) {
      entity = articleMap.get(`${node.targetKind}:${node.targetId}`)
      if (entity?.deletedAt && !includeDeleted) continue
    }
    items.push(summarizeNode(node, entity, childCountMap.get(node.id) ?? 0))
  }
  const targeted = new Set(
    nodes
      .filter((node) => !node.deletedAt && node.nodeType === 'article' && node.targetKind && node.targetId)
      .map((node) => `${node.targetKind}:${node.targetId}`)
  )
  for (const kind of ARTICLE_KINDS) {
    const list = project.entities[ENTITY_KIND_TO_COLLECTION[kind]] as unknown as ArticleEntity[]
    for (const entity of list) {
      if (!includeDeleted && entity.deletedAt) continue
      if (targeted.has(`${kind}:${entity.id}`)) continue
      items.push(summarizeEntity(kind, entity, { nodeId: '', workId: '', order: 0 }))
    }
  }
  return items
}

export interface PerformCommitResult {
  project: Project
  revision: number
  committedAt: string
  entityRevisions: Record<string, number>
  summaries: ContentNodeSummary[]
  changes: EntityChangeRecord[]
}

function collectionOf(project: Project, kind: keyof typeof ENTITY_KIND_TO_COLLECTION): Entity[] {
  return project.entities[ENTITY_KIND_TO_COLLECTION[kind]] as unknown as Entity[]
}

/** 内容增量提交：实体级乐观锁、顶层字段合并、派生字段重算、结构校验、历史 diff。 */
export function performCommitContent(
  project: Project,
  batch: ContentCommitBatch,
  committedAt: string = nowIso()
): PerformCommitResult {
  const patches = batch.patches ?? []
  const puts = batch.puts ?? []
  const deletes = batch.deletes ?? []

  if ((batch.project || batch.settings) && batch.projectBaseRevision !== project.revision) {
    throw new RevisionConflictError(batch.projectBaseRevision ?? -1, project.revision)
  }

  const beforeMap = new Map<string, Entity | undefined>()
  const touched: string[] = []
  const touch = (kind: string, id: string): string => {
    const key = `${kind}:${id}`
    if (!touched.includes(key)) touched.push(key)
    return key
  }

  for (const patch of patches) {
    const existing = getEntityOf(project, patch.kind, patch.id)
    if (!existing) throw new StoreNotFoundError(patch.kind, patch.id)
    if (existing.revision !== patch.baseRevision) {
      throw new ContentRevisionConflictError(patch.kind, patch.id, patch.baseRevision, existing.revision)
    }
    beforeMap.set(touch(patch.kind, patch.id), structuredClone(existing))
  }
  for (const del of deletes) {
    const existing = getEntityOf(project, del.kind, del.id)
    if (!existing) throw new StoreNotFoundError(del.kind, del.id)
    if (existing.revision !== del.baseRevision) {
      throw new ContentRevisionConflictError(del.kind, del.id, del.baseRevision, existing.revision)
    }
    beforeMap.set(touch(del.kind, del.id), structuredClone(existing))
  }
  for (const put of puts) {
    const existing = getEntityOf(project, put.kind, put.entity.id)
    beforeMap.set(touch(put.kind, put.entity.id), existing ? structuredClone(existing) : undefined)
  }

  const issues = validateContentBatch(project, { ...batch, patches, puts, deletes })
  if (issues.length > 0) throw new ContentValidationError(issues)

  const revision = project.revision + 1
  const next = structuredClone(project) as Project
  if (batch.settings) next.settings = { ...next.settings, ...batch.settings }
  if (batch.project) {
    const patch = batch.project
    if (typeof patch.name === 'string' && patch.name.trim()) next.name = patch.name.trim()
    if (typeof patch.description === 'string') next.description = patch.description
    if (patch.coverAssetId === null) delete next.coverAssetId
    else if (typeof patch.coverAssetId === 'string') next.coverAssetId = patch.coverAssetId
  }

  const afterMap = new Map<string, Entity | undefined>()

  for (const put of puts) {
    const key = `${put.kind}:${put.entity.id}`
    const entity = {
      ...structuredClone(put.entity),
      revision,
      updatedAt: committedAt
    } as Entity
    const list = collectionOf(next, put.kind)
    const index = list.findIndex((item) => item.id === entity.id)
    if (index >= 0) list[index] = entity
    else list.push(entity)
    afterMap.set(key, structuredClone(entity))
  }

  for (const patch of patches) {
    const key = `${patch.kind}:${patch.id}`
    const list = collectionOf(next, patch.kind)
    const index = list.findIndex((item) => item.id === patch.id)
    if (index < 0) throw new StoreNotFoundError(patch.kind, patch.id)
    const merged = applyEntityPatch(list[index]!, patch, committedAt) as unknown as Record<string, unknown>
    const entity = { ...merged, id: patch.id, revision, updatedAt: committedAt } as unknown as Entity
    list[index] = entity
    afterMap.set(key, structuredClone(entity))
  }

  for (const del of deletes) {
    const key = `${del.kind}:${del.id}`
    const list = collectionOf(next, del.kind)
    const index = list.findIndex((item) => item.id === del.id)
    if (index >= 0) list.splice(index, 1)
    afterMap.set(key, undefined)
  }

  next.revision = revision
  next.updatedAt = committedAt

  const changes = buildContentCommitChanges(beforeMap, afterMap, next.settings)
  if (batch.settings) changes.push({ kind: 'settings', id: 'settings', label: '工程设置', action: 'modified' })
  if (batch.project) changes.push({ kind: 'meta', id: 'meta', label: '工程信息', action: 'modified' })

  const entityRevisions: Record<string, number> = {}
  for (const key of touched) {
    if (afterMap.get(key)) entityRevisions[key] = revision
  }
  const summaries = buildSummariesForKeys(next, touched)

  return { project: next, revision, committedAt, entityRevisions, summaries, changes }
}

export function encodeOffsetCursor(offset: number): string {
  const json = JSON.stringify({ o: offset })
  let binary = ''
  for (const byte of new TextEncoder().encode(json)) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

export function decodeOffsetCursor(cursor: string): number {
  try {
    const padded = cursor.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(cursor.length / 4) * 4, '=')
    const binary = atob(padded)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as { o?: number }
    if (typeof parsed.o !== 'number' || !Number.isFinite(parsed.o) || parsed.o < 0) return 0
    return Math.floor(parsed.o)
  } catch {
    return 0
  }
}

export function searchArticlesInProject(
  project: Project,
  query: ContentSearchQuery
): ContentSearchResult {
  const needle = query.q.trim().toLowerCase()
  if (!needle) return { items: [] }
  const docs = buildSearchDocs(project)
  const articleMap = articleMapOf(project)
  const nodes = project.entities.workNodes ?? []
  const scored: Array<{ item: SearchResultItem; score: number }> = []

  for (const doc of docs) {
    if (query.kind && doc.kind !== query.kind) continue
    if (!isArticleKind(doc.kind) && query.workId) continue
    const haystack = [doc.title, doc.subtitle, doc.text, doc.tags]
    if (!haystack.some((piece) => piece.toLowerCase().includes(needle))) continue
    const entity = articleMap.get(`${doc.kind}:${doc.refId}`)
    if (!entity) continue
    let workId: string | undefined
    let nodeId: string | undefined
    if (query.workId) {
      const node = nodes.find(
        (item) => !item.deletedAt && item.targetKind === doc.kind && item.targetId === doc.refId
      )
      if (!node || node.workId !== query.workId) continue
      workId = node.workId
      nodeId = node.id
    } else if (isArticleKind(doc.kind)) {
      const node = nodes.find(
        (item) => !item.deletedAt && item.targetKind === doc.kind && item.targetId === doc.refId
      )
      if (node) {
        workId = node.workId
        nodeId = node.id
      }
    }
    let score = 0
    if (doc.title.toLowerCase().includes(needle)) score += 5
    if (doc.subtitle.toLowerCase().includes(needle)) score += 2
    if (doc.tags.toLowerCase().includes(needle)) score += 1
    if (doc.text.toLowerCase().includes(needle)) score += 1
    scored.push({
      score,
      item: {
        kind: doc.kind,
        id: doc.refId,
        title: doc.title,
        snippet: truncate([doc.subtitle, doc.text].filter(Boolean).join(' · '), 120),
        updatedAt: entity.updatedAt,
        ...(workId ? { workId } : {}),
        ...(nodeId ? { nodeId } : {})
      }
    })
  }

  scored.sort(
    (a, b) => b.score - a.score || b.item.updatedAt.localeCompare(a.item.updatedAt) || a.item.id.localeCompare(b.item.id)
  )
  const limit = Math.max(1, Math.min(100, Math.floor(query.limit ?? 30)))
  const offset = query.cursor ? decodeOffsetCursor(query.cursor) : 0
  const page = scored.slice(offset, offset + limit)
  const hasMore = scored.length > offset + limit
  return {
    items: page.map((entry) => entry.item),
    ...(hasMore ? { nextCursor: encodeOffsetCursor(offset + limit) } : {})
  }
}

export function findArticleTitle(
  project: Project,
  kind: string,
  id: string
): string | undefined {
  if (!(kind in ENTITY_KIND_TO_COLLECTION)) return undefined
  const list = project.entities[ENTITY_KIND_TO_COLLECTION[kind as keyof typeof ENTITY_KIND_TO_COLLECTION]] as
    | unknown[]
    | undefined
  const found = (list ?? []).find((item) => (item as { id?: string }).id === id) as
    | Record<string, unknown>
    | undefined
  if (!found) return undefined
  return entityTitle(kind, found)
}

interface BacklinkSourceDoc {
  kind: 'document' | 'worldEntry' | 'currency' | 'chart'
  id: string
  refs: Array<{ kind: string; id: string }>
  texts: string[]
}

function collectArticleSources(project: Project): BacklinkSourceDoc[] {
  const sources: BacklinkSourceDoc[] = []
  for (const doc of project.entities.documents) {
    if (doc.deletedAt) continue
    sources.push({
      kind: 'document',
      id: doc.id,
      refs: doc.entityRefs ?? [],
      texts: [doc.title, doc.summary, doc.contentText]
    })
  }
  for (const entry of project.entities.worldEntries) {
    if (entry.deletedAt) continue
    sources.push({
      kind: 'worldEntry',
      id: entry.id,
      refs: entry.linkedEntityRefs ?? [],
      texts: [entry.title, entry.summary, entry.bodyText]
    })
  }
  for (const currency of project.entities.currencies ?? []) {
    if (currency.deletedAt) continue
    sources.push({
      kind: 'currency',
      id: currency.id,
      refs: [],
      texts: [currency.title, currency.code ?? '', currency.description, currency.bodyText]
    })
  }
  for (const chart of project.entities.charts ?? []) {
    if (chart.deletedAt) continue
    sources.push({
      kind: 'chart',
      id: chart.id,
      refs: [],
      texts: [chart.title, chart.note, ...chart.dimensions.map((item) => item.label)]
    })
  }
  return sources
}

export function buildBacklinks(
  project: Project,
  target: { kind: string; id?: string; title?: string }
): ContentNodeSummary[] {
  const title = target.title ?? (target.id ? findArticleTitle(project, target.kind, target.id) : undefined)
  const normalizedTitle = title ? normalizeTitle(title) : ''
  const articleMap = articleMapOf(project)
  const nodes = project.entities.workNodes ?? []
  const results: ContentNodeSummary[] = []
  const seen = new Set<string>()

  for (const source of collectArticleSources(project)) {
    if (source.kind === target.kind && source.id === target.id) continue
    let matched = false
    if (target.id) {
      matched = source.refs.some((ref) => ref.kind === target.kind && ref.id === target.id)
    }
    if (!matched && normalizedTitle) {
      const texts = [
        ...source.texts,
        source.kind === 'document'
          ? richTextToPlain((articleMap.get(`${source.kind}:${source.id}`) as DocumentDoc | undefined)?.content)
          : source.kind === 'worldEntry'
            ? richTextToPlain((articleMap.get(`${source.kind}:${source.id}`) as WorldEntry | undefined)?.body)
            : source.kind === 'currency'
              ? richTextToPlain((articleMap.get(`${source.kind}:${source.id}`) as Currency | undefined)?.body)
              : ''
      ]
      for (const text of texts) {
        if (!text) continue
        if (text.toLowerCase().includes(normalizedTitle)) {
          matched = true
          break
        }
        const mentions = extractLinkMentions(text)
        if (mentions.some((mention) => mention.normalized === normalizedTitle)) {
          matched = true
          break
        }
      }
    }
    if (!matched) continue
    const key = `${source.kind}:${source.id}`
    if (seen.has(key)) continue
    seen.add(key)
    const entity = articleMap.get(key)
    if (!entity) continue
    const node = nodes.find(
      (item) => !item.deletedAt && item.targetKind === source.kind && item.targetId === source.id
    )
    if (node) {
      results.push(summarizeNodeFromProject(project, node))
    } else {
      results.push(summarizeEntity(source.kind, entity, { nodeId: '', workId: '', order: 0 }))
    }
  }
  return results.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

export function shellCounts(project: Project): ProjectShell['counts'] {
  return buildShell(project).counts
}

export function sortedLiveWorkNodes(project: Project, workId?: string): WorkNode[] {
  const nodes = (project.entities.workNodes ?? []).filter(
    (node) => !node.deletedAt && (!workId || node.workId === workId)
  )
  return nodes.slice().sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
}

export { countEntities, sortSummaries }
