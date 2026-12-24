import type { EntityKind, Project, Relation } from '../schema'
import { isDeleted } from './mutation'

export interface GraphNode {
  id: string
  name: string
  status: string
  colorKey?: string
  avatarAssetId?: string
  degree: number
}

export interface GraphEdge {
  id: string
  from: string
  to: string
  typeId: string
  typeName: string
  color: string
  directed: boolean
  label?: string
  strength: number
}

export interface GraphData {
  nodes: GraphNode[]
  edges: GraphEdge[]
  isolated: string[]
}

function edgeLabel(project: Project, relation: Relation): string {
  if (relation.label) return relation.label
  const type = project.settings.relationTypes.find((t) => t.id === relation.typeId)
  return type?.name ?? '关系'
}

function edgeColor(project: Project, relation: Relation): string {
  const type = project.settings.relationTypes.find((t) => t.id === relation.typeId)
  return type?.color ?? 'slate'
}

export function buildGraph(project: Project): GraphData {
  const characters = project.entities.characters.filter(
    (c) => c.status !== 'archived' && !isDeleted(c)
  )
  const ids = new Set(characters.map((c) => c.id))
  const degree = new Map<string, number>()
  for (const id of ids) degree.set(id, 0)

  const edges: GraphEdge[] = []
  for (const relation of project.entities.relations) {
    if (isDeleted(relation)) continue
    if (relation.from.kind !== 'character' || relation.to.kind !== 'character') continue
    if (!ids.has(relation.from.id) || !ids.has(relation.to.id)) continue
    edges.push({
      id: relation.id,
      from: relation.from.id,
      to: relation.to.id,
      typeId: relation.typeId,
      typeName: edgeLabel(project, relation),
      color: edgeColor(project, relation),
      directed: relation.directed,
      ...(relation.label ? { label: relation.label } : {}),
      strength: relation.strength ?? 2
    })
    degree.set(relation.from.id, (degree.get(relation.from.id) ?? 0) + 1)
    degree.set(relation.to.id, (degree.get(relation.to.id) ?? 0) + 1)
  }

  const nodes: GraphNode[] = characters.map((character) => ({
    id: character.id,
    name: character.name,
    status: character.status,
    ...(character.colorKey ? { colorKey: character.colorKey } : {}),
    ...(character.avatarAssetId ? { avatarAssetId: character.avatarAssetId } : {}),
    degree: degree.get(character.id) ?? 0
  }))

  return {
    nodes,
    edges,
    isolated: nodes.filter((n) => n.degree === 0).map((n) => n.id)
  }
}

/** 以某节点为圆心，取 N 度邻域。 */
export function neighborhood(graph: GraphData, nodeId: string, depth = 1): GraphData {
  const keep = new Set<string>([nodeId])
  let frontier = new Set<string>([nodeId])
  for (let i = 0; i < depth; i += 1) {
    const next = new Set<string>()
    for (const edge of graph.edges) {
      if (frontier.has(edge.from) && !keep.has(edge.to)) next.add(edge.to)
      if (frontier.has(edge.to) && !keep.has(edge.from)) next.add(edge.from)
    }
    for (const id of next) keep.add(id)
    frontier = next
  }
  const nodes = graph.nodes.filter((n) => keep.has(n.id))
  const edges = graph.edges.filter((e) => keep.has(e.from) && keep.has(e.to))
  return {
    nodes,
    edges,
    isolated: nodes.filter((n) => n.degree === 0).map((n) => n.id)
  }
}

export interface RelationRow {
  id: string
  fromKind: EntityKind
  fromId: string
  fromName: string
  toKind: EntityKind
  toId: string
  toName: string
  typeId: string
  typeName: string
  color: string
  directed: boolean
  label?: string
  strength: number
  tags: string[]
  notes: string
  updatedAt: string
  fromDeleted: boolean
  toDeleted: boolean
}

function entityName(project: Project, kind: EntityKind, id: string): { name: string; deleted: boolean } {
  switch (kind) {
    case 'character': {
      const item = project.entities.characters.find((entry) => entry.id === id)
      return { name: item?.name ?? id, deleted: isDeleted(item) }
    }
    case 'worldEntry': {
      const item = project.entities.worldEntries.find((entry) => entry.id === id)
      return { name: item?.title ?? id, deleted: isDeleted(item) }
    }
    case 'event': {
      const item = project.entities.events.find((entry) => entry.id === id)
      return { name: item?.title ?? id, deleted: isDeleted(item) }
    }
    case 'map': {
      const item = project.entities.maps.find((entry) => entry.id === id)
      return { name: item?.name ?? id, deleted: isDeleted(item) }
    }
    case 'document': {
      const item = project.entities.documents.find((entry) => entry.id === id)
      return { name: item?.title ?? id, deleted: isDeleted(item) }
    }
    case 'relation':
      return { name: id, deleted: false }
    case 'work': {
      const item = project.entities.works?.find((entry) => entry.id === id)
      return { name: item?.title ?? id, deleted: isDeleted(item) }
    }
    case 'workNode': {
      const item = project.entities.workNodes?.find((entry) => entry.id === id)
      return { name: item?.title ?? id, deleted: isDeleted(item) }
    }
    case 'currency': {
      const item = project.entities.currencies?.find((entry) => entry.id === id)
      return { name: item?.title ?? id, deleted: isDeleted(item) }
    }
    case 'chartTemplate': {
      const item = project.entities.chartTemplates?.find((entry) => entry.id === id)
      return { name: item?.title ?? id, deleted: isDeleted(item) }
    }
    case 'chart': {
      const item = project.entities.charts?.find((entry) => entry.id === id)
      return { name: item?.title ?? id, deleted: isDeleted(item) }
    }
  }
}

/** 关系总列表：展平端点名称、类型与标签，过滤回收站关系。 */
export function relationRows(project: Project): RelationRow[] {
  return project.entities.relations
    .filter((relation) => !isDeleted(relation))
    .map((relation) => {
      const from = entityName(project, relation.from.kind, relation.from.id)
      const to = entityName(project, relation.to.kind, relation.to.id)
      const type = project.settings.relationTypes.find((item) => item.id === relation.typeId)
      return {
        id: relation.id,
        fromKind: relation.from.kind,
        fromId: relation.from.id,
        fromName: from.name,
        toKind: relation.to.kind,
        toId: relation.to.id,
        toName: to.name,
        typeId: relation.typeId,
        typeName: type?.name ?? '关系',
        color: type?.color ?? 'slate',
        directed: relation.directed,
        ...(relation.label ? { label: relation.label } : {}),
        strength: relation.strength ?? 2,
        tags: relation.tags,
        notes: relation.notes,
        updatedAt: relation.updatedAt,
        fromDeleted: from.deleted,
        toDeleted: to.deleted
      }
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

/** 某条关系的 1 度邻域（用于关系列表的预览面板）。 */
export function relationNeighborhood(project: Project, relationId: string): RelationRow[] {
  const rows = relationRows(project)
  const target = rows.find((row) => row.id === relationId)
  if (!target) return []
  return rows.filter(
    (row) =>
      row.id === relationId ||
      (row.fromId === target.fromId && row.toId === target.toId) ||
      row.fromId === target.fromId ||
      row.toId === target.toId ||
      row.fromId === target.toId ||
      row.toId === target.fromId
  )
}
