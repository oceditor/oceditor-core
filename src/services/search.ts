import MiniSearch, { type Options } from 'minisearch'
import type { EntityKind, Project } from '../schema'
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
