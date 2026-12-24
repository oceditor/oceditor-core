import type {
  ChartEntry,
  ChartTemplate,
  CommitInput,
  Currency,
  DocumentDoc,
  EntityKind,
  ProjectAccess,
  Settings,
  Work,
  WorkNode,
  WorldEntry
} from '../schema'
import type { EntityPut, ProjectMetaPatch } from './types'

export type ContentArticleKind = 'document' | 'worldEntry' | 'currency' | 'chart'

export interface ProjectShellCounts {
  characters: number
  worldEntries: number
  relations: number
  events: number
  maps: number
  documents: number
  workNodes: number
  works: number
  currencies: number
  chartTemplates: number
  charts: number
}

export interface ProjectShell {
  id: string
  name: string
  description: string
  coverAssetId?: string
  formatVersion: 1
  settings: Settings
  revision: number
  createdAt: string
  updatedAt: string
  access?: ProjectAccess
  works: Work[]
  counts: ProjectShellCounts
}

export type ContentFilterKind = 'document' | 'worldEntry' | 'currency' | 'chart' | 'folder'

export interface ContentQueryFilter {
  statuses?: string[]
  tags?: string[]
  categories?: string[]
  nodeTypes?: Array<'article' | 'folder'>
  targetKinds?: ContentFilterKind[]
  text?: string
}

export interface ContentQuery {
  workId?: string
  mode: 'tree' | 'list'
  parentId?: string | null
  scope?: 'work' | 'unassigned'
  kind?: ContentArticleKind
  filter?: ContentQueryFilter
  sort?: 'manual' | 'updatedAt' | 'title' | 'wordCount'
  groupBy?: 'none' | 'status' | 'tag' | 'category'
  cursor?: string
  limit?: number
  includeDeleted?: boolean
  updatedSince?: string
}

export interface ContentNodeSummary {
  nodeId: string
  workId: string
  nodeType: 'article' | 'folder'
  parentId?: string
  order: number
  targetKind?: ContentArticleKind
  targetId?: string
  title: string
  summary?: string
  status?: string
  tags?: string[]
  categoryId?: string
  wordCount?: number
  childCount: number
  updatedAt: string
  revision?: number
  /** 工作树节点自身版本，用于移动/重命名/删除节点时的 baseRevision。 */
  nodeRevision?: number
  currency?: Currency
  deletedAt?: string
}

export interface ContentListResult {
  items: ContentNodeSummary[]
  nextCursor?: string
  hasMore: boolean
}

export interface EntityPatch {
  kind: EntityKind
  id: string
  baseRevision: number
  set: Record<string, unknown>
  unset?: string[]
}

export interface ContentDelete {
  kind: EntityKind
  id: string
  baseRevision: number
}

export interface ContentCommitBatch {
  patches: EntityPatch[]
  puts: EntityPut[]
  deletes: ContentDelete[]
  project?: ProjectMetaPatch
  projectBaseRevision?: number
  settings?: Partial<Settings>
  commit?: CommitInput
  branchId?: string
}

export interface ContentCommitResult {
  revision: number
  committedAt: string
  entityRevisions: Record<string, number>
  summaries: ContentNodeSummary[]
}

export interface ContentDraft {
  projectId: string
  kind: string
  id: string
  baseRevision: number
  baseProjectRevision?: number
  setFields: Record<string, unknown>
  unsetFields?: string[]
  updatedAt: string
  seq: number
  dirty: boolean
}

export interface ContentSearchQuery {
  q: string
  workId?: string
  kind?: EntityKind
  limit?: number
  cursor?: string
}

export interface SearchResultItem {
  kind: EntityKind
  id: string
  title: string
  snippet: string
  updatedAt: string
  workId?: string
  nodeId?: string
}

export interface ContentSearchResult {
  items: SearchResultItem[]
  nextCursor?: string
}

export interface ContentBacklinkTarget {
  kind: EntityKind
  id?: string
  title?: string
}

export interface ChartsQuery {
  targetKind?: EntityKind
  targetId?: string
  templateId?: string
  standaloneOnly?: boolean
  includeDeleted?: boolean
}

export interface ContentStore {
  loadShell(projectId: string): Promise<ProjectShell>
  listArticles(projectId: string, query: ContentQuery): Promise<ContentListResult>
  readArticle(
    projectId: string,
    kind: ContentArticleKind,
    id: string
  ): Promise<DocumentDoc | WorldEntry | Currency | ChartEntry>
  locateArticle(
    projectId: string,
    kind: ContentArticleKind,
    id: string
  ): Promise<{ workId: string; nodeId: string } | null>
  commitContent(projectId: string, batch: ContentCommitBatch): Promise<ContentCommitResult>
  searchArticles(projectId: string, query: ContentSearchQuery): Promise<ContentSearchResult>
  backlinks(
    projectId: string,
    target: ContentBacklinkTarget
  ): Promise<ContentNodeSummary[]>
  listChartTemplates(projectId: string): Promise<ChartTemplate[]>
  listCharts(projectId: string, query?: ChartsQuery): Promise<ChartEntry[]>
  saveArticleDraft?(projectId: string, draft: ContentDraft): Promise<void>
  readArticleDraft?(projectId: string, kind: string, id: string): Promise<ContentDraft | undefined>
  deleteArticleDraft?(projectId: string, kind: string, id: string): Promise<void>
  deleteProjectDrafts?(projectId: string): Promise<void>
}

/** content.commit 摘要中引用的节点；供上层在提交后局部刷新树/列表。 */
export type ContentSummary = ContentNodeSummary

export type ContentNodeRecord = WorkNode
