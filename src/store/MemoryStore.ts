import { gunzipSync, gzipSync } from 'fflate'
import type {
  AssetMeta,
  BranchInput,
  BranchPatch,
  ChartEntry,
  ChartTemplate,
  CommitRecord,
  Currency,
  DocumentDoc,
  EntityKind,
  HistoryBranch,
  Project,
  ProjectMeta,
  SearchCacheRecord,
  SnapshotKind,
  SnapshotMeta,
  WorkNode,
  WorldEntry
} from '../schema'
import { ENTITY_KIND_TO_COLLECTION, ProjectSchema } from '../schema'
import { createProject } from '../model/factories'
import { migrateProject } from '../model/migrations'
import { applyCommit, countEntities } from '../services/mutation'
import { buildCommitRecord, diffProject, HISTORY_LIMIT } from '../services/history'
import { collectAssetReferences } from '../services/assets'
import { newId, nowIso } from '../utils/id'
import { sha256Hex } from '../utils/hash'
import { branchColor, DEFAULT_BRANCH_NAME, ensureDefaultBranch } from '../services/branches'
import {
  AssetInUseError,
  ContentRevisionConflictError,
  ContentValidationError,
  RevisionConflictError,
  StoreNotFoundError
} from './errors'
import type {
  CommitBatch,
  CommitListOptions,
  CommitResult,
  Entity,
  EntityPut,
  ProjectStore,
  PutAssetInput,
  StoreKind
} from './types'
import type {
  ChartsQuery,
  ContentArticleKind,
  ContentCommitBatch,
  ContentCommitResult,
  ContentDraft,
  ContentListResult,
  ContentNodeSummary,
  ContentQuery,
  ContentSearchQuery,
  ContentSearchResult,
  ContentStore,
  ProjectShell,
  SearchResultItem
} from './contentTypes'
import { migrateProjectContent } from '../services/contentMigration'
import {
  buildAllArticleSummaries,
  buildBacklinks,
  buildShell,
  buildSummariesForKeys,
  performCommitContent,
  queryArticles,
  searchArticlesInProject
} from './contentStoreCore'

interface StoredAsset {
  meta: AssetMeta
  bytes: Uint8Array
}

interface StoredSnapshot {
  meta: SnapshotMeta
  payload: Uint8Array
}

function toMeta(project: Project): ProjectMeta {
  return {
    id: project.id,
    name: project.name,
    description: project.description,
    ...(project.coverAssetId ? { coverAssetId: project.coverAssetId } : {}),
    formatVersion: 1,
    revision: project.revision,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    entityCount: countEntities(project),
    ...(project.deletedAt ? { deletedAt: project.deletedAt } : {})
  }
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()

/** 内存适配器：用于单元测试与契约测试，语义必须与 IndexedDB / 远程适配器一致。 */
export class MemoryStore implements ProjectStore, ContentStore {
  readonly kind: StoreKind = 'memory'
  private projects = new Map<string, Project>()
  private assets = new Map<string, StoredAsset>()
  private snapshots = new Map<string, StoredSnapshot>()
  private commits = new Map<string, CommitRecord[]>()
  private branches = new Map<string, HistoryBranch[]>()
  private searchCaches = new Map<string, SearchCacheRecord>()
  private contentDrafts = new Map<string, ContentDraft>()
  private contentMigrated = new Set<string>()

  async listProjects(): Promise<ProjectMeta[]> {
    return Array.from(this.projects.values())
      .filter((project) => !project.deletedAt)
      .map(toMeta)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  async listTrashedProjects(): Promise<ProjectMeta[]> {
    return Array.from(this.projects.values())
      .filter((project) => Boolean(project.deletedAt))
      .map(toMeta)
      .sort((a, b) => (b.deletedAt ?? '').localeCompare(a.deletedAt ?? ''))
  }

  async createProject(input: { name: string; description?: string }): Promise<ProjectMeta> {
    const project = createProject(input)
    this.projects.set(project.id, project)
    this.contentMigrated.add(project.id)
    return toMeta(project)
  }

  async renameProject(id: string, name: string, description?: string): Promise<void> {
    const project = this.projects.get(id)
    if (!project) throw new StoreNotFoundError('工程', id)
    project.name = name.trim() || project.name
    if (typeof description === 'string') project.description = description
    project.updatedAt = nowIso()
    project.revision += 1
  }

  async deleteProject(id: string): Promise<void> {
    const project = this.projects.get(id)
    if (!project) throw new StoreNotFoundError('工程', id)
    project.deletedAt = nowIso()
    project.updatedAt = project.deletedAt
    project.revision += 1
  }

  async restoreProject(id: string): Promise<void> {
    const project = this.projects.get(id)
    if (!project) throw new StoreNotFoundError('工程', id)
    delete project.deletedAt
    project.updatedAt = nowIso()
    project.revision += 1
  }

  async purgeProject(id: string): Promise<void> {
    this.projects.delete(id)
    this.commits.delete(id)
    this.branches.delete(id)
    this.searchCaches.delete(id)
    this.contentMigrated.delete(id)
    for (const key of this.contentDrafts.keys()) {
      if (key.startsWith(`${id}|`)) this.contentDrafts.delete(key)
    }
    for (const [assetId, asset] of this.assets) {
      if (asset.meta.projectId === id) this.assets.delete(assetId)
    }
    for (const [snapshotId, snapshot] of this.snapshots) {
      if (snapshot.meta.projectId === id) this.snapshots.delete(snapshotId)
    }
  }

  async loadProject(id: string): Promise<Project> {
    const project = this.projects.get(id)
    if (!project) throw new StoreNotFoundError('工程', id)
    return structuredClone(migrateProjectContent(project))
  }

  private ensureContentProject(projectId: string): Project {
    const project = this.projects.get(projectId)
    if (!project) throw new StoreNotFoundError('工程', projectId)
    if (this.contentMigrated.has(projectId)) return project
    const migrated = migrateProjectContent(project)
    this.projects.set(projectId, migrated)
    this.contentMigrated.add(projectId)
    return migrated
  }

  // ------------------------------------------------------------ ContentStore

  async loadShell(projectId: string): Promise<ProjectShell> {
    return buildShell(this.ensureContentProject(projectId))
  }

  async listArticles(projectId: string, query: ContentQuery): Promise<ContentListResult> {
    return queryArticles(this.ensureContentProject(projectId), query)
  }

  async readArticle(
    projectId: string,
    kind: ContentArticleKind,
    id: string
  ): Promise<DocumentDoc | WorldEntry | Currency | ChartEntry> {
    const project = this.ensureContentProject(projectId)
    const list = project.entities[ENTITY_KIND_TO_COLLECTION[kind]] as unknown as Array<{
      id: string
    }>
    const found = list.find((item) => item.id === id)
    if (!found) throw new StoreNotFoundError(kind, id)
    return structuredClone(found) as unknown as DocumentDoc | WorldEntry | Currency | ChartEntry
  }

  async locateArticle(
    projectId: string,
    kind: ContentArticleKind,
    id: string
  ): Promise<{ workId: string; nodeId: string } | null> {
    const project = this.ensureContentProject(projectId)
    const node = project.entities.workNodes.find(
      (item) => !item.deletedAt && item.targetKind === kind && item.targetId === id
    )
    return node ? { workId: node.workId, nodeId: node.id } : null
  }

  async commitContent(projectId: string, batch: ContentCommitBatch): Promise<ContentCommitResult> {
    const project = this.ensureContentProject(projectId)
    const result = performCommitContent(project, batch, nowIso())
    const recordBatch: CommitBatch = {
      baseRevision: project.revision,
      puts: [],
      deletes: [],
      ...(batch.branchId ?? batch.commit?.branchId
        ? { branchId: batch.branchId ?? batch.commit?.branchId }
        : {}),
      commit: {
        source: batch.commit?.source ?? 'local',
        ...(batch.commit?.label ? { label: batch.commit.label } : {}),
        ...(batch.commit?.branchId ? { branchId: batch.commit.branchId } : {}),
        changes: result.changes
      }
    }
    this.projects.set(projectId, result.project)
    this.appendCommit(
      buildCommitRecord({
        projectId,
        revision: result.project.revision,
        createdAt: result.committedAt,
        batch: recordBatch
      })
    )
    this.touchBranch(projectId, batch.branchId ?? batch.commit?.branchId, result.project.revision)
    return {
      revision: result.revision,
      committedAt: result.committedAt,
      entityRevisions: result.entityRevisions,
      summaries: result.summaries
    }
  }

  async searchArticles(projectId: string, query: ContentSearchQuery): Promise<ContentSearchResult> {
    return searchArticlesInProject(this.ensureContentProject(projectId), query)
  }

  async backlinks(
    projectId: string,
    target: { kind: EntityKind; id?: string; title?: string }
  ): Promise<ContentNodeSummary[]> {
    return buildBacklinks(this.ensureContentProject(projectId), target)
  }

  async listChartTemplates(projectId: string): Promise<ChartTemplate[]> {
    const project = this.ensureContentProject(projectId)
    return project.entities.chartTemplates
      .filter((item) => !item.deletedAt)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.title.localeCompare(b.title, 'zh-CN'))
      .map((item) => structuredClone(item))
  }

  async listCharts(projectId: string, query: ChartsQuery = {}): Promise<ChartEntry[]> {
    const project = this.ensureContentProject(projectId)
    return project.entities.charts
      .filter((chart) => {
        if (!query.includeDeleted && chart.deletedAt) return false
        if (query.templateId && chart.templateId !== query.templateId) return false
        if (query.standaloneOnly && chart.target) return false
        if (query.targetKind && chart.target?.kind !== query.targetKind) return false
        if (query.targetId && chart.target?.id !== query.targetId) return false
        return true
      })
      .map((item) => structuredClone(item))
  }

  async saveArticleDraft(projectId: string, draft: ContentDraft): Promise<void> {
    this.contentDrafts.set(`${projectId}|${draft.kind}|${draft.id}`, structuredClone(draft))
  }

  async readArticleDraft(
    projectId: string,
    kind: string,
    id: string
  ): Promise<ContentDraft | undefined> {
    const draft = this.contentDrafts.get(`${projectId}|${kind}|${id}`)
    return draft ? structuredClone(draft) : undefined
  }

  async deleteArticleDraft(projectId: string, kind: string, id: string): Promise<void> {
    this.contentDrafts.delete(`${projectId}|${kind}|${id}`)
  }

  async deleteProjectDrafts(projectId: string): Promise<void> {
    for (const key of this.contentDrafts.keys()) {
      if (key.startsWith(`${projectId}|`)) this.contentDrafts.delete(key)
    }
  }



  async commit(projectId: string, batch: CommitBatch): Promise<CommitResult> {
    const project = this.projects.get(projectId)
    if (!project) throw new StoreNotFoundError('工程', projectId)
    if (project.revision !== batch.baseRevision) {
      throw new RevisionConflictError(batch.baseRevision, project.revision)
    }
    const committedAt = nowIso()
    const next = applyCommit(project, batch, committedAt)
    this.projects.set(projectId, next)
    this.appendCommit(buildCommitRecord({ projectId, revision: next.revision, createdAt: committedAt, batch }))
    this.touchBranch(projectId, batch.branchId, next.revision)
    return { revision: next.revision, committedAt }
  }

  private touchBranch(projectId: string, branchId: string | undefined, revision: number): void {
    const list = this.branches.get(projectId) ?? []
    const target =
      (branchId ? list.find((branch) => branch.id === branchId) : undefined) ??
      list.find((branch) => !branch.deletedAt && branch.headRevision === revision - 1) ??
      list.find((branch) => !branch.deletedAt && branch.name === DEFAULT_BRANCH_NAME)
    if (!target) return
    target.headRevision = revision
    target.updatedAt = nowIso()
  }

  private appendCommit(record: CommitRecord): void {
    const list = this.commits.get(record.projectId) ?? []
    list.unshift(record)
    if (list.length > HISTORY_LIMIT) list.length = HISTORY_LIMIT
    this.commits.set(record.projectId, list)
  }

  async listCommits(projectId: string, options: CommitListOptions = {}): Promise<CommitRecord[]> {
    if (!this.projects.has(projectId)) throw new StoreNotFoundError('工程', projectId)
    let list = [...(this.commits.get(projectId) ?? [])].sort(
      (a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)
    )
    if (options.branchId) {
      list = list.filter((item) => (item.branchId ?? '') === options.branchId)
    }
    if (options.before) {
      const index = list.findIndex((item) => item.id === options.before)
      if (index >= 0) list = list.slice(index + 1)
    }
    if (options.limit !== undefined) list = list.slice(0, Math.max(0, options.limit))
    return list.map((item) => structuredClone(item))
  }

  async readCommit(projectId: string, commitId: string): Promise<CommitRecord> {
    const record = (this.commits.get(projectId) ?? []).find((item) => item.id === commitId)
    if (!record) throw new StoreNotFoundError('推送记录', commitId)
    return structuredClone(record)
  }

  private branchList(projectId: string): HistoryBranch[] {
    let list = this.branches.get(projectId)
    if (!list) {
      list = []
      this.branches.set(projectId, list)
    }
    return list
  }

  private ensureDefaultBranch(projectId: string): HistoryBranch[] {
    const project = this.projects.get(projectId)
    if (!project) throw new StoreNotFoundError('工程', projectId)
    const list = this.branchList(projectId)
    if (!list.some((branch) => !branch.deletedAt)) {
      list.push(ensureDefaultBranch(projectId, project.revision))
    }
    return list
  }

  async listBranches(projectId: string): Promise<HistoryBranch[]> {
    if (!this.projects.has(projectId)) throw new StoreNotFoundError('工程', projectId)
    const list = this.ensureDefaultBranch(projectId)
    return list
      .filter((branch) => !branch.deletedAt)
      .map((branch) => structuredClone(branch))
      .sort((a, b) => {
        if (a.name === DEFAULT_BRANCH_NAME) return -1
        if (b.name === DEFAULT_BRANCH_NAME) return 1
        return a.createdAt.localeCompare(b.createdAt)
      })
  }

  async createBranch(projectId: string, input: BranchInput): Promise<HistoryBranch> {
    const project = this.projects.get(projectId)
    if (!project) throw new StoreNotFoundError('工程', projectId)
    const list = this.ensureDefaultBranch(projectId)
    const name = input.name.trim()
    if (!name) throw new Error('分支名称不能为空')
    if (list.some((branch) => !branch.deletedAt && branch.name === name)) {
      throw new Error(`分支「${name}」已存在`)
    }
    const snapshot = await this.createSnapshot(projectId, `分支 ${name} 起点`, 'branch-base')
    const now = nowIso()
    const branch: HistoryBranch = {
      id: newId('brc'),
      projectId,
      name,
      color: input.color ?? branchColor(name),
      headRevision: project.revision,
      headSnapshotId: snapshot.id,
      baseRevision: project.revision,
      createdAt: now,
      updatedAt: now
    }
    list.push(branch)
    return structuredClone(branch)
  }

  async updateBranch(projectId: string, branchId: string, patch: BranchPatch): Promise<HistoryBranch> {
    const list = this.branchList(projectId)
    const branch = list.find((item) => item.id === branchId && !item.deletedAt)
    if (!branch) throw new StoreNotFoundError('分支', branchId)
    if (patch.name !== undefined) {
      const name = patch.name.trim()
      if (!name) throw new Error('分支名称不能为空')
      if (list.some((item) => item.id !== branchId && !item.deletedAt && item.name === name)) {
        throw new Error(`分支「${name}」已存在`)
      }
      branch.name = name
    }
    if (patch.color !== undefined) branch.color = patch.color
    branch.updatedAt = nowIso()
    return structuredClone(branch)
  }

  async deleteBranch(projectId: string, branchId: string): Promise<void> {
    const list = this.branchList(projectId)
    const branch = list.find((item) => item.id === branchId && !item.deletedAt)
    if (!branch) throw new StoreNotFoundError('分支', branchId)
    if (branch.name === DEFAULT_BRANCH_NAME) throw new Error('默认分支不可删除')
    if (list.filter((item) => !item.deletedAt).length <= 1) throw new Error('至少保留一个分支')
    branch.deletedAt = nowIso()
    branch.updatedAt = branch.deletedAt
  }

  async switchBranch(projectId: string, branchId: string): Promise<CommitResult> {
    const project = this.projects.get(projectId)
    if (!project) throw new StoreNotFoundError('工程', projectId)
    const list = this.ensureDefaultBranch(projectId)
    const target = list.find((branch) => branch.id === branchId && !branch.deletedAt)
    if (!target) throw new StoreNotFoundError('分支', branchId)
    const current =
      list.find((branch) => !branch.deletedAt && branch.headRevision === project.revision) ??
      list.find((branch) => !branch.deletedAt && branch.name === DEFAULT_BRANCH_NAME) ??
      target
    if (current.id === target.id) return { revision: project.revision, committedAt: nowIso() }

    const leaving = await this.createSnapshot(projectId, `离开分支 ${current.name}`, 'branch-base')
    current.headSnapshotId = leaving.id
    current.headRevision = project.revision
    current.updatedAt = nowIso()

    if (!target.headSnapshotId) {
      const now = nowIso()
      this.appendCommit(
        buildCommitRecord({
          projectId,
          revision: project.revision,
          createdAt: now,
          batch: {
            baseRevision: project.revision,
            puts: [],
            deletes: [],
            branchId: target.id,
            commit: { source: 'branch-switch', label: `切换到 ${target.name}` }
          }
        })
      )
      return { revision: project.revision, committedAt: now }
    }

    const restored = await this.readSnapshot(projectId, target.headSnapshotId)
    const now = nowIso()
    const next: Project = {
      ...restored,
      id: projectId,
      revision: project.revision + 1,
      updatedAt: now,
      assetIndex: project.assetIndex
    }
    this.projects.set(projectId, next)
    this.appendCommit(
      buildCommitRecord({
        projectId,
        revision: next.revision,
        createdAt: now,
        batch: {
          baseRevision: project.revision,
          puts: [],
          deletes: [],
          branchId: target.id,
          commit: {
            source: 'branch-switch',
            label: `切换到 ${target.name}`,
            changes: diffProject(project, next, next.settings)
          }
        }
      })
    )
    target.headRevision = next.revision
    target.updatedAt = now
    return { revision: next.revision, committedAt: now }
  }

  async readSearchCache(projectId: string): Promise<SearchCacheRecord | undefined> {
    const record = this.searchCaches.get(projectId)
    return record ? structuredClone(record) : undefined
  }

  async writeSearchCache(record: SearchCacheRecord): Promise<void> {
    this.searchCaches.set(record.projectId, structuredClone(record))
  }

  async deleteSearchCache(projectId: string): Promise<void> {
    this.searchCaches.delete(projectId)
  }

  async updateSettings(
    projectId: string,
    settings: Partial<Project['settings']>,
    baseRevision?: number
  ): Promise<CommitResult> {
    const project = this.projects.get(projectId)
    if (!project) throw new StoreNotFoundError('工程', projectId)
    return this.commit(projectId, {
      baseRevision: baseRevision ?? project.revision,
      puts: [],
      deletes: [],
      settings,
      commit: { source: 'settings' }
    })
  }

  async listSnapshots(projectId: string): Promise<SnapshotMeta[]> {
    return Array.from(this.snapshots.values())
      .filter((s) => s.meta.projectId === projectId)
      .map((s) => structuredClone(s.meta))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  async createSnapshot(
    projectId: string,
    label?: string,
    kind: SnapshotKind = 'manual'
  ): Promise<SnapshotMeta> {
    const project = this.projects.get(projectId)
    if (!project) throw new StoreNotFoundError('工程', projectId)
    const payload = gzipSync(encoder.encode(JSON.stringify(project)))
    const meta: SnapshotMeta = {
      id: newId('snap'),
      projectId,
      kind,
      ...(label ? { label } : {}),
      createdAt: nowIso(),
      revision: project.revision,
      sizeBytes: payload.byteLength,
      entityCount: countEntities(project),
      assetHashes: project.assetIndex.map((a) => a.sha256)
    }
    this.snapshots.set(meta.id, { meta, payload })
    return structuredClone(meta)
  }

  async readSnapshot(projectId: string, snapshotId: string): Promise<Project> {
    const snapshot = this.snapshots.get(snapshotId)
    if (!snapshot || snapshot.meta.projectId !== projectId) {
      throw new StoreNotFoundError('快照', snapshotId)
    }
    const raw = JSON.parse(decoder.decode(gunzipSync(snapshot.payload)))
    return migrateProject(raw)
  }

  async restoreSnapshot(projectId: string, snapshotId: string): Promise<CommitResult> {
    const current = this.projects.get(projectId)
    if (!current) throw new StoreNotFoundError('工程', projectId)
    const before = structuredClone(current)
    const restored = await this.readSnapshot(projectId, snapshotId)
    await this.createSnapshot(projectId, '回滚前自动备份', 'pre-restore')
    const next: Project = {
      ...restored,
      id: projectId,
      revision: current.revision + 1,
      updatedAt: nowIso(),
      assetIndex: current.assetIndex
    }
    this.projects.set(projectId, next)
    this.appendCommit(
      buildCommitRecord({
        projectId,
        revision: next.revision,
        createdAt: next.updatedAt,
        batch: {
          baseRevision: current.revision,
          puts: [],
          deletes: [],
          commit: {
            source: 'snapshot-restore',
            changes: diffProject(before, next, next.settings)
          }
        }
      })
    )
    return { revision: next.revision, committedAt: next.updatedAt }
  }

  async putAsset(projectId: string, input: PutAssetInput): Promise<AssetMeta> {
    const project = this.projects.get(projectId)
    if (!project) throw new StoreNotFoundError('工程', projectId)
    const sha256 = await sha256Hex(input.bytes)
    const existing = project.assetIndex.find((a) => a.sha256 === sha256)
    if (existing) return structuredClone(existing)

    const meta: AssetMeta = {
      id: newId('ast'),
      projectId,
      name: input.name,
      mime: input.mime,
      size: input.bytes.byteLength,
      sha256,
      ...(input.width ? { width: input.width } : {}),
      ...(input.height ? { height: input.height } : {}),
      createdAt: nowIso()
    }
    this.assets.set(meta.id, { meta, bytes: new Uint8Array(input.bytes) })
    project.assetIndex.push(meta)
    return structuredClone(meta)
  }

  async getAssetUrl(projectId: string, assetId: string): Promise<string> {
    const asset = this.assets.get(assetId)
    if (!asset || asset.meta.projectId !== projectId) {
      throw new StoreNotFoundError('资产', assetId)
    }
    return `memory://${assetId}`
  }

  async deleteAsset(projectId: string, assetId: string): Promise<void> {
    const project = this.projects.get(projectId)
    if (!project) throw new StoreNotFoundError('工程', projectId)
    const refs = collectAssetReferences(project, assetId)
    if (refs.length > 0) throw new AssetInUseError(refs)
    this.assets.delete(assetId)
    const index = project.assetIndex.findIndex((a) => a.id === assetId)
    if (index >= 0) project.assetIndex.splice(index, 1)
  }

  async getUsage(): Promise<{ bytes: number; quota?: number }> {
    let bytes = 0
    for (const asset of this.assets.values()) bytes += asset.bytes.byteLength
    return { bytes }
  }

  async getAssetBytes(assetId: string): Promise<Uint8Array | undefined> {
    return this.assets.get(assetId)?.bytes
  }

  async close(): Promise<void> {
    this.projects.clear()
    this.assets.clear()
    this.snapshots.clear()
    this.commits.clear()
    this.branches.clear()
    this.searchCaches.clear()
    this.contentDrafts.clear()
    this.contentMigrated.clear()
  }

  /** 仅供测试/导入使用：直接写入一个完整工程。 */
  seedProject(project: Project): void {
    this.projects.set(project.id, ProjectSchema.parse(project))
    this.commits.delete(project.id)
    this.branches.delete(project.id)
    this.searchCaches.delete(project.id)
    this.contentMigrated.delete(project.id)
  }
}
