import type { CommitRecord, EntityKind, Project } from '../schema'
import { isDeleted, liveList } from './mutation'

export interface RecentItem {
  kind: EntityKind
  id: string
  title: string
  updatedAt: string
}

export interface KindTotal {
  kind: EntityKind
  label: string
  count: number
}

export interface RelationTypeCount {
  id: string
  name: string
  color: string
  count: number
}

export interface ActivityPoint {
  date: string
  count: number
}

export interface ProjectStats {
  characters: number
  worldEntries: number
  documents: number
  events: number
  maps: number
  relations: number
  works: number
  workNodes: number
  currencies: number
  chartTemplates: number
  charts: number
  assets: number
  trashed: number
  totalWords: number
  documentWords: number
  characterStatus: Record<string, number>
  documentStatus: Record<string, number>
  eventImportance: Record<string, number>
  relationTypeCounts: RelationTypeCount[]
  kindTotals: KindTotal[]
  tags: Array<{ tag: string; count: number }>
  recent: RecentItem[]
}

const KIND_LABEL: Record<EntityKind, string> = {
  character: '角色',
  worldEntry: '条目',
  document: '文档',
  event: '事件',
  map: '地图',
  relation: '关系',
  work: '作品',
  workNode: '目录节点',
  currency: '货币',
  chartTemplate: '五维图模板',
  chart: '五维图'
}

export function projectStats(project: Project): ProjectStats {
  const tagCount = new Map<string, number>()
  const characterStatus: Record<string, number> = {}
  const documentStatus: Record<string, number> = {}
  const eventImportance: Record<string, number> = {}
  const relationTypeCount = new Map<string, number>()
  const recent: RecentItem[] = []

  const bumpTag = (tags: string[]) => {
    for (const tag of tags) {
      if (!tag) continue
      tagCount.set(tag, (tagCount.get(tag) ?? 0) + 1)
    }
  }

  const characters = liveList(project.entities.characters)
  const worldEntries = liveList(project.entities.worldEntries)
  const documents = liveList(project.entities.documents)
  const events = liveList(project.entities.events)
  const maps = liveList(project.entities.maps)
  const relations = liveList(project.entities.relations)
  const trashed = [
    ...project.entities.characters,
    ...project.entities.worldEntries,
    ...project.entities.documents,
    ...project.entities.events,
    ...project.entities.maps,
    ...project.entities.relations,
    ...(project.entities.works ?? []),
    ...(project.entities.workNodes ?? []),
    ...(project.entities.currencies ?? []),
    ...(project.entities.chartTemplates ?? []),
    ...(project.entities.charts ?? [])
  ].filter((item) => isDeleted(item)).length

  for (const character of characters) {
    characterStatus[character.status] = (characterStatus[character.status] ?? 0) + 1
    bumpTag(character.tags)
    recent.push({ kind: 'character', id: character.id, title: character.name, updatedAt: character.updatedAt })
  }
  for (const entry of worldEntries) {
    bumpTag(entry.tags)
    recent.push({ kind: 'worldEntry', id: entry.id, title: entry.title, updatedAt: entry.updatedAt })
  }
  for (const doc of documents) {
    documentStatus[doc.status] = (documentStatus[doc.status] ?? 0) + 1
    bumpTag(doc.tags)
    recent.push({ kind: 'document', id: doc.id, title: doc.title, updatedAt: doc.updatedAt })
  }
  for (const event of events) {
    eventImportance[event.importance] = (eventImportance[event.importance] ?? 0) + 1
    bumpTag(event.tags)
    recent.push({ kind: 'event', id: event.id, title: event.title, updatedAt: event.updatedAt })
  }
  for (const map of maps) {
    recent.push({ kind: 'map', id: map.id, title: map.name, updatedAt: map.updatedAt })
  }
  for (const relation of relations) {
    relationTypeCount.set(relation.typeId, (relationTypeCount.get(relation.typeId) ?? 0) + 1)
  }

  const documentWords = documents.reduce((sum, doc) => sum + doc.wordCount, 0)

  const relationTypeCounts: RelationTypeCount[] = project.settings.relationTypes
    .map((type) => ({
      id: type.id,
      name: type.name,
      color: type.color,
      count: relationTypeCount.get(type.id) ?? 0
    }))
    .filter((item) => item.count > 0)
    .sort((a, b) => b.count - a.count)

  const works = liveList(project.entities.works ?? [])
  const workNodes = liveList(project.entities.workNodes ?? [])
  const currencies = liveList(project.entities.currencies ?? [])
  const chartTemplates = liveList(project.entities.chartTemplates ?? [])
  const charts = liveList(project.entities.charts ?? [])

  const kindTotals: KindTotal[] = [
    { kind: 'character', label: KIND_LABEL.character, count: characters.length },
    { kind: 'worldEntry', label: KIND_LABEL.worldEntry, count: worldEntries.length },
    { kind: 'document', label: KIND_LABEL.document, count: documents.length },
    { kind: 'event', label: KIND_LABEL.event, count: events.length },
    { kind: 'map', label: KIND_LABEL.map, count: maps.length },
    { kind: 'relation', label: KIND_LABEL.relation, count: relations.length },
    { kind: 'currency', label: KIND_LABEL.currency, count: currencies.length },
    { kind: 'chartTemplate', label: KIND_LABEL.chartTemplate, count: chartTemplates.length },
    { kind: 'chart', label: KIND_LABEL.chart, count: charts.length }
  ]

  return {
    characters: characters.length,
    worldEntries: worldEntries.length,
    documents: documents.length,
    events: events.length,
    maps: maps.length,
    relations: relations.length,
    works: works.length,
    workNodes: workNodes.length,
    currencies: currencies.length,
    chartTemplates: chartTemplates.length,
    charts: charts.length,
    assets: project.assetIndex.length,
    trashed,
    totalWords: documentWords,
    documentWords,
    characterStatus,
    documentStatus,
    eventImportance,
    relationTypeCounts,
    kindTotals,
    tags: Array.from(tagCount.entries())
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 40),
    recent: recent.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 8)
  }
}

/** 最近 N 天的提交活跃度，用于总览 Sparkline。 */
export function activitySeries(
  commits: Array<Pick<CommitRecord, 'createdAt'>>,
  days = 30
): ActivityPoint[] {
  const buckets = new Map<string, number>()
  const today = new Date()
  for (let index = days - 1; index >= 0; index -= 1) {
    const date = new Date(today)
    date.setDate(today.getDate() - index)
    buckets.set(date.toISOString().slice(0, 10), 0)
  }
  for (const commit of commits) {
    const key = commit.createdAt.slice(0, 10)
    if (buckets.has(key)) buckets.set(key, (buckets.get(key) ?? 0) + 1)
  }
  return Array.from(buckets.entries()).map(([date, count]) => ({ date, count }))
}
