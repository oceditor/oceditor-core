import MiniSearch, { type Options } from 'minisearch'
import type { ChartEntry, ChartTemplate, Currency, DocumentDoc, EntityKind, Project, WorldEntry } from '../schema'
import { PROJECT_EMPTY_ENTITIES } from '../model/empty'
import { DEFAULT_SETTINGS } from '../model/defaults'
import { isDeleted } from './mutation'

export interface SearchDoc {
  id: string
  kind: EntityKind
  refId: string
  title: string
  subtitle: string
  text: string
  tags: string
}

export interface SearchHit {
  kind: EntityKind
  refId: string
  title: string
  subtitle: string
  tags: string[]
  score: number
}

export type SearchIndex = MiniSearch<SearchDoc>

/** 达到该文档数后，索引会被序列化并持久化到数据源。 */
export const SEARCH_CACHE_PERSIST_THRESHOLD = 200

const INDEX_OPTIONS: Options<SearchDoc> = {
  fields: ['title', 'subtitle', 'text', 'tags'],
  storeFields: ['kind', 'refId', 'title', 'subtitle', 'tags'],
  searchOptions: {
    boost: { title: 4, subtitle: 2, tags: 1.5 },
    prefix: true,
    fuzzy: 0.2
  }
}

function entityName(project: Project, kind: EntityKind, id: string): string {
  switch (kind) {
    case 'character':
      return project.entities.characters.find((item) => item.id === id)?.name ?? id
    case 'worldEntry':
      return project.entities.worldEntries.find((item) => item.id === id)?.title ?? id
    case 'event':
      return project.entities.events.find((item) => item.id === id)?.title ?? id
    case 'map':
      return project.entities.maps.find((item) => item.id === id)?.name ?? id
    case 'document':
      return project.entities.documents.find((item) => item.id === id)?.title ?? id
    case 'relation':
      return id
    case 'work':
      return project.entities.works?.find((item) => item.id === id)?.title ?? id
    case 'workNode':
      return project.entities.workNodes?.find((item) => item.id === id)?.title ?? id
    case 'currency':
      return project.entities.currencies?.find((item) => item.id === id)?.title ?? id
    case 'chartTemplate':
      return project.entities.chartTemplates?.find((item) => item.id === id)?.title ?? id
    case 'chart':
      return project.entities.charts?.find((item) => item.id === id)?.title ?? id
  }
}

/** 构建可索引文档，覆盖所有实体类型，并排除回收站内容。 */
export function buildSearchDocs(project: Project): SearchDoc[] {
  const docs: SearchDoc[] = []
  for (const character of project.entities.characters) {
    if (character.status === 'archived' || isDeleted(character)) continue
    docs.push({
      id: `character:${character.id}`,
      kind: 'character',
      refId: character.id,
      title: character.name,
      subtitle: [character.tagline, character.aliases.join(' / ')].filter(Boolean).join(' · '),
      text: [character.summary, character.bioText].join('\n'),
      tags: character.tags.join(' ')
    })
  }
  for (const entry of project.entities.worldEntries) {
    if (entry.status === 'archived' || isDeleted(entry)) continue
    const category = project.settings.categories.find((c) => c.id === entry.categoryId)
    docs.push({
      id: `worldEntry:${entry.id}`,
      kind: 'worldEntry',
      refId: entry.id,
      title: entry.title,
      subtitle: [category?.name, entry.aliases.join(' / ')].filter(Boolean).join(' · '),
      text: [entry.summary, entry.bodyText].join('\n'),
      tags: entry.tags.join(' ')
    })
  }
  for (const doc of project.entities.documents) {
    if (isDeleted(doc)) continue
    docs.push({
      id: `document:${doc.id}`,
      kind: 'document',
      refId: doc.id,
      title: doc.title,
      subtitle: doc.status,
      text: [doc.summary, doc.contentText].join('\n'),
      tags: doc.tags.join(' ')
    })
  }
  for (const event of project.entities.events) {
    if (isDeleted(event)) continue
    docs.push({
      id: `event:${event.id}`,
      kind: 'event',
      refId: event.id,
      title: event.title,
      subtitle: event.date.display ?? `${event.date.eraId ?? ''} ${event.date.year}`,
      text: event.descriptionText,
      tags: event.tags.join(' ')
    })
  }
  for (const relation of project.entities.relations) {
    if (isDeleted(relation)) continue
    const from = entityName(project, relation.from.kind, relation.from.id)
    const to = entityName(project, relation.to.kind, relation.to.id)
    const type = project.settings.relationTypes.find((item) => item.id === relation.typeId)
    docs.push({
      id: `relation:${relation.id}`,
      kind: 'relation',
      refId: relation.id,
      title: `${from} → ${to}`,
      subtitle: [type?.name, relation.label].filter(Boolean).join(' · '),
      text: relation.notes,
      tags: relation.tags.join(' ')
    })
  }
  for (const map of project.entities.maps) {
    if (isDeleted(map)) continue
    docs.push({
      id: `map:${map.id}`,
      kind: 'map',
      refId: map.id,
      title: map.name,
      subtitle: `${map.width} × ${map.height}`,
      text: map.markers.map((marker) => `${marker.label} ${marker.notes}`).join('\n'),
      tags: ''
    })
  }
  for (const currency of project.entities.currencies ?? []) {
    if (currency.status === 'archived' || isDeleted(currency)) continue
    const anchorText = currency.anchors
      .map((anchor) =>
        anchor.type === 'currency'
          ? `锚定货币 ${anchor.targetCurrencyId} ${anchor.rate}`
          : `锚定物 ${anchor.name} ${anchor.unit ?? ''} ${anchor.quantityPerUnit}`
      )
      .join('\n')
    docs.push({
      id: `currency:${currency.id}`,
      kind: 'currency',
      refId: currency.id,
      title: currency.title,
      subtitle: [currency.code, currency.symbol].filter(Boolean).join(' · '),
      text: [currency.description, currency.bodyText, anchorText].filter(Boolean).join('\n'),
      tags: currency.tags.join(' ')
    })
  }
  const templates = project.entities.chartTemplates ?? []
  for (const template of templates) {
    if (template.status === 'archived' || isDeleted(template)) continue
    docs.push({
      id: `chartTemplate:${template.id}`,
      kind: 'chartTemplate',
      refId: template.id,
      title: template.title,
      subtitle: `${template.dimensions.length} 维`,
      text: [template.description, template.dimensions.map((item) => item.label).join(' ')].join('\n'),
      tags: template.tags.join(' ')
    })
  }
  for (const chart of project.entities.charts ?? []) {
    if (chart.status === 'archived' || isDeleted(chart)) continue
    const template = chart.templateId ? templates.find((item) => item.id === chart.templateId) : undefined
    const dimensionLabels = (template && !template.deletedAt ? template.dimensions : chart.dimensions)
      .map((item) => item.label)
      .join(' ')
    docs.push({
      id: `chart:${chart.id}`,
      kind: 'chart',
      refId: chart.id,
      title: chart.title,
      subtitle: template?.title ?? '自定义维度',
      text: [chart.note, dimensionLabels, template?.title ?? ''].join('\n'),
      tags: chart.tags.join(' ')
    })
  }
  return docs
}

export function createSearchIndex(docs: SearchDoc[]): SearchIndex {
  const index = new MiniSearch<SearchDoc>(INDEX_OPTIONS)
  index.addAll(docs)
  return index
}

export function buildSearchIndex(project: Project): SearchIndex {
  return createSearchIndex(buildSearchDocs(project))
}

export function serializeSearchIndex(index: SearchIndex): string {
  return JSON.stringify(index.toJSON())
}

export function deserializeSearchIndex(payload: string): SearchIndex {
  return MiniSearch.loadJSON<SearchDoc>(payload, INDEX_OPTIONS)
}

/** 增量写入/更新文档，避免每次提交整棵重建。 */
export function upsertSearchDocs(index: SearchIndex, docs: SearchDoc[]): void {
  for (const doc of docs) {
    if (index.has(doc.id)) index.discard(doc.id)
    index.add(doc)
  }
}

export function removeSearchDocs(index: SearchIndex, ids: string[]): void {
  for (const id of ids) {
    if (index.has(id)) index.discard(id)
  }
}

export function searchEntities(
  index: SearchIndex,
  query: string,
  options: { kinds?: EntityKind[]; limit?: number } = {}
): SearchHit[] {
  const trimmed = query.trim()
  if (!trimmed) return []
  const results = index.search(trimmed, {
    ...(options.kinds && options.kinds.length > 0 ? { filter: (r) => options.kinds!.includes(r.kind as EntityKind) } : {})
  })
  const limit = options.limit ?? 30
  return results.slice(0, limit).map((result) => ({
    kind: result.kind as EntityKind,
    refId: result.refId as string,
    title: result.title as string,
    subtitle: result.subtitle as string,
    tags: String(result.tags ?? '')
      .split(' ')
      .filter(Boolean),
    score: result.score
  }))
}

/** 本地分片索引：按实体 id 稳定映射到 16 个分片之一。 */
export const SEARCH_SHARD_COUNT = 16

export function shardOf(id: string, count: number = SEARCH_SHARD_COUNT): number {
  let hash = 0
  for (let i = 0; i < id.length; i += 1) {
    hash = (hash * 31 + id.charCodeAt(i)) >>> 0
  }
  return hash % count
}

export function createSearchShard(docs: SearchDoc[]): string {
  return serializeSearchIndex(createSearchIndex(docs))
}

export function searchShardDocs(
  payload: string,
  query: string,
  options: { kinds?: EntityKind[]; limit?: number } = {}
): SearchHit[] {
  if (!payload) return []
  return searchEntities(deserializeSearchIndex(payload), query, options)
}

/** 合并多个分片（或分片查询结果）的检索结果，按分数排序并去重。 */
export function mergeSearchShardResults(lists: SearchHit[][], limit = 30): SearchHit[] {
  const best = new Map<string, SearchHit>()
  for (const hits of lists) {
    for (const hit of hits) {
      const key = `${hit.kind}:${hit.refId}`
      const existing = best.get(key)
      if (!existing || hit.score > existing.score) best.set(key, hit)
    }
  }
  return Array.from(best.values())
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
}

export function mergeSearchShards(
  payloads: string[],
  query: string,
  options: { kinds?: EntityKind[]; limit?: number } = {}
): SearchHit[] {
  const limit = options.limit ?? 30
  const lists = payloads
    .filter(Boolean)
    .map((payload) => searchShardDocs(payload, query, { ...options, limit }))
  return mergeSearchShardResults(lists, limit)
}

/** 为单个实体构建搜索文档（提交后局部更新分片索引使用）。 */
export function buildSearchDocForEntity(
  kind: EntityKind,
  entity: unknown,
  templates: ChartTemplate[] = []
): SearchDoc | null {
  if (!entity || typeof entity !== 'object') return null
  const now = new Date(0).toISOString()
  const project: Project = {
    formatVersion: 1,
    id: 'prj_search00000000000000000000',
    name: 'search',
    description: '',
    settings: structuredClone(DEFAULT_SETTINGS),
    entities: PROJECT_EMPTY_ENTITIES(),
    assetIndex: [],
    createdAt: now,
    updatedAt: now,
    revision: 1
  }
  switch (kind) {
    case 'document':
      project.entities.documents = [entity as DocumentDoc]
      break
    case 'worldEntry':
      project.entities.worldEntries = [entity as WorldEntry]
      break
    case 'character':
      project.entities.characters = [entity as Project['entities']['characters'][number]]
      break
    case 'event':
      project.entities.events = [entity as Project['entities']['events'][number]]
      break
    case 'map':
      project.entities.maps = [entity as Project['entities']['maps'][number]]
      break
    case 'currency':
      project.entities.currencies = [entity as Currency]
      break
    case 'chart':
      project.entities.charts = [entity as ChartEntry]
      project.entities.chartTemplates = templates
      break
    case 'chartTemplate':
      project.entities.chartTemplates = [entity as ChartTemplate]
      break
    default:
      return null
  }
  const docs = buildSearchDocs(project)
  return docs.find((doc) => doc.kind === kind) ?? null
}
