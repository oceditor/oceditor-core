import type {
  AssetMeta,
  Character,
  DocumentDoc,
  EntityStatus,
  MapDoc,
  Marker,
  Project,
  Relation,
  RichDoc,
  Terrain,
  TimelineEvent,
  WorldEntry
} from '../schema'
import { createTerrain } from '../terrain/params'
import { DEFAULT_SETTINGS } from './defaults'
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
      documents: []
    },
    assetIndex: [],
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
