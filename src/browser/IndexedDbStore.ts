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
import { migrateProjectContent } from '../services/contentMigration'
import { emptyEntities } from '../model/empty'
import { collectAssetReferences } from '../services/assets'
import { countEntities } from '../services/mutation'
import { buildCommitRecord, diffProject, HISTORY_LIMIT } from '../services/history'
import {
  AssetInUseError,
  ContentRevisionConflictError,
  ContentValidationError,
  RevisionConflictError,
  StoreNotFoundError
} from '../store/errors'
import type {
  CommitBatch,
  CommitListOptions,
  CommitResult,
  Entity,
  ProjectStore,
  PutAssetInput,
  StoreKind
} from '../store/types'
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
} from '../store/contentTypes'
import { sha256Hex } from '../utils/hash'
import { newId, nowIso } from '../utils/id'
import { branchColor, DEFAULT_BRANCH_NAME, ensureDefaultBranch } from '../services/branches'
import { openWorkspaceDatabase, WORKSPACE_STORES } from './database'
import { applyEntityPatch, buildContentCommitChanges, validateContentBatch } from '../services/contentCommit'
import { matchesContentQuery, paginateSummaries, stripHeavyEntity } from '../services/contentQuery'
import {
  buildArticleIndexRow,
  buildChartTemplateIndexRow,
  buildContentIndexRows,
  buildLinkRowsForEntity,
  buildLinkRowsForProject,
  buildNodeIndexRow,
  buildWorkIndexRow,
  indexRowToSummary
} from '../store/contentIndex'
import type { ContentIndexRow, LinkIndexRow } from '../store/contentIndex'
import { buildSearchDocForEntity, buildSearchDocs, shardOf, SEARCH_SHARD_COUNT } from '../services/search'
import { searchDocsBySubstring } from './contentSearchWorker'
import { isArticleKind } from '../store/contentStoreCore'
import { sortWorks } from '../services/works'
import { normalizeTitle, truncate } from '../utils/text'

const {
  projects: PROJECTS,
  entities: ENTITIES,
  assets: ASSETS,
  snapshots: SNAPSHOTS,
  commits: COMMITS,
  branches: BRANCHES,
  searchCache: SEARCH_CACHE,
  contentIndex: CONTENT_INDEX,
  contentDrafts: CONTENT_DRAFTS,
  searchShards: SEARCH_SHARDS,
  linkIndex: LINK_INDEX
} = WORKSPACE_STORES

interface ProjectRow {
  id: string
  name: string
  description: string
  coverAssetId?: string
  formatVersion: 1
  settings: Project['settings']
  revision: number
  createdAt: string
  updatedAt: string
  deletedAt?: string
  contentVersion?: number
  entityCount?: number
}

interface SearchShardRow {
  projectId: string
  shard: number
  docs: import('../services/search').SearchDoc[]
  updatedAt: string
}

interface EntityRow {
  projectId: string
  kind: string
  id: string
  data: unknown
}

interface AssetRow {
  id: string
  projectId: string
  meta: AssetMeta
  bytes: ArrayBuffer
}

interface SnapshotRow {
  meta: SnapshotMeta
  payload: ArrayBuffer
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('IndexedDB 请求失败'))
  })
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB 事务失败'))
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB 事务被中止'))
  })
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()

export class IndexedDbStore implements ProjectStore, ContentStore {
  readonly kind: StoreKind = 'indexeddb'
  private urlCache = new Map<string, string>()
  private migratedProjects = new Set<string>()

  private db(): Promise<IDBDatabase> {
    return openWorkspaceDatabase()
  }

  async listProjects(): Promise<ProjectMeta[]> {
    const db = await this.db()
    const rows = await requestToPromise(
      db.transaction(PROJECTS, 'readonly').objectStore(PROJECTS).getAll() as IDBRequest<ProjectRow[]>
    )
    const result: ProjectMeta[] = []
    for (const row of rows) {
      if (row.deletedAt) continue
      let entityCount = row.entityCount
      if (typeof entityCount !== 'number') {
        const project = await this.buildProject(db, row)
        entityCount = countEntities(project)
      }
      result.push({
        id: row.id,
        name: row.name,
        description: row.description,
        ...(row.coverAssetId ? { coverAssetId: row.coverAssetId } : {}),
        formatVersion: 1,
        revision: row.revision,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        entityCount
      })
    }
    return result.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  async listTrashedProjects(): Promise<ProjectMeta[]> {
    const db = await this.db()
    const rows = await requestToPromise(
      db.transaction(PROJECTS, 'readonly').objectStore(PROJECTS).getAll() as IDBRequest<ProjectRow[]>
    )
    const result: ProjectMeta[] = []
    for (const row of rows) {
      if (!row.deletedAt) continue
      let entityCount = row.entityCount
      if (typeof entityCount !== 'number') {
        const project = await this.buildProject(db, row)
        entityCount = countEntities(project)
      }
      result.push({
        id: row.id,
        name: row.name,
        description: row.description,
        ...(row.coverAssetId ? { coverAssetId: row.coverAssetId } : {}),
        formatVersion: 1,
        revision: row.revision,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        entityCount,
        deletedAt: row.deletedAt
      })
    }
    return result.sort((a, b) => (b.deletedAt ?? '').localeCompare(a.deletedAt ?? ''))
  }

  async createProject(input: { name: string; description?: string }): Promise<ProjectMeta> {
    const project = createProject(input)
    const db = await this.db()
    const tx = db.transaction([PROJECTS, ENTITIES, ASSETS], 'readwrite')
    tx.objectStore(PROJECTS).put(this.toRow(project))
    for (const [kind, collection] of Object.entries(ENTITY_KIND_TO_COLLECTION)) {
      const list = project.entities[collection] as Array<{ id: string }>
      for (const entity of list) {
        tx.objectStore(ENTITIES).put({ projectId: project.id, kind, id: entity.id, data: entity })
      }
    }
    await transactionDone(tx)
    return {
      id: project.id,
      name: project.name,
      description: project.description,
      formatVersion: 1,
      revision: project.revision,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
      entityCount: 0
    }
  }

  async renameProject(id: string, name: string, description?: string): Promise<void> {
    const db = await this.db()
    const tx = db.transaction(PROJECTS, 'readwrite')
    const store = tx.objectStore(PROJECTS)
    const row = await requestToPromise(store.get(id) as IDBRequest<ProjectRow | undefined>)
    if (!row) {
      tx.abort()
      throw new StoreNotFoundError('工程', id)
    }
    store.put({
      ...row,
      name: name.trim() || row.name,
      ...(typeof description === 'string' ? { description } : {}),
      revision: row.revision + 1,
      updatedAt: nowIso()
    })
    await transactionDone(tx)
  }

  async deleteProject(id: string): Promise<void> {
    const db = await this.db()
    const tx = db.transaction(PROJECTS, 'readwrite')
    const store = tx.objectStore(PROJECTS)
    const row = await requestToPromise(store.get(id) as IDBRequest<ProjectRow | undefined>)
    if (!row) {
      tx.abort()
      throw new StoreNotFoundError('工程', id)
    }
    const deletedAt = nowIso()
    store.put({ ...row, deletedAt, updatedAt: deletedAt, revision: row.revision + 1 })
    await transactionDone(tx)
  }

  async restoreProject(id: string): Promise<void> {
    const db = await this.db()
    const tx = db.transaction(PROJECTS, 'readwrite')
    const store = tx.objectStore(PROJECTS)
    const row = await requestToPromise(store.get(id) as IDBRequest<ProjectRow | undefined>)
    if (!row) {
      tx.abort()
      throw new StoreNotFoundError('工程', id)
    }
    const next = { ...row, updatedAt: nowIso(), revision: row.revision + 1 }
    delete next.deletedAt
    store.put(next)
    await transactionDone(tx)
  }

  async purgeProject(id: string): Promise<void> {
    const db = await this.db()
    const tx = db.transaction(
      [
        PROJECTS,
        ENTITIES,
        ASSETS,
        SNAPSHOTS,
        COMMITS,
        BRANCHES,
        SEARCH_CACHE,
        CONTENT_INDEX,
        CONTENT_DRAFTS,
        SEARCH_SHARDS,
        LINK_INDEX
      ],
      'readwrite'
    )
    const entityIndex = tx.objectStore(ENTITIES).index('byProject')
    const assetIndex = tx.objectStore(ASSETS).index('byProject')
    const snapshotIndex = tx.objectStore(SNAPSHOTS).index('byProject')
    const commitIndex = tx.objectStore(COMMITS).index('byProject')
    const branchIndex = tx.objectStore(BRANCHES).index('byProject')
    const contentIndex = tx.objectStore(CONTENT_INDEX).index('byProject')
    const contentDrafts = tx.objectStore(CONTENT_DRAFTS).index('byProject')
    const searchShards = tx.objectStore(SEARCH_SHARDS).index('byProject')
    const linkIndex = tx.objectStore(LINK_INDEX).index('bySource')

    for (const store of [
      { index: entityIndex, store: tx.objectStore(ENTITIES), range: IDBKeyRange.only(id) },
      { index: assetIndex, store: tx.objectStore(ASSETS), range: IDBKeyRange.only(id) },
      { index: snapshotIndex, store: tx.objectStore(SNAPSHOTS), range: IDBKeyRange.only(id) },
      { index: commitIndex, store: tx.objectStore(COMMITS), range: IDBKeyRange.only(id) },
      { index: branchIndex, store: tx.objectStore(BRANCHES), range: IDBKeyRange.only(id) },
      { index: contentIndex, store: tx.objectStore(CONTENT_INDEX), range: IDBKeyRange.only(id) },
      { index: contentDrafts, store: tx.objectStore(CONTENT_DRAFTS), range: IDBKeyRange.only(id) },
      { index: searchShards, store: tx.objectStore(SEARCH_SHARDS), range: IDBKeyRange.only(id) },
      {
        index: linkIndex,
        store: tx.objectStore(LINK_INDEX),
        range: IDBKeyRange.bound([id, '', '', ''], [id, '\uffff', '\uffff', '\uffff'])
      }
    ]) {
      const cursorReq = store.index.openKeyCursor(store.range)
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result
        if (cursor) {
          store.store.delete(cursor.primaryKey)
          cursor.continue()
        }
      }
    }
    tx.objectStore(PROJECTS).delete(id)
    tx.objectStore(SEARCH_CACHE).delete(id)
    this.migratedProjects.delete(id)
    await transactionDone(tx)
    for (const url of this.urlCache.values()) URL.revokeObjectURL(url)
    this.urlCache.clear()
  }

  async loadProject(id: string): Promise<Project> {
    const db = await this.db()
    const row = await requestToPromise(
      db.transaction(PROJECTS, 'readonly').objectStore(PROJECTS).get(id) as IDBRequest<
        ProjectRow | undefined
      >
    )
    if (!row) throw new StoreNotFoundError('工程', id)
    return this.buildProject(db, row)
  }

  private async buildProject(db: IDBDatabase, row: ProjectRow): Promise<Project> {
    const entityRows = await requestToPromise(
      db
        .transaction(ENTITIES, 'readonly')
        .objectStore(ENTITIES)
        .index('byProject')
        .getAll(IDBKeyRange.only(row.id)) as IDBRequest<EntityRow[]>
    )
    const assetRows = await requestToPromise(
      db
        .transaction(ASSETS, 'readonly')
        .objectStore(ASSETS)
        .index('byProject')
        .getAll(IDBKeyRange.only(row.id)) as IDBRequest<AssetRow[]>
    )
    const entities: Project['entities'] = {
      characters: [],
      worldEntries: [],
      relations: [],
      events: [],
      maps: [],
      documents: [],
      works: [],
      workNodes: [],
      currencies: [],
      chartTemplates: [],
      charts: []
    }
    for (const entityRow of entityRows) {
      const collection = ENTITY_KIND_TO_COLLECTION[entityRow.kind as EntityKind]
      if (collection) {
        ;(entities[collection] as unknown as unknown[]).push(entityRow.data)
      }
    }
    return migrateProjectContent({
      formatVersion: 1,
      id: row.id,
      name: row.name,
      description: row.description,
      ...(row.coverAssetId ? { coverAssetId: row.coverAssetId } : {}),
      settings: row.settings,
      entities,
      assetIndex: assetRows.map((a) => a.meta).sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      revision: row.revision,
      ...(row.deletedAt ? { deletedAt: row.deletedAt } : {})
    })
  }

  private toRow(project: Project): ProjectRow {
    return {
      id: project.id,
      name: project.name,
      description: project.description,
      ...(project.coverAssetId ? { coverAssetId: project.coverAssetId } : {}),
      formatVersion: 1,
      settings: project.settings,
      revision: project.revision,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
      ...(project.deletedAt ? { deletedAt: project.deletedAt } : {})
    }
  }

  async commit(projectId: string, batch: CommitBatch): Promise<CommitResult> {
    const db = await this.db()
    const tx = db.transaction([PROJECTS, ENTITIES, COMMITS, BRANCHES], 'readwrite')
    const projectStore = tx.objectStore(PROJECTS)
    const entityStore = tx.objectStore(ENTITIES)
    const commitStore = tx.objectStore(COMMITS)
    const row = await requestToPromise(projectStore.get(projectId) as IDBRequest<ProjectRow | undefined>)
    if (!row) {
      tx.abort()
      throw new StoreNotFoundError('工程', projectId)
    }
    if (row.revision !== batch.baseRevision) {
      tx.abort()
      throw new RevisionConflictError(batch.baseRevision, row.revision)
    }
    const revision = row.revision + 1
    const committedAt = nowIso()
    for (const put of batch.puts) {
      entityStore.put({
        projectId,
        kind: put.kind,
        id: put.entity.id,
        data: { ...put.entity, revision, updatedAt: committedAt }
      })
    }
    for (const del of batch.deletes) {
      entityStore.delete([projectId, del.kind, del.id])
    }
    const nextRow: ProjectRow = {
      ...row,
      ...(batch.project?.name ? { name: batch.project.name.trim() } : {}),
      ...(batch.project?.description !== undefined ? { description: batch.project.description } : {}),
      ...(batch.settings ? { settings: { ...row.settings, ...batch.settings } } : {}),
      revision,
      updatedAt: committedAt
    }
    if (batch.project?.coverAssetId === null) delete nextRow.coverAssetId
    else if (typeof batch.project?.coverAssetId === 'string') {
      nextRow.coverAssetId = batch.project.coverAssetId
    }
    delete nextRow.contentVersion
    delete nextRow.entityCount
    projectStore.put(nextRow)
    commitStore.put(buildCommitRecord({ projectId, revision, createdAt: committedAt, batch }))
    await this.touchBranchTx(tx, projectId, batch.branchId, revision, row.revision)
    await this.pruneCommits(tx, projectId)
    await transactionDone(tx)
    this.migratedProjects.delete(projectId)
    return { revision, committedAt }
  }

  private async touchBranchTx(
    tx: IDBTransaction,
    projectId: string,
    branchId: string | undefined,
    revision: number,
    previousRevision: number
  ): Promise<void> {
    const store = tx.objectStore(BRANCHES)
    const rows = await requestToPromise(
      store.index('byProject').getAll(IDBKeyRange.only(projectId)) as IDBRequest<HistoryBranch[]>
    )
    const target =
      (branchId ? rows.find((branch) => branch.id === branchId) : undefined) ??
      rows.find((branch) => !branch.deletedAt && branch.headRevision === previousRevision) ??
      rows.find((branch) => !branch.deletedAt && branch.name === DEFAULT_BRANCH_NAME)
    if (!target) return
    store.put({ ...target, headRevision: revision, updatedAt: nowIso() })
  }

  private async pruneCommits(tx: IDBTransaction, projectId: string): Promise<void> {
    const index = tx.objectStore(COMMITS).index('byProjectCreated')
    const range = IDBKeyRange.bound([projectId, ''], [projectId, '\uffff'])
    const keys = await requestToPromise(index.getAllKeys(range) as IDBRequest<IDBValidKey[]>)
    const excess = keys.length - HISTORY_LIMIT
    if (excess <= 0) return
    const store = tx.objectStore(COMMITS)
    for (const key of keys.slice(0, excess)) store.delete(key)
  }

  async listCommits(projectId: string, options: CommitListOptions = {}): Promise<CommitRecord[]> {
    const db = await this.db()
    const rows = await requestToPromise(
      db
        .transaction(COMMITS, 'readonly')
        .objectStore(COMMITS)
        .index('byProject')
        .getAll(IDBKeyRange.only(projectId)) as IDBRequest<CommitRecord[]>
    )
    let list = rows.sort(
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
    return list
  }

  async readCommit(projectId: string, commitId: string): Promise<CommitRecord> {
    const db = await this.db()
    const row = await requestToPromise(
      db.transaction(COMMITS, 'readonly').objectStore(COMMITS).get(commitId) as IDBRequest<
        CommitRecord | undefined
      >
    )
    if (!row || row.projectId !== projectId) throw new StoreNotFoundError('推送记录', commitId)
    return row
  }

  private async ensureBranchRows(projectId: string): Promise<HistoryBranch[]> {
    let rows = await requestToPromise(
      (await this.db())
        .transaction(BRANCHES, 'readonly')
        .objectStore(BRANCHES)
        .index('byProject')
        .getAll(IDBKeyRange.only(projectId)) as IDBRequest<HistoryBranch[]>
    )
    if (rows.some((branch) => !branch.deletedAt)) return rows
    const project = await this.loadProject(projectId)
    const branch = ensureDefaultBranch(projectId, project.revision)
    const db = await this.db()
    const tx = db.transaction(BRANCHES, 'readwrite')
    tx.objectStore(BRANCHES).put(branch)
    await transactionDone(tx)
    rows = [...rows, branch]
    return rows
  }

  async listBranches(projectId: string): Promise<HistoryBranch[]> {
    const rows = await this.ensureBranchRows(projectId)
    return rows
      .filter((branch) => !branch.deletedAt)
      .sort((a, b) => {
        if (a.name === DEFAULT_BRANCH_NAME) return -1
        if (b.name === DEFAULT_BRANCH_NAME) return 1
        return a.createdAt.localeCompare(b.createdAt)
      })
  }

  async createBranch(projectId: string, input: BranchInput): Promise<HistoryBranch> {
    const project = await this.loadProject(projectId)
    const rows = await this.ensureBranchRows(projectId)
    const name = input.name.trim()
    if (!name) throw new Error('分支名称不能为空')
    if (rows.some((branch) => !branch.deletedAt && branch.name === name)) {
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
    const db = await this.db()
    const tx = db.transaction(BRANCHES, 'readwrite')
    tx.objectStore(BRANCHES).put(branch)
    await transactionDone(tx)
    return branch
  }

  async updateBranch(projectId: string, branchId: string, patch: BranchPatch): Promise<HistoryBranch> {
    const rows = await this.ensureBranchRows(projectId)
    const branch = rows.find((item) => item.id === branchId && !item.deletedAt)
    if (!branch) throw new StoreNotFoundError('分支', branchId)
    const next = { ...branch }
    if (patch.name !== undefined) {
      const name = patch.name.trim()
      if (!name) throw new Error('分支名称不能为空')
      if (rows.some((item) => item.id !== branchId && !item.deletedAt && item.name === name)) {
        throw new Error(`分支「${name}」已存在`)
      }
      next.name = name
    }
    if (patch.color !== undefined) next.color = patch.color
    next.updatedAt = nowIso()
    const db = await this.db()
    const tx = db.transaction(BRANCHES, 'readwrite')
    tx.objectStore(BRANCHES).put(next)
    await transactionDone(tx)
    return next
  }

  async deleteBranch(projectId: string, branchId: string): Promise<void> {
    const rows = await this.ensureBranchRows(projectId)
    const branch = rows.find((item) => item.id === branchId && !item.deletedAt)
    if (!branch) throw new StoreNotFoundError('分支', branchId)
    if (branch.name === DEFAULT_BRANCH_NAME) throw new Error('默认分支不可删除')
    if (rows.filter((item) => !item.deletedAt).length <= 1) throw new Error('至少保留一个分支')
    const now = nowIso()
    const db = await this.db()
    const tx = db.transaction(BRANCHES, 'readwrite')
    tx.objectStore(BRANCHES).put({ ...branch, deletedAt: now, updatedAt: now })
    await transactionDone(tx)
  }

  private async updateBranchRow(branch: HistoryBranch): Promise<void> {
    const db = await this.db()
    const tx = db.transaction(BRANCHES, 'readwrite')
    tx.objectStore(BRANCHES).put(branch)
    await transactionDone(tx)
  }

  async switchBranch(projectId: string, branchId: string): Promise<CommitResult> {
    const project = await this.loadProject(projectId)
    const rows = await this.ensureBranchRows(projectId)
    const target = rows.find((branch) => branch.id === branchId && !branch.deletedAt)
    if (!target) throw new StoreNotFoundError('分支', branchId)
    const current =
      rows.find((branch) => !branch.deletedAt && branch.headRevision === project.revision) ??
      rows.find((branch) => !branch.deletedAt && branch.name === DEFAULT_BRANCH_NAME) ??
      target
    if (current.id === target.id) return { revision: project.revision, committedAt: nowIso() }

    const leaving = await this.createSnapshot(projectId, `离开分支 ${current.name}`, 'branch-base')
    await this.updateBranchRow({
      ...current,
      headSnapshotId: leaving.id,
      headRevision: project.revision,
      updatedAt: nowIso()
    })

    if (!target.headSnapshotId) {
      const now = nowIso()
      const db = await this.db()
      const tx = db.transaction([COMMITS, BRANCHES], 'readwrite')
      tx.objectStore(COMMITS).put(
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
      tx.objectStore(BRANCHES).put({
        ...target,
        headRevision: project.revision,
        updatedAt: now
      })
      await transactionDone(tx)
      return { revision: project.revision, committedAt: now }
    }

    const restored = await this.readSnapshot(projectId, target.headSnapshotId)
    return this.replaceProjectFromSnapshot(projectId, restored, project, {
      source: 'branch-switch',
      label: `切换到 ${target.name}`,
      branchId: target.id
    })
  }

  /** 用快照内容替换工程实体，并写入指定来源的提交（供分支切换等使用）。 */
  private async replaceProjectFromSnapshot(
    projectId: string,
    restored: Project,
    before: Project,
    commit: { source: CommitRecord['source']; label?: string; branchId?: string }
  ): Promise<CommitResult> {
    const db = await this.db()
    const row = await requestToPromise(
      db.transaction(PROJECTS, 'readonly').objectStore(PROJECTS).get(projectId) as IDBRequest<
        ProjectRow | undefined
      >
    )
    if (!row) throw new StoreNotFoundError('工程', projectId)
    const staleKeys = await requestToPromise(
      db.transaction(ENTITIES, 'readonly').objectStore(ENTITIES).index('byProject').getAllKeys(
        IDBKeyRange.only(projectId)
      ) as IDBRequest<IDBValidKey[]>
    )
    const tx = db.transaction([PROJECTS, ENTITIES, COMMITS, BRANCHES, SEARCH_CACHE], 'readwrite')
    const projectStore = tx.objectStore(PROJECTS)
    const entityStore = tx.objectStore(ENTITIES)
    for (const key of staleKeys) entityStore.delete(key)
    const committedAt = nowIso()
    const revision = row.revision + 1
    for (const [kind, collection] of Object.entries(ENTITY_KIND_TO_COLLECTION)) {
      const list = restored.entities[collection] as Array<{ id: string }>
      for (const entity of list) {
        entityStore.put({
          projectId,
          kind,
          id: entity.id,
          data: { ...entity, revision, updatedAt: committedAt }
        })
      }
    }
    const next: Project = {
      ...restored,
      id: projectId,
      revision,
      updatedAt: committedAt,
      assetIndex: before.assetIndex
    }
    projectStore.put(this.toRow(next))
    tx.objectStore(COMMITS).put(
      buildCommitRecord({
        projectId,
        revision,
        createdAt: committedAt,
        batch: {
          baseRevision: row.revision,
          puts: [],
          deletes: [],
          ...(commit.branchId ? { branchId: commit.branchId } : {}),
          commit: {
            source: commit.source,
            ...(commit.label ? { label: commit.label } : {}),
            changes: diffProject(before, next, next.settings)
          }
        }
      })
    )
    await this.touchBranchTx(tx, projectId, commit.branchId, revision, row.revision)
    tx.objectStore(SEARCH_CACHE).delete(projectId)
    await this.pruneCommits(tx, projectId)
    await transactionDone(tx)
    return { revision, committedAt }
  }

  async readSearchCache(projectId: string): Promise<SearchCacheRecord | undefined> {
    const db = await this.db()
    return requestToPromise(
      db.transaction(SEARCH_CACHE, 'readonly').objectStore(SEARCH_CACHE).get(projectId) as IDBRequest<
        SearchCacheRecord | undefined
      >
    )
  }

  async writeSearchCache(record: SearchCacheRecord): Promise<void> {
    const db = await this.db()
    const tx = db.transaction(SEARCH_CACHE, 'readwrite')
    tx.objectStore(SEARCH_CACHE).put(record)
    await transactionDone(tx)
  }

  async deleteSearchCache(projectId: string): Promise<void> {
    const db = await this.db()
    const tx = db.transaction(SEARCH_CACHE, 'readwrite')
    tx.objectStore(SEARCH_CACHE).delete(projectId)
    await transactionDone(tx)
  }

  async updateSettings(
    projectId: string,
    settings: Partial<Project['settings']>,
    baseRevision?: number
  ): Promise<CommitResult> {
    const db = await this.db()
    const row = await requestToPromise(
      db.transaction(PROJECTS, 'readonly').objectStore(PROJECTS).get(projectId) as IDBRequest<
        ProjectRow | undefined
      >
    )
    if (!row) throw new StoreNotFoundError('工程', projectId)
    return this.commit(projectId, {
      baseRevision: baseRevision ?? row.revision,
      puts: [],
      deletes: [],
      settings,
      commit: { source: 'settings' }
    })
  }

  async listSnapshots(projectId: string): Promise<SnapshotMeta[]> {
    const db = await this.db()
    const rows = await requestToPromise(
      db
        .transaction(SNAPSHOTS, 'readonly')
        .objectStore(SNAPSHOTS)
        .index('byProject')
        .getAll(IDBKeyRange.only(projectId)) as IDBRequest<SnapshotRow[]>
    )
    return rows
      .map((r) => r.meta)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  async createSnapshot(
    projectId: string,
    label?: string,
    kind: SnapshotKind = 'manual'
  ): Promise<SnapshotMeta> {
    const project = await this.loadProject(projectId)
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
    const db = await this.db()
    const tx = db.transaction(SNAPSHOTS, 'readwrite')
    tx.objectStore(SNAPSHOTS).put({ meta, payload: payload.buffer.slice(0) })
    await transactionDone(tx)
    return meta
  }

  async readSnapshot(projectId: string, snapshotId: string): Promise<Project> {
    const db = await this.db()
    const row = await requestToPromise(
      db.transaction(SNAPSHOTS, 'readonly').objectStore(SNAPSHOTS).get(snapshotId) as IDBRequest<
        SnapshotRow | undefined
      >
    )
    if (!row || row.meta.projectId !== projectId) throw new StoreNotFoundError('快照', snapshotId)
    const raw = JSON.parse(decoder.decode(gunzipSync(new Uint8Array(row.payload))))
    return migrateProject(raw)
  }

  async restoreSnapshot(projectId: string, snapshotId: string): Promise<CommitResult> {
    const before = await this.loadProject(projectId)
    const restored = await this.readSnapshot(projectId, snapshotId)
    await this.createSnapshot(projectId, '回滚前自动备份', 'pre-restore')
    const db = await this.db()
    const row = await requestToPromise(
      db.transaction(PROJECTS, 'readonly').objectStore(PROJECTS).get(projectId) as IDBRequest<
        ProjectRow | undefined
      >
    )
    if (!row) throw new StoreNotFoundError('工程', projectId)
    const staleKeys = await requestToPromise(
      db.transaction(ENTITIES, 'readonly').objectStore(ENTITIES).index('byProject').getAllKeys(
        IDBKeyRange.only(projectId)
      ) as IDBRequest<IDBValidKey[]>
    )
    const tx = db.transaction([PROJECTS, ENTITIES, COMMITS, BRANCHES, SEARCH_CACHE], 'readwrite')
    const projectStore = tx.objectStore(PROJECTS)
    const entityStore = tx.objectStore(ENTITIES)
    for (const key of staleKeys) entityStore.delete(key)
    const committedAt = nowIso()
    const revision = row.revision + 1
    for (const [kind, collection] of Object.entries(ENTITY_KIND_TO_COLLECTION)) {
      const list = restored.entities[collection] as Array<{ id: string }>
      for (const entity of list) {
        entityStore.put({
          projectId,
          kind,
          id: entity.id,
          data: { ...entity, revision, updatedAt: committedAt }
        })
      }
    }
    const next: Project = {
      ...restored,
      id: projectId,
      revision,
      updatedAt: committedAt,
      assetIndex: before.assetIndex
    }
    projectStore.put(this.toRow(next))
    tx.objectStore(COMMITS).put(
      buildCommitRecord({
        projectId,
        revision,
        createdAt: committedAt,
        batch: {
          baseRevision: row.revision,
          puts: [],
          deletes: [],
          commit: { source: 'snapshot-restore', changes: diffProject(before, next, next.settings) }
        }
      })
    )
    await this.touchBranchTx(tx, projectId, undefined, revision, row.revision)
    tx.objectStore(SEARCH_CACHE).delete(projectId)
    await this.pruneCommits(tx, projectId)
    await transactionDone(tx)
    return { revision, committedAt }
  }

  async putAsset(projectId: string, input: PutAssetInput): Promise<AssetMeta> {
    const db = await this.db()
    const sha256 = await sha256Hex(input.bytes)
    const tx = db.transaction(ASSETS, 'readwrite')
    const store = tx.objectStore(ASSETS)
    const existingRows = await requestToPromise(
      store.index('byProject').getAll(IDBKeyRange.only(projectId)) as IDBRequest<AssetRow[]>
    )
    const existing = existingRows.find((row) => row.meta.sha256 === sha256)
    if (existing) {
      await transactionDone(tx)
      return existing.meta
    }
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
    const bytes = input.bytes.buffer.slice(
      input.bytes.byteOffset,
      input.bytes.byteOffset + input.bytes.byteLength
    ) as ArrayBuffer
    store.put({ id: meta.id, projectId, meta, bytes })
    await transactionDone(tx)
    return meta
  }

  async getAssetUrl(projectId: string, assetId: string): Promise<string> {
    const cached = this.urlCache.get(assetId)
    if (cached) return cached
    const db = await this.db()
    const row = await requestToPromise(
      db.transaction(ASSETS, 'readonly').objectStore(ASSETS).get(assetId) as IDBRequest<
        AssetRow | undefined
      >
    )
    if (!row || row.projectId !== projectId) throw new StoreNotFoundError('资产', assetId)
    const url = URL.createObjectURL(new Blob([row.bytes], { type: row.meta.mime }))
    this.urlCache.set(assetId, url)
    return url
  }

  async deleteAsset(projectId: string, assetId: string): Promise<void> {
    const project = await this.loadProject(projectId)
    const refs = collectAssetReferences(project, assetId)
    if (refs.length > 0) throw new AssetInUseError(refs)
    const db = await this.db()
    const tx = db.transaction(ASSETS, 'readwrite')
    tx.objectStore(ASSETS).delete(assetId)
    await transactionDone(tx)
    const url = this.urlCache.get(assetId)
    if (url) {
      URL.revokeObjectURL(url)
      this.urlCache.delete(assetId)
    }
  }

  /** 导入完整工程（.oce / JSON），可选择覆盖同 ID 工程。 */
  async importProject(
    project: Project,
    assets: Array<{ meta: AssetMeta; bytes: Uint8Array }>,
    overwrite: boolean
  ): Promise<ProjectMeta> {
    const validated = ProjectSchema.parse(project)
    const db = await this.db()
    const existing = await requestToPromise(
      db.transaction(PROJECTS, 'readonly').objectStore(PROJECTS).get(validated.id) as IDBRequest<
        ProjectRow | undefined
      >
    )
    if (existing && !overwrite) {
      const error = new Error('工程已存在') as Error & { code?: string }
      error.code = 'project_exists'
      throw error
    }
    const keysFor = async (
      storeName: string,
      indexName: string
    ): Promise<IDBValidKey[]> =>
      requestToPromise(
        db
          .transaction(storeName, 'readonly')
          .objectStore(storeName)
          .index(indexName)
          .getAllKeys(IDBKeyRange.only(validated.id)) as IDBRequest<IDBValidKey[]>
      )
    const entityKeys = await keysFor(ENTITIES, 'byProject')
    const assetKeys = await keysFor(ASSETS, 'byProject')
    const snapshotKeys = await keysFor(SNAPSHOTS, 'byProject')
    const commitKeys = await keysFor(COMMITS, 'byProject')
    const branchKeys = await keysFor(BRANCHES, 'byProject')

    const tx = db.transaction([PROJECTS, ENTITIES, ASSETS, SNAPSHOTS, COMMITS, BRANCHES, SEARCH_CACHE], 'readwrite')
    for (const key of entityKeys) tx.objectStore(ENTITIES).delete(key)
    for (const key of assetKeys) tx.objectStore(ASSETS).delete(key)
    for (const key of snapshotKeys) tx.objectStore(SNAPSHOTS).delete(key)
    for (const key of commitKeys) tx.objectStore(COMMITS).delete(key)
    for (const key of branchKeys) tx.objectStore(BRANCHES).delete(key)
    tx.objectStore(SEARCH_CACHE).delete(validated.id)
    tx.objectStore(PROJECTS).put(this.toRow(validated))
    for (const [kind, collection] of Object.entries(ENTITY_KIND_TO_COLLECTION)) {
      const list = validated.entities[collection] as Array<{ id: string }>
      for (const entity of list) {
        tx.objectStore(ENTITIES).put({
          projectId: validated.id,
          kind,
          id: entity.id,
          data: entity
        })
      }
    }
    const assetBySha = new Map(assets.map((asset) => [asset.meta.sha256, asset]))
    for (const meta of validated.assetIndex) {
      const source = assetBySha.get(meta.sha256)
      if (!source) continue
      tx.objectStore(ASSETS).put({
        id: meta.id,
        projectId: validated.id,
        meta: { ...meta, projectId: validated.id },
        bytes: source.bytes.buffer.slice(
          source.bytes.byteOffset,
          source.bytes.byteOffset + source.bytes.byteLength
        )
      })
    }
    await transactionDone(tx)
    return {
      id: validated.id,
      name: validated.name,
      description: validated.description,
      ...(validated.coverAssetId ? { coverAssetId: validated.coverAssetId } : {}),
      formatVersion: 1,
      revision: validated.revision,
      createdAt: validated.createdAt,
      updatedAt: validated.updatedAt,
      entityCount: countEntities(validated),
      ...(validated.deletedAt ? { deletedAt: validated.deletedAt } : {})
    }
  }

  /** 供旧页面按需加载：结构化实体完整，文章/条目只保留索引摘要占位，新集合为空。 */
  async loadMetadataProject(projectId: string): Promise<Project> {
    await this.ensureContentMigrated(projectId)
    const db = await this.db()
    const tx = db.transaction([PROJECTS, ENTITIES, CONTENT_INDEX, ASSETS], 'readonly')
    const row = await requestToPromise(
      tx.objectStore(PROJECTS).get(projectId) as IDBRequest<ProjectRow | undefined>
    )
    if (!row) throw new StoreNotFoundError('工程', projectId)
    const indexRows = await requestToPromise(
      tx.objectStore(CONTENT_INDEX).index('byProject').getAll(IDBKeyRange.only(projectId)) as IDBRequest<
        ContentIndexRow[]
      >
    )
    const entities = emptyEntities()
    // 货币/五维图/模板也要保留（只裁掉货币正文）：workNode 会引用它们，缺了会让数据检查误判成“节点指向的文章不存在”并自动修复删节点
    const keepFromEntities = new Set([
      'character',
      'relation',
      'event',
      'map',
      'work',
      'workNode',
      'currency',
      'chartTemplate',
      'chart'
    ])
    for (const indexRow of indexRows) {
      if (!keepFromEntities.has(indexRow.kind)) continue
      const entityRow = await requestToPromise(
        tx.objectStore(ENTITIES).get([projectId, indexRow.kind, indexRow.id]) as IDBRequest<
          EntityRow | undefined
        >
      )
      if (!entityRow) continue
      const collection = ENTITY_KIND_TO_COLLECTION[indexRow.kind as EntityKind]
      if (collection) {
        const data =
          indexRow.kind === 'currency'
            ? stripHeavyEntity('currency', entityRow.data as never)
            : entityRow.data
        ;(entities[collection] as unknown as unknown[]).push(data)
      }
    }
    const firstCategory = row.settings.categories[0]?.id ?? 'cat_other'
    const documentStatuses = new Set(['idea', 'draft', 'revised', 'final'])
    const entryStatuses = new Set(['concept', 'draft', 'active', 'archived'])
    for (const indexRow of indexRows) {
      if (indexRow.kind === 'document') {
        const status = documentStatuses.has(indexRow.status) ? indexRow.status : 'draft'
        entities.documents.push({
          id: indexRow.id,
          title: indexRow.title || '未命名文档',
          order: 0,
          content: { type: 'doc', content: [] },
          contentText: '',
          wordCount: indexRow.wordCount,
          status: status as Project['entities']['documents'][number]['status'],
          tags: indexRow.tags ?? [],
          entityRefs: [],
          summary: indexRow.summary,
          ...(indexRow.deletedAt ? { deletedAt: indexRow.deletedAt } : {}),
          createdAt: indexRow.updatedAt,
          updatedAt: indexRow.updatedAt,
          revision: indexRow.revision
        })
      } else if (indexRow.kind === 'worldEntry') {
        const status = entryStatuses.has(indexRow.status) ? indexRow.status : 'concept'
        entities.worldEntries.push({
          id: indexRow.id,
          categoryId: indexRow.categoryId || firstCategory,
          title: indexRow.title || '未命名条目',
          aliases: [],
          summary: indexRow.summary,
          body: { type: 'doc', content: [] },
          bodyText: '',
          fields: {},
          tags: indexRow.tags ?? [],
          status: status as Project['entities']['worldEntries'][number]['status'],
          linkedEntityRefs: [],
          ...(indexRow.deletedAt ? { deletedAt: indexRow.deletedAt } : {}),
          createdAt: indexRow.updatedAt,
          updatedAt: indexRow.updatedAt,
          revision: indexRow.revision
        })
      }
    }
    const assetRows = await requestToPromise(
      tx.objectStore(ASSETS).index('byProject').getAll(IDBKeyRange.only(projectId)) as IDBRequest<
        AssetRow[]
      >
    )
    return {
      formatVersion: 1,
      id: row.id,
      name: row.name,
      description: row.description,
      ...(row.coverAssetId ? { coverAssetId: row.coverAssetId } : {}),
      settings: row.settings,
      entities,
      assetIndex: assetRows.map((item) => item.meta).sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      revision: row.revision,
      ...(row.deletedAt ? { deletedAt: row.deletedAt } : {})
    }
  }

  // ------------------------------------------------------------ ContentStore

  private async ensureContentMigrated(projectId: string): Promise<ProjectRow> {
    const db = await this.db()
    const row = await requestToPromise(
      db.transaction(PROJECTS, 'readonly').objectStore(PROJECTS).get(projectId) as IDBRequest<
        ProjectRow | undefined
      >
    )
    if (!row) throw new StoreNotFoundError('工程', projectId)
    if (row.contentVersion === 4) return row

    const entityRows = await requestToPromise(
      db
        .transaction(ENTITIES, 'readonly')
        .objectStore(ENTITIES)
        .index('byProject')
        .getAll(IDBKeyRange.only(projectId)) as IDBRequest<EntityRow[]>
    )
    const entities = emptyEntities()
    for (const entityRow of entityRows) {
      const collection = ENTITY_KIND_TO_COLLECTION[entityRow.kind as EntityKind]
      if (collection) {
        ;(entities[collection] as unknown as unknown[]).push(entityRow.data)
      }
    }
    const rawProject: Project = {
      formatVersion: 1,
      id: row.id,
      name: row.name,
      description: row.description,
      ...(row.coverAssetId ? { coverAssetId: row.coverAssetId } : {}),
      settings: row.settings,
      entities,
      assetIndex: [],
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      revision: row.revision,
      ...(row.deletedAt ? { deletedAt: row.deletedAt } : {})
    }
    const migrated = migrateProjectContent(rawProject)
    const newIndexRows = buildContentIndexRows(projectId, migrated)
    const searchDocs = buildSearchDocs(migrated)
    const now = nowIso()
    const shards: SearchShardRow[] = Array.from({ length: SEARCH_SHARD_COUNT }, (_, shard) => ({
      projectId,
      shard,
      docs: searchDocs.filter((doc) => shardOf(doc.id, SEARCH_SHARD_COUNT) === shard),
      updatedAt: now
    }))
    const linkRows = buildLinkRowsForProject(projectId, migrated)
    const entityCount = countEntities(migrated)

    const tx = db.transaction([PROJECTS, ENTITIES, CONTENT_INDEX, SEARCH_SHARDS, LINK_INDEX], 'readwrite')
    const entityStore = tx.objectStore(ENTITIES)
    const indexStore = tx.objectStore(CONTENT_INDEX)
    const shardStore = tx.objectStore(SEARCH_SHARDS)
    const linkStore = tx.objectStore(LINK_INDEX)

    const clearByIndex = async (store: IDBObjectStore, indexName: string): Promise<void> => {
      const keys = await requestToPromise(
        store.index(indexName).getAllKeys(IDBKeyRange.only(projectId)) as IDBRequest<IDBValidKey[]>
      )
      for (const key of keys) store.delete(key)
    }
    await clearByIndex(entityStore, 'byProject')
    await clearByIndex(indexStore, 'byProject')
    await clearByIndex(shardStore, 'byProject')
    const oldLinkKeys = await requestToPromise(
      linkStore
        .index('bySource')
        .getAllKeys(IDBKeyRange.bound([projectId, '', ''], [projectId, '\uffff', '\uffff'])) as IDBRequest<
        IDBValidKey[]
      >
    )
    for (const key of oldLinkKeys) linkStore.delete(key)

    for (const [kind, collection] of Object.entries(ENTITY_KIND_TO_COLLECTION)) {
      const list = migrated.entities[collection] as Array<{ id: string }>
      for (const entity of list) {
        entityStore.put({ projectId, kind, id: entity.id, data: entity })
      }
    }
    for (const indexRow of newIndexRows) indexStore.put(indexRow)
    for (const shard of shards) shardStore.put(shard)
    for (const linkRow of linkRows) linkStore.put(linkRow)
    const nextRow: ProjectRow = { ...row, contentVersion: 4, entityCount }
    tx.objectStore(PROJECTS).put(nextRow)
    await transactionDone(tx)
    this.migratedProjects.add(projectId)
    return nextRow
  }

  async loadShell(projectId: string): Promise<ProjectShell> {
    const row = await this.ensureContentMigrated(projectId)
    const db = await this.db()
    const tx = db.transaction([CONTENT_INDEX, ENTITIES], 'readonly')
    const indexStore = tx.objectStore(CONTENT_INDEX)
    const allRows = await requestToPromise(
      indexStore.index('byProject').getAll(IDBKeyRange.only(projectId)) as IDBRequest<ContentIndexRow[]>
    )
    const workRows = allRows.filter((item) => item.kind === 'work')
    const works: ProjectShell['works'] = []
    for (const workRow of workRows) {
      const entityRow = await requestToPromise(
        tx.objectStore(ENTITIES).get([projectId, 'work', workRow.id]) as IDBRequest<EntityRow | undefined>
      )
      if (entityRow) works.push(entityRow.data as ProjectShell['works'][number])
    }
    const countLive = (kind: string): number =>
      allRows.filter((item) => item.kind === kind && !item.deletedAt).length
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      ...(row.coverAssetId ? { coverAssetId: row.coverAssetId } : {}),
      formatVersion: 1,
      settings: row.settings,
      revision: row.revision,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      works: sortWorks(works).map((work) => structuredClone(work)),
      counts: {
        characters: countLive('character'),
        worldEntries: countLive('worldEntry'),
        relations: countLive('relation'),
        events: countLive('event'),
        maps: countLive('map'),
        documents: countLive('document'),
        workNodes: countLive('workNode'),
        works: works.filter((work) => !work.deletedAt).length,
        currencies: countLive('currency'),
        chartTemplates: countLive('chartTemplate'),
        charts: countLive('chart')
      }
    }
  }

  async listArticles(projectId: string, query: ContentQuery): Promise<ContentListResult> {
    await this.ensureContentMigrated(projectId)
    const db = await this.db()
    const allRows = await requestToPromise(
      db
        .transaction(CONTENT_INDEX, 'readonly')
        .objectStore(CONTENT_INDEX)
        .index('byProject')
        .getAll(IDBKeyRange.only(projectId)) as IDBRequest<ContentIndexRow[]>
    )
    const includeDeleted = Boolean(query.includeDeleted)
    const nodeRows = allRows.filter((item) => item.kind === 'workNode')
    const childCountMap = new Map<string, number>()
    for (const node of nodeRows) {
      if (node.deletedAt) continue
      const key = `${node.workId ?? ''}|${node.parentKey ?? ''}`
      childCountMap.set(key, (childCountMap.get(key) ?? 0) + 1)
    }
    const items: ContentNodeSummary[] = []

    if (query.scope === 'unassigned') {
      const targeted = new Set(
        nodeRows
          .filter((node) => !node.deletedAt && node.nodeType === 'article' && node.targetKind && node.targetId)
          .map((node) => `${node.targetKind}:${node.targetId}`)
      )
      for (const row of allRows) {
        if (!isArticleKind(row.kind)) continue
        if (query.kind && query.kind !== row.kind) continue
        if (!includeDeleted && row.deletedAt) continue
        if (targeted.has(`${row.kind}:${row.id}`)) continue
        const summary = indexRowToSummary(row, 0)
        summary.workId = query.workId ?? ''
        if (query.updatedSince && summary.updatedAt < query.updatedSince) continue
        if (!matchesContentQuery(summary, query.filter)) continue
        items.push(summary)
      }
      return paginateSummaries(items, query)
    }

    const parentFilter = query.mode === 'tree' ? (query.parentId ?? '') : undefined
    for (const row of nodeRows) {
      if (!includeDeleted && (row.deletedAt || row.targetDeletedAt)) continue
      if (query.workId && row.workId !== query.workId) continue
      if (query.mode === 'tree' && (row.parentKey ?? '') !== parentFilter) continue
      if (query.kind && row.targetKind !== query.kind) continue
      const childCount = childCountMap.get(`${row.workId ?? ''}|${row.id}`) ?? 0
      const summary = indexRowToSummary(row, childCount)
      if (query.updatedSince && summary.updatedAt < query.updatedSince) continue
      if (!matchesContentQuery(summary, query.filter)) continue
      items.push(summary)
    }
    return paginateSummaries(items, query)
  }

  async readArticle(
    projectId: string,
    kind: ContentArticleKind,
    id: string
  ): Promise<DocumentDoc | WorldEntry | Currency | ChartEntry> {
    await this.ensureContentMigrated(projectId)
    const db = await this.db()
    const row = await requestToPromise(
      db
        .transaction(ENTITIES, 'readonly')
        .objectStore(ENTITIES)
        .get([projectId, kind, id]) as IDBRequest<EntityRow | undefined>
    )
    if (!row) throw new StoreNotFoundError(kind, id)
    return structuredClone(row.data) as DocumentDoc | WorldEntry | Currency | ChartEntry
  }

  async locateArticle(
    projectId: string,
    kind: ContentArticleKind,
    id: string
  ): Promise<{ workId: string; nodeId: string } | null> {
    await this.ensureContentMigrated(projectId)
    const db = await this.db()
    const rows = await requestToPromise(
      db
        .transaction(CONTENT_INDEX, 'readonly')
        .objectStore(CONTENT_INDEX)
        .index('byTarget')
        .getAll([projectId, kind, id]) as IDBRequest<ContentIndexRow[]>
    )
    const node = rows.find((item) => item.kind === 'workNode' && !item.deletedAt && item.nodeType === 'article')
    return node ? { workId: node.workId ?? '', nodeId: node.id } : null
  }

  async commitContent(projectId: string, batch: ContentCommitBatch): Promise<ContentCommitResult> {
    await this.ensureContentMigrated(projectId)
    const db = await this.db()
    const patches = batch.patches ?? []
    const puts = batch.puts ?? []
    const deletes = batch.deletes ?? []
    const tx = db.transaction(
      [PROJECTS, ENTITIES, CONTENT_INDEX, COMMITS, BRANCHES, SEARCH_SHARDS, LINK_INDEX],
      'readwrite'
    )
    const projectStore = tx.objectStore(PROJECTS)
    const entityStore = tx.objectStore(ENTITIES)
    const indexStore = tx.objectStore(CONTENT_INDEX)
    const shardStore = tx.objectStore(SEARCH_SHARDS)
    const linkStore = tx.objectStore(LINK_INDEX)
    const commitStore = tx.objectStore(COMMITS)

    const row = await requestToPromise(projectStore.get(projectId) as IDBRequest<ProjectRow | undefined>)
    if (!row) {
      tx.abort()
      throw new StoreNotFoundError('工程', projectId)
    }
    if ((batch.project || batch.settings) && batch.projectBaseRevision !== row.revision) {
      tx.abort()
      throw new RevisionConflictError(batch.projectBaseRevision ?? -1, row.revision)
    }

    const beforeEntities = new Map<string, Entity | undefined>()
    const afterEntities = new Map<string, Entity | undefined>()
    const touched: Array<{ kind: EntityKind; id: string }> = []
    const touchedSet = new Set<string>()
    const touch = (kind: EntityKind, id: string): void => {
      const key = `${kind}:${id}`
      if (touchedSet.has(key)) return
      touchedSet.add(key)
      touched.push({ kind, id })
    }

    for (const patch of patches) {
      const entityRow = await requestToPromise(
        entityStore.get([projectId, patch.kind, patch.id]) as IDBRequest<EntityRow | undefined>
      )
      if (!entityRow) {
        tx.abort()
        throw new StoreNotFoundError(patch.kind, patch.id)
      }
      const existing = entityRow.data as Entity
      if (existing.revision !== patch.baseRevision) {
        tx.abort()
        throw new ContentRevisionConflictError(patch.kind, patch.id, patch.baseRevision, existing.revision)
      }
      beforeEntities.set(`${patch.kind}:${patch.id}`, structuredClone(existing))
      touch(patch.kind, patch.id)
    }
    for (const del of deletes) {
      const entityRow = await requestToPromise(
        entityStore.get([projectId, del.kind, del.id]) as IDBRequest<EntityRow | undefined>
      )
      if (!entityRow) {
        tx.abort()
        throw new StoreNotFoundError(del.kind, del.id)
      }
      const existing = entityRow.data as Entity
      if (existing.revision !== del.baseRevision) {
        tx.abort()
        throw new ContentRevisionConflictError(del.kind, del.id, del.baseRevision, existing.revision)
      }
      beforeEntities.set(`${del.kind}:${del.id}`, structuredClone(existing))
      touch(del.kind, del.id)
    }
    for (const put of puts) {
      const existingRow = await requestToPromise(
        entityStore.get([projectId, put.kind, put.entity.id]) as IDBRequest<EntityRow | undefined>
      )
      beforeEntities.set(
        `${put.kind}:${put.entity.id}`,
        existingRow ? structuredClone(existingRow.data as Entity) : undefined
      )
      touch(put.kind, put.entity.id)
    }

    const structuralKinds = new Set(['work', 'workNode', 'currency', 'chart', 'chartTemplate'])
    if (touched.some((item) => structuralKinds.has(item.kind))) {
      const allRows = await requestToPromise(
        entityStore.index('byProject').getAll(IDBKeyRange.only(projectId)) as IDBRequest<EntityRow[]>
      )
      const entities = emptyEntities()
      for (const entityRow of allRows) {
        const collection = ENTITY_KIND_TO_COLLECTION[entityRow.kind as EntityKind]
        if (collection) (entities[collection] as unknown as unknown[]).push(entityRow.data)
      }
      const projectForValidation: Project = {
        formatVersion: 1,
        id: row.id,
        name: row.name,
        description: row.description,
        settings: row.settings,
        entities,
        assetIndex: [],
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        revision: row.revision
      }
      const issues = validateContentBatch(projectForValidation, { ...batch, patches, puts, deletes })
      if (issues.length > 0) {
        tx.abort()
        throw new ContentValidationError(issues)
      }
    }

    const committedAt = nowIso()
    const revision = row.revision + 1
    const indexCache = new Map<string, ContentIndexRow | null>()
    const readIndexRow = async (kind: string, id: string): Promise<ContentIndexRow | null> => {
      const key = `${kind}:${id}`
      if (indexCache.has(key)) return indexCache.get(key) ?? null
      const found = await requestToPromise(
        indexStore.get([projectId, kind, id]) as IDBRequest<ContentIndexRow | undefined>
      )
      const value = found ?? null
      indexCache.set(key, value)
      return value
    }
    const putIndexRow = async (indexRow: ContentIndexRow): Promise<void> => {
      indexCache.set(`${indexRow.kind}:${indexRow.id}`, indexRow)
      await requestToPromise(indexStore.put(indexRow))
    }

    let liveDelta = 0
    for (const put of puts) {
      const entity = { ...structuredClone(put.entity), revision, updatedAt: committedAt } as Entity
      await requestToPromise(
        entityStore.put({ projectId, kind: put.kind, id: entity.id, data: entity })
      )
      afterEntities.set(`${put.kind}:${entity.id}`, entity)
    }
    for (const patch of patches) {
      const key = `${patch.kind}:${patch.id}`
      const base = (afterEntities.get(key) ?? beforeEntities.get(key)) as Entity | undefined
      if (!base) {
        tx.abort()
        throw new StoreNotFoundError(patch.kind, patch.id)
      }
      const merged = applyEntityPatch(base, patch, committedAt) as unknown as Record<string, unknown>
      const entity = { ...merged, id: patch.id, revision, updatedAt: committedAt } as unknown as Entity
      await requestToPromise(entityStore.put({ projectId, kind: patch.kind, id: patch.id, data: entity }))
      afterEntities.set(key, entity)
    }
    for (const del of deletes) {
      await requestToPromise(entityStore.delete([projectId, del.kind, del.id]))
      afterEntities.set(`${del.kind}:${del.id}`, undefined)
    }
    const countable = (kind: string): boolean =>
      kind !== 'work' && kind !== 'workNode'
    for (const item of touched) {
      if (!countable(item.kind)) continue
      const key = `${item.kind}:${item.id}`
      const before = beforeEntities.get(key)
      const after = afterEntities.get(key)
      const wasLive = Boolean(before && !before.deletedAt)
      const isLive = Boolean(after && !after.deletedAt)
      if (wasLive && !isLive) liveDelta -= 1
      else if (!wasLive && isLive) liveDelta += 1
    }

    // 更新索引行
    for (const item of touched) {
      const key = `${item.kind}:${item.id}`
      const after = afterEntities.get(key)
      if (!after) {
        await requestToPromise(indexStore.delete([projectId, item.kind, item.id]))
        indexCache.set(key, null)
        continue
      }
      if (item.kind === 'work') {
        await putIndexRow(buildWorkIndexRow(projectId, after as unknown as ProjectShell['works'][number]))
      } else if (item.kind === 'chartTemplate') {
        await putIndexRow(buildChartTemplateIndexRow(projectId, after as unknown as ChartTemplate))
      } else if (isArticleKind(item.kind)) {
        await putIndexRow(
          buildArticleIndexRow(projectId, item.kind, after as unknown as DocumentDoc | WorldEntry | Currency | ChartEntry)
        )
      } else if (item.kind === 'workNode') {
        const node = after as unknown as WorkNode
        let targetRow: ContentIndexRow | null = null
        if (node.nodeType === 'article' && node.targetKind && node.targetId) {
          targetRow = await readIndexRow(node.targetKind, node.targetId)
        }
        await putIndexRow(buildNodeIndexRow(projectId, node, targetRow ?? undefined))
      }
    }

    // 刷新指向被改文章的节点摘要快照
    const touchedNodeIds = new Set<string>()
    for (const item of touched) {
      if (item.kind === 'workNode') touchedNodeIds.add(item.id)
      if (!isArticleKind(item.kind)) continue
      const afterRow = indexCache.get(`${item.kind}:${item.id}`) ?? null
      const nodeRows = await requestToPromise(
        indexStore.index('byTarget').getAll([projectId, item.kind, item.id]) as IDBRequest<
          ContentIndexRow[]
        >
      )
      for (const nodeRow of nodeRows) {
        if (nodeRow.kind !== 'workNode') continue
        if (nodeRow.targetKind !== item.kind || nodeRow.targetId !== item.id) continue
        const updated: ContentIndexRow = { ...nodeRow }
        if (afterRow) {
          updated.targetTitle = afterRow.title
          updated.targetSummary = afterRow.summary
          updated.targetStatus = afterRow.status
          updated.targetTags = afterRow.tags
          updated.targetCategoryId = afterRow.categoryId
          updated.targetWordCount = afterRow.wordCount
          updated.targetUpdatedAt = afterRow.updatedAt
          updated.targetRevision = afterRow.revision
          if (afterRow.deletedAt) updated.targetDeletedAt = afterRow.deletedAt
          else delete updated.targetDeletedAt
          if (item.kind === 'currency' && afterRow.currencyJson) {
            updated.targetCurrency = afterRow.currencyJson
          }
        } else {
          delete updated.targetDeletedAt
          updated.targetTitle = ''
          updated.targetSummary = ''
          updated.targetStatus = ''
          updated.targetTags = []
          updated.targetCategoryId = ''
          updated.targetWordCount = 0
          updated.targetUpdatedAt = committedAt
          updated.targetRevision = 0
          delete updated.targetCurrency
        }
        await putIndexRow(updated)
        touchedNodeIds.add(updated.id)
      }
    }

    // 项目行
    const nextSettings = batch.settings ? { ...row.settings, ...batch.settings } : row.settings
    const nextRow: ProjectRow = {
      ...row,
      ...(batch.project?.name ? { name: batch.project.name.trim() } : {}),
      ...(batch.project?.description !== undefined ? { description: batch.project.description } : {}),
      settings: nextSettings,
      revision,
      updatedAt: committedAt,
      contentVersion: 4,
      entityCount: (row.entityCount ?? countEntities({ entities: emptyEntities() } as Project)) + liveDelta
    }
    if (batch.project?.coverAssetId === null) delete nextRow.coverAssetId
    else if (typeof batch.project?.coverAssetId === 'string') {
      nextRow.coverAssetId = batch.project.coverAssetId
    }
    await requestToPromise(projectStore.put(nextRow))

    // 搜索分片局部更新
    const searchableKinds = new Set(['document', 'worldEntry', 'currency', 'chart', 'chartTemplate', 'character', 'event', 'map'])
    const dirtyShards = new Map<number, string[]>()
    for (const item of touched) {
      if (!searchableKinds.has(item.kind)) continue
      const docId = `${item.kind}:${item.id}`
      const shard = shardOf(docId, SEARCH_SHARD_COUNT)
      const bucket = dirtyShards.get(shard)
      if (bucket) bucket.push(docId)
      else dirtyShards.set(shard, [docId])
    }
    if (dirtyShards.size > 0) {
      const templates = afterEntities.size > 0
        ? await (async () => {
            const rows = await requestToPromise(
              indexStore.index('byProjectKind').getAll([projectId, 'chartTemplate']) as IDBRequest<
                ContentIndexRow[]
              >
            )
            const result: ChartTemplate[] = []
            for (const templateRow of rows) {
              if (templateRow.id) {
                const er = await requestToPromise(
                  entityStore.get([projectId, 'chartTemplate', templateRow.id]) as IDBRequest<
                    EntityRow | undefined
                  >
                )
                if (er) result.push(er.data as ChartTemplate)
              }
            }
            return result
          })()
        : []
      for (const [shard, docIds] of dirtyShards) {
        const existing = await requestToPromise(
          shardStore.get([projectId, shard]) as IDBRequest<SearchShardRow | undefined>
        )
        const affected = new Set(docIds)
        const docs = (existing?.docs ?? []).filter((doc) => !affected.has(doc.id))
        for (const item of touched) {
          if (!searchableKinds.has(item.kind)) continue
          const docId = `${item.kind}:${item.id}`
          if (shardOf(docId, SEARCH_SHARD_COUNT) !== shard || !affected.has(docId)) continue
          const after = afterEntities.get(`${item.kind}:${item.id}`)
          if (!after) continue
          const doc = buildSearchDocForEntity(item.kind, after, templates)
          if (doc) docs.push(doc)
        }
        await requestToPromise(
          shardStore.put({ projectId, shard, docs, updatedAt: committedAt } satisfies SearchShardRow)
        )
      }
    }

    // 链接索引更新
    for (const item of touched) {
      if (!isArticleKind(item.kind)) continue
      const sourceKeys = await requestToPromise(
        linkStore
          .index('bySource')
          .getAllKeys([projectId, item.kind, item.id]) as IDBRequest<IDBValidKey[]>
      )
      for (const key of sourceKeys) linkStore.delete(key)
      const after = afterEntities.get(`${item.kind}:${item.id}`)
      if (after) {
        for (const linkRow of buildLinkRowsForEntity(projectId, item.kind, after)) {
          linkStore.put(linkRow)
        }
      }
    }

    // 提交记录与分支
    const changes = buildContentCommitChanges(beforeEntities, afterEntities, nextSettings)
    if (batch.settings) changes.push({ kind: 'settings', id: 'settings', label: '工程设置', action: 'modified' })
    if (batch.project) changes.push({ kind: 'meta', id: 'meta', label: '工程信息', action: 'modified' })
    const recordBatch: CommitBatch = {
      baseRevision: row.revision,
      puts: [],
      deletes: [],
      ...(batch.branchId ?? batch.commit?.branchId
        ? { branchId: batch.branchId ?? batch.commit?.branchId }
        : {}),
      commit: {
        source: batch.commit?.source ?? 'local',
        ...(batch.commit?.label ? { label: batch.commit.label } : {}),
        ...(batch.commit?.branchId ? { branchId: batch.commit.branchId } : {}),
        changes
      }
    }
    await requestToPromise(
      commitStore.put(
        buildCommitRecord({ projectId, revision, createdAt: committedAt, batch: recordBatch })
      )
    )
    await this.touchBranchTx(tx, projectId, batch.branchId ?? batch.commit?.branchId, revision, row.revision)
    await this.pruneCommits(tx, projectId)

    const entityRevisions: Record<string, number> = {}
    for (const item of touched) {
      if (afterEntities.get(`${item.kind}:${item.id}`)) {
        entityRevisions[`${item.kind}:${item.id}`] = revision
      }
    }
    const summaries: ContentNodeSummary[] = []
    const summarized = new Set<string>()
    for (const nodeId of touchedNodeIds) {
      const nodeRow = await readIndexRow('workNode', nodeId)
      if (!nodeRow) continue
      const childRows = await requestToPromise(
        indexStore
          .index('byWorkParentOrder')
          .getAll(
            IDBKeyRange.bound(
              [projectId, nodeRow.workId ?? '', nodeId],
              [projectId, nodeRow.workId ?? '', nodeId, Number.MAX_SAFE_INTEGER, '\uffff']
            )
          ) as IDBRequest<ContentIndexRow[]>
      )
      const childCount = childRows.filter((item) => !item.deletedAt).length
      summaries.push(indexRowToSummary(nodeRow, childCount))
      summarized.add(`workNode:${nodeId}`)
    }
    for (const item of touched) {
      if (!isArticleKind(item.kind)) continue
      const key = `${item.kind}:${item.id}`
      const articleRow = indexCache.get(key) ?? null
      if (!articleRow) continue
      if (summarized.has(`article:${key}`)) continue
      const nodeRows = await requestToPromise(
        indexStore.index('byTarget').getAll([projectId, item.kind, item.id]) as IDBRequest<
          ContentIndexRow[]
        >
      )
      const liveNodes = nodeRows.filter(
        (nodeRow) => nodeRow.kind === 'workNode' && nodeRow.nodeType === 'article' && !nodeRow.deletedAt
      )
      if (liveNodes.length === 0) {
        if (!summarized.has(`article:${key}`)) {
          summaries.push(indexRowToSummary(articleRow, 0))
          summarized.add(`article:${key}`)
        }
      }
    }

    await transactionDone(tx)
    return { revision, committedAt, entityRevisions, summaries }
  }

  async searchArticles(projectId: string, query: ContentSearchQuery): Promise<ContentSearchResult> {
    await this.ensureContentMigrated(projectId)
    const needle = query.q.trim()
    if (!needle) return { items: [] }
    const db = await this.db()
    const tx = db.transaction([SEARCH_SHARDS, CONTENT_INDEX], 'readonly')
    const shardRows = await requestToPromise(
      tx.objectStore(SEARCH_SHARDS).index('byProject').getAll(IDBKeyRange.only(projectId)) as IDBRequest<
        SearchShardRow[]
      >
    )
    const docs = shardRows.flatMap((shard) => shard.docs ?? [])
    const indexRows = await requestToPromise(
      tx.objectStore(CONTENT_INDEX).index('byProject').getAll(IDBKeyRange.only(projectId)) as IDBRequest<
        ContentIndexRow[]
      >
    )
    const rowMap = new Map(indexRows.map((item) => [`${item.kind}:${item.id}`, item]))
    const nodeRows = indexRows.filter((item) => item.kind === 'workNode' && !item.deletedAt)
    const scored = searchDocsBySubstring(docs, needle)
    const results: Array<{ item: SearchResultItem; score: number }> = []
    for (const { doc, score } of scored) {
      if (query.kind && doc.kind !== query.kind) continue
      const key = `${doc.kind}:${doc.refId}`
      const articleRow = rowMap.get(key)
      if (!articleRow) continue
      let workId: string | undefined
      let nodeId: string | undefined
      if (isArticleKind(doc.kind)) {
        const node = nodeRows.find(
          (item) => item.targetKind === doc.kind && item.targetId === doc.refId
        )
        if (query.workId) {
          if (!node || node.workId !== query.workId) continue
        }
        if (node) {
          workId = node.workId
          nodeId = node.id
        }
      } else if (query.workId) {
        continue
      }
      results.push({
        score,
        item: {
          kind: doc.kind,
          id: doc.refId,
          title: doc.title,
          snippet: truncate([doc.subtitle, doc.text].filter(Boolean).join(' · '), 120),
          updatedAt: articleRow.updatedAt,
          ...(workId ? { workId } : {}),
          ...(nodeId ? { nodeId } : {})
        }
      })
    }
    results.sort(
      (a, b) =>
        b.score - a.score ||
        b.item.updatedAt.localeCompare(a.item.updatedAt) ||
        a.item.id.localeCompare(b.item.id)
    )
    const limit = Math.max(1, Math.min(100, Math.floor(query.limit ?? 30)))
    let offset = 0
    if (query.cursor) {
      try {
        const padded = query.cursor
          .replace(/-/g, '+')
          .replace(/_/g, '/')
          .padEnd(Math.ceil(query.cursor.length / 4) * 4, '=')
        const binary = atob(padded)
        const bytes = new Uint8Array(binary.length)
        for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
        const parsed = JSON.parse(new TextDecoder().decode(bytes)) as { o?: number }
        if (typeof parsed.o === 'number' && parsed.o >= 0) offset = Math.floor(parsed.o)
      } catch {
        offset = 0
      }
    }
    const page = results.slice(offset, offset + limit)
    let nextCursor: string | undefined
    if (results.length > offset + limit) {
      const json = JSON.stringify({ o: offset + limit })
      let binary = ''
      for (const byte of new TextEncoder().encode(json)) binary += String.fromCharCode(byte)
      nextCursor = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
    }
    return {
      items: page.map((entry) => entry.item),
      ...(nextCursor ? { nextCursor } : {})
    }
  }

  async backlinks(
    projectId: string,
    target: { kind: EntityKind; id?: string; title?: string }
  ): Promise<ContentNodeSummary[]> {
    await this.ensureContentMigrated(projectId)
    const db = await this.db()
    const tx = db.transaction([CONTENT_INDEX, LINK_INDEX], 'readonly')
    const indexStore = tx.objectStore(CONTENT_INDEX)
    const linkStore = tx.objectStore(LINK_INDEX)
    let title = target.title
    if (!title && target.id) {
      const targetRow = await requestToPromise(
        indexStore.get([projectId, target.kind, target.id]) as IDBRequest<ContentIndexRow | undefined>
      )
      title = targetRow?.title
    }
    const keys = new Set<string>()
    if (target.id) keys.add(`${target.kind}:${target.id}`)
    if (title) keys.add(`title:${normalizeTitle(title)}`)
    const sourceMap = new Map<string, { kind: string; id: string }>()
    for (const targetKey of keys) {
      const linkRows = await requestToPromise(
        linkStore
          .index('byProjectTarget')
          .getAll(
            IDBKeyRange.bound(
              [projectId, targetKey],
              [projectId, targetKey, '\uffff', '\uffff']
            )
          ) as IDBRequest<LinkIndexRow[]>
      )
      for (const linkRow of linkRows) {
        if (linkRow.sourceKind === target.kind && linkRow.sourceId === target.id) continue
        sourceMap.set(`${linkRow.sourceKind}:${linkRow.sourceId}`, {
          kind: linkRow.sourceKind,
          id: linkRow.sourceId
        })
      }
    }
    const results: ContentNodeSummary[] = []
    for (const source of sourceMap.values()) {
      const articleRow = await requestToPromise(
        indexStore.get([projectId, source.kind, source.id]) as IDBRequest<ContentIndexRow | undefined>
      )
      if (!articleRow || articleRow.deletedAt) continue
      const nodeRows = await requestToPromise(
        indexStore.index('byTarget').getAll([projectId, source.kind, source.id]) as IDBRequest<
          ContentIndexRow[]
        >
      )
      const nodeRow = nodeRows.find((item) => item.kind === 'workNode' && !item.deletedAt)
      if (nodeRow) {
        const childRows = await requestToPromise(
          indexStore
            .index('byWorkParentOrder')
            .getAll(
              IDBKeyRange.bound(
                [projectId, nodeRow.workId ?? '', nodeRow.id],
                [projectId, nodeRow.workId ?? '', nodeRow.id, Number.MAX_SAFE_INTEGER, '\uffff']
              )
            ) as IDBRequest<ContentIndexRow[]>
        )
        results.push(indexRowToSummary(nodeRow, childRows.filter((item) => !item.deletedAt).length))
      } else {
        results.push(indexRowToSummary(articleRow, 0))
      }
    }
    return results.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  async listChartTemplates(projectId: string): Promise<ChartTemplate[]> {
    await this.ensureContentMigrated(projectId)
    const db = await this.db()
    const tx = db.transaction([CONTENT_INDEX, ENTITIES], 'readonly')
    const rows = await requestToPromise(
      tx
        .objectStore(CONTENT_INDEX)
        .index('byProjectKind')
        .getAll([projectId, 'chartTemplate']) as IDBRequest<ContentIndexRow[]>
    )
    const result: ChartTemplate[] = []
    for (const row of rows) {
      if (row.deletedAt) continue
      const entityRow = await requestToPromise(
        tx.objectStore(ENTITIES).get([projectId, 'chartTemplate', row.id]) as IDBRequest<
          EntityRow | undefined
        >
      )
      if (entityRow) result.push(structuredClone(entityRow.data as ChartTemplate))
    }
    return result.sort(
      (a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.title.localeCompare(b.title, 'zh-CN')
    )
  }

  async listCharts(projectId: string, query: ChartsQuery = {}): Promise<ChartEntry[]> {
    await this.ensureContentMigrated(projectId)
    const db = await this.db()
    const tx = db.transaction([CONTENT_INDEX, ENTITIES], 'readonly')
    const rows = await requestToPromise(
      tx.objectStore(CONTENT_INDEX).index('byProjectKind').getAll([projectId, 'chart']) as IDBRequest<
        ContentIndexRow[]
      >
    )
    const filtered = rows.filter((row) => {
      if (!query.includeDeleted && row.deletedAt) return false
      if (query.templateId && (row.templateId ?? '') !== query.templateId) return false
      if (query.standaloneOnly && row.chartTargetKey) return false
      if (query.targetKind && row.targetKind !== query.targetKind) return false
      if (query.targetId && row.targetId !== query.targetId) return false
      return true
    })
    const result: ChartEntry[] = []
    for (const row of filtered) {
      const entityRow = await requestToPromise(
        tx.objectStore(ENTITIES).get([projectId, 'chart', row.id]) as IDBRequest<EntityRow | undefined>
      )
      if (entityRow) result.push(structuredClone(entityRow.data as ChartEntry))
    }
    return result
  }

  async saveArticleDraft(projectId: string, draft: ContentDraft): Promise<void> {
    const db = await this.db()
    const tx = db.transaction(CONTENT_DRAFTS, 'readwrite')
    tx.objectStore(CONTENT_DRAFTS).put(draft)
    await transactionDone(tx)
  }

  async readArticleDraft(
    projectId: string,
    kind: string,
    id: string
  ): Promise<ContentDraft | undefined> {
    const db = await this.db()
    const row = await requestToPromise(
      db
        .transaction(CONTENT_DRAFTS, 'readonly')
        .objectStore(CONTENT_DRAFTS)
        .get([projectId, kind, id]) as IDBRequest<ContentDraft | undefined>
    )
    return row
  }

  async deleteArticleDraft(projectId: string, kind: string, id: string): Promise<void> {
    const db = await this.db()
    const tx = db.transaction(CONTENT_DRAFTS, 'readwrite')
    tx.objectStore(CONTENT_DRAFTS).delete([projectId, kind, id])
    await transactionDone(tx)
  }

  async deleteProjectDrafts(projectId: string): Promise<void> {
    const db = await this.db()
    const tx = db.transaction(CONTENT_DRAFTS, 'readwrite')
    const store = tx.objectStore(CONTENT_DRAFTS)
    const keys = await requestToPromise(
      store.index('byProject').getAllKeys(IDBKeyRange.only(projectId)) as IDBRequest<IDBValidKey[]>
    )
    for (const key of keys) store.delete(key)
    await transactionDone(tx)
  }

  async getUsage(): Promise<{ bytes: number; quota?: number }> {    const db = await this.db()
    const rows = await requestToPromise(
      db.transaction(ASSETS, 'readonly').objectStore(ASSETS).getAll() as IDBRequest<AssetRow[]>
    )
    const bytes = rows.reduce((sum, row) => sum + row.meta.size, 0)
    if (navigator.storage?.estimate) {
      const estimate = await navigator.storage.estimate()
      return { bytes, quota: estimate.quota }
    }
    return { bytes }
  }

  async close(): Promise<void> {
    // 共享连接由 openWorkspaceDatabase 统一管理，这里只释放本实例创建的 object URL
    for (const url of this.urlCache.values()) URL.revokeObjectURL(url)
    this.urlCache.clear()
  }
}
