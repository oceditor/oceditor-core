import type {
  AssetMeta,
  Character,
  ChartDimension,
  ChartEntry,
  ChartStyle,
  ChartTarget,
  ChartTemplate,
  Currency,
  CurrencyAnchor,
  CurrencyRate,
  DocumentDoc,
  EntityStatus,
  MapDoc,
  Marker,
  Project,
  Relation,
  RichDoc,
  Terrain,
  TimelineEvent,
  Work,
  WorkKind,
  WorkNode,
  WorkNodeType,
  WorkTargetKind,
  WorkView,
  WorldEntry
} from '../schema'
import { DEFAULT_WORLDBOOK_WORK_ID, DEFAULT_NOVEL_WORK_ID } from '../schema'
import { createTerrain } from '../terrain/params'
import {
  DEFAULT_CATEGORIES,
  DEFAULT_SETTINGS,
  WORK_KIND_DEFS,
  defaultChartDimensions,
  defaultViewsForKind
} from './defaults'
import { newId, nowIso } from '../utils/id'

export function emptyDoc(): RichDoc {
  return { type: 'doc', content: [] }
}

export interface CreateProjectInput {
  name: string
  description?: string
}

export function createProject(input: CreateProjectInput): Project {
  const now = nowIso()
  const settings = structuredClone(DEFAULT_SETTINGS)
  return {
    formatVersion: 1,
    id: newId('prj'),
    name: input.name.trim() || '未命名工程',
    description: input.description ?? '',
    settings,
    entities: {
      characters: [],
      worldEntries: [],
      relations: [],
      events: [],
      maps: [],
      documents: [],
      works: [
        makeDefaultWork('worldbook', DEFAULT_WORLDBOOK_WORK_ID, '世界观文档库', 0, now),
        makeDefaultWork('novel', DEFAULT_NOVEL_WORK_ID, '正文作品', 1, now)
      ],
      workNodes: [],
      currencies: [],
      chartTemplates: [],
      charts: []
    },
    assetIndex: [],
    createdAt: now,
    updatedAt: now,
    revision: 1
  }
}

function makeDefaultWork(
  kind: WorkKind,
  id: string,
  title: string,
  order: number,
  now: string
): Work {
  const def = WORK_KIND_DEFS[kind]
  const views = defaultViewsForKind(kind)
  return {
    id,
    kind,
    title,
    description: '',
    icon: def.icon,
    color: def.color,
    order,
    status: 'active',
    articleKind: def.articleKind,
    views,
    defaultViewId: views[0]?.id,
    createdAt: now,
    updatedAt: now,
    revision: 1
  }
}

export function createDefaultWorks(now: string = nowIso()): Work[] {
  return [
    makeDefaultWork('worldbook', DEFAULT_WORLDBOOK_WORK_ID, '世界观文档库', 0, now),
    makeDefaultWork('novel', DEFAULT_NOVEL_WORK_ID, '正文作品', 1, now)
  ]
}

export function createWork(input: {
  kind: WorkKind
  title?: string
  description?: string
  order?: number
  views?: WorkView[]
  color?: string
  icon?: string
}): Work {
  const now = nowIso()
  const def = WORK_KIND_DEFS[input.kind]
  const views = input.views ?? defaultViewsForKind(input.kind)
  return {
    id: newId('wrk'),
    kind: input.kind,
    title: input.title?.trim() || `新${def.label}`,
    description: input.description ?? '',
    ...(input.icon ?? def.icon ? { icon: input.icon ?? def.icon } : {}),
    ...(input.color ?? def.color ? { color: input.color ?? def.color } : {}),
    order: input.order ?? 0,
    status: 'active',
    articleKind: def.articleKind,
    views,
    defaultViewId: views[0]?.id,
    createdAt: now,
    updatedAt: now,
    revision: 1
  }
}

export function createWorkNode(input: {
  workId: string
  nodeType: WorkNodeType
  targetKind?: WorkTargetKind
  targetId?: string
  parentId?: string
  order?: number
  title?: string
  description?: string
  icon?: string
  color?: string
}): WorkNode {
  const now = nowIso()
  return {
    id: newId('nod'),
    workId: input.workId,
    nodeType: input.nodeType,
    ...(input.targetKind ? { targetKind: input.targetKind } : {}),
    ...(input.targetId ? { targetId: input.targetId } : {}),
    ...(input.parentId ? { parentId: input.parentId } : {}),
    order: input.order ?? 0,
    ...(input.title !== undefined ? { title: input.title } : {}),
    ...(input.description !== undefined ? { description: input.description } : {}),
    ...(input.icon ? { icon: input.icon } : {}),
    ...(input.color ? { color: input.color } : {}),
    createdAt: now,
    updatedAt: now,
    revision: 1
  }
}

export function createFolderNode(input: {
  workId: string
  title?: string
  parentId?: string
  order?: number
  description?: string
}): WorkNode {
  return createWorkNode({
    workId: input.workId,
    nodeType: 'folder',
    title: input.title?.trim() || '新目录',
    parentId: input.parentId,
    ...(input.description !== undefined ? { description: input.description } : {}),
    ...(input.order !== undefined ? { order: input.order } : {})
  })
}

export interface CreateArticleWithNodeInput {
  workId: string
  targetKind?: 'document' | 'worldEntry' | 'currency' | 'chart'
  title?: string
  parentId?: string
  order?: number
  categoryId?: string
  workKind?: WorkKind
}

export function createArticleWithNode(input: CreateArticleWithNodeInput): {
  article: DocumentDoc | WorldEntry | Currency | ChartEntry
  node: WorkNode
} {
  const targetKind = input.targetKind ?? 'document'
  let article: DocumentDoc | WorldEntry | Currency | ChartEntry
  if (targetKind === 'worldEntry') {
    const entry = createWorldEntry({
      categoryId: input.categoryId ?? DEFAULT_CATEGORIES[0]?.id ?? 'cat_other',
      title: input.title,
      ...(input.parentId ? {} : {})
    })
    article = entry
  } else if (targetKind === 'currency') {
    article = createCurrency({ title: input.title, description: '' })
  } else if (targetKind === 'chart') {
    article = createChartEntry({ title: input.title })
  } else {
    article = createDocument({ title: input.title })
  }
  const node = createWorkNode({
    workId: input.workId,
    nodeType: 'article',
    targetKind,
    targetId: article.id,
    parentId: input.parentId,
    order: input.order ?? 0
  })
  return { article, node }
}

export function createCurrency(input?: {
  title?: string
  code?: string
  symbol?: string
  description?: string
  anchors?: CurrencyAnchor[]
  customRates?: CurrencyRate[]
  status?: EntityStatus
}): Currency {
  const now = nowIso()
  return {
    id: newId('cur'),
    title: input?.title?.trim() || '新货币',
    ...(input?.code ? { code: input.code } : {}),
    ...(input?.symbol ? { symbol: input.symbol } : {}),
    description: input?.description ?? '',
    anchors: input?.anchors ?? [],
    customRates: input?.customRates ?? [],
    body: emptyDoc(),
    bodyText: '',
    tags: [],
    status: input?.status ?? 'concept',
    createdAt: now,
    updatedAt: now,
    revision: 1
  }
}

export function createChartTemplate(input?: {
  title?: string
  description?: string
  dimensions?: ChartDimension[]
  style?: ChartStyle
  status?: EntityStatus
}): ChartTemplate {
  const now = nowIso()
  const dimensions = input?.dimensions ?? defaultChartDimensions()
  return {
    id: newId('ctp'),
    title: input?.title?.trim() || '新五维图模板',
    description: input?.description ?? '',
    dimensions: dimensions.map((item, index) => ({ ...item, order: item.order ?? index })),
    ...(input?.style ? { style: input.style } : {}),
    tags: [],
    status: input?.status ?? 'concept',
    createdAt: now,
    updatedAt: now,
    revision: 1
  }
}

export function createChartEntry(input?: {
  title?: string
  templateId?: string
  dimensions?: ChartDimension[]
  values?: Record<string, number>
  target?: ChartTarget
  note?: string
  status?: EntityStatus
}): ChartEntry {
  const now = nowIso()
  const dimensions = input?.dimensions ?? []
  const values: Record<string, number> = input?.values ? { ...input.values } : {}
  if (!input?.values) {
    for (const dimension of dimensions) values[dimension.id] = 0
  }
  return {
    id: newId('cht'),
    title: input?.title?.trim() || '新五维图',
    ...(input?.templateId ? { templateId: input.templateId } : {}),
    dimensions,
    values,
    ...(input?.target ? { target: input.target } : {}),
    note: input?.note ?? '',
    tags: [],
    status: input?.status ?? 'concept',
    createdAt: now,
    updatedAt: now,
    revision: 1
  }
}

export function createCharacter(input?: { name?: string; status?: EntityStatus }): Character {
  const now = nowIso()
  return {
    id: newId('chr'),
    name: input?.name?.trim() || '新角色',
    aliases: [],
    tagline: '',
    summary: '',
    fields: {},
    bio: emptyDoc(),
    bioText: '',
    gallery: [],
    tags: [],
    status: input?.status ?? 'concept',
    createdAt: now,
    updatedAt: now,
    revision: 1
  }
}

export function createWorldEntry(input: {
  categoryId: string
  title?: string
  parentId?: string
}): WorldEntry {
  const now = nowIso()
  return {
    id: newId('wld'),
    categoryId: input.categoryId,
    title: input.title?.trim() || '新条目',
    aliases: [],
    summary: '',
    body: emptyDoc(),
    bodyText: '',
    fields: {},
    ...(input.parentId ? { parentId: input.parentId } : {}),
    tags: [],
    status: 'concept',
    linkedEntityRefs: [],
    createdAt: now,
    updatedAt: now,
    revision: 1
  }
}

export function createRelation(input: {
  fromId: string
  toId: string
  typeId: string
  directed: boolean
}): Relation {
  const now = nowIso()
  return {
    id: newId('rel'),
    from: { kind: 'character', id: input.fromId },
    to: { kind: 'character', id: input.toId },
    typeId: input.typeId,
    directed: input.directed,
    notes: '',
    tags: [],
    createdAt: now,
    updatedAt: now,
    revision: 1
  }
}

export function createTimelineEvent(input?: { eraId?: string; title?: string }): TimelineEvent {
  const now = nowIso()
  return {
    id: newId('evt'),
    title: input?.title?.trim() || '新事件',
    date: {
      ...(input?.eraId ? { eraId: input.eraId } : {}),
      year: 0,
      precision: 'year'
    },
    description: emptyDoc(),
    descriptionText: '',
    entityRefs: [],
    importance: 2,
    tags: [],
    createdAt: now,
    updatedAt: now,
    revision: 1
  }
}

export function createMap(input?: {
  name?: string
  imageAssetId?: string
  width?: number
  height?: number
  /** 传 null 表示创建不带地形的地图；缺省则生成一份随机种子的程序化地形。 */
  terrain?: Partial<Terrain> | null
}): MapDoc {
  const now = nowIso()
  return {
    id: newId('map'),
    name: input?.name?.trim() || '新地图',
    ...(input?.imageAssetId ? { imageAssetId: input.imageAssetId } : {}),
    ...(input?.terrain === null ? {} : { terrain: createTerrain(input?.terrain) }),
    width: input?.width ?? 1600,
    height: input?.height ?? 900,
    markers: [],
    createdAt: now,
    updatedAt: now,
    revision: 1
  }
}

export function createMarker(input: { x: number; y: number; label?: string }): Marker {
  return {
    id: newId('mkr'),
    label: input.label ?? '新标记',
    x: input.x,
    y: input.y,
    icon: 'city',
    color: 'amber',
    notes: ''
  }
}

export function createDocument(input?: { title?: string; parentId?: string; order?: number }): DocumentDoc {
  const now = nowIso()
  return {
    id: newId('doc'),
    title: input?.title?.trim() || '新章节',
    ...(input?.parentId ? { parentId: input.parentId } : {}),
    order: input?.order ?? 0,
    content: emptyDoc(),
    contentText: '',
    wordCount: 0,
    status: 'draft',
    tags: [],
    entityRefs: [],
    summary: '',
    createdAt: now,
    updatedAt: now,
    revision: 1
  }
}

export function createAssetMeta(input: {
  projectId: string
  name: string
  mime: string
  size: number
  sha256: string
  width?: number
  height?: number
}): AssetMeta {
  return {
    id: newId('ast'),
    projectId: input.projectId,
    name: input.name,
    mime: input.mime,
    size: input.size,
    sha256: input.sha256,
    ...(input.width ? { width: input.width } : {}),
    ...(input.height ? { height: input.height } : {}),
    createdAt: nowIso()
  }
}
