import { gunzipSync, gzipSync } from 'fflate'
import type {
  AssetMeta,
  BranchInput,
  BranchPatch,
  CommitRecord,
  EntityKind,
  HistoryBranch,
  Project,
  ProjectMeta,
  SearchCacheRecord,
  SnapshotKind,
  SnapshotMeta
} from '../schema'
import { ENTITY_KIND_TO_COLLECTION, ProjectSchema } from '../schema'
import { createProject } from '../model/factories'
import { migrateProject } from '../model/migrations'
import { collectAssetReferences } from '../services/assets'
import { countEntities } from '../services/mutation'
import { buildCommitRecord, diffProject, HISTORY_LIMIT } from '../services/history'
import { AssetInUseError, RevisionConflictError, StoreNotFoundError } from '../store/errors'
import type {
  CommitBatch,
  CommitListOptions,
  CommitResult,
  ProjectStore,
  PutAssetInput,
  StoreKind
} from '../store/types'
import { sha256Hex } from '../utils/hash'
import { newId, nowIso } from '../utils/id'
import { branchColor, DEFAULT_BRANCH_NAME, ensureDefaultBranch } from '../services/branches'
import { openWorkspaceDatabase, WORKSPACE_STORES } from './database'

const {
  projects: PROJECTS,
  entities: ENTITIES,
  assets: ASSETS,
  snapshots: SNAPSHOTS,
  commits: COMMITS,
  branches: BRANCHES,
  searchCache: SEARCH_CACHE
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

export class IndexedDbStore implements ProjectStore {
  readonly kind: StoreKind = 'indexeddb'
  private urlCache = new Map<string, string>()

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
      const project = await this.buildProject(db, row)
      result.push({
        id: row.id,
        name: row.name,
        description: row.description,
        ...(row.coverAssetId ? { coverAssetId: row.coverAssetId } : {}),
        formatVersion: 1,
        revision: row.revision,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        entityCount: countEntities(project)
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
      const project = await this.buildProject(db, row)
      result.push({
        id: row.id,
        name: row.name,
        description: row.description,
        ...(row.coverAssetId ? { coverAssetId: row.coverAssetId } : {}),
        formatVersion: 1,
        revision: row.revision,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        entityCount: countEntities(project),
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
      [PROJECTS, ENTITIES, ASSETS, SNAPSHOTS, COMMITS, BRANCHES, SEARCH_CACHE],
      'readwrite'
    )
    const entityIndex = tx.objectStore(ENTITIES).index('byProject')
    const assetIndex = tx.objectStore(ASSETS).index('byProject')
    const snapshotIndex = tx.objectStore(SNAPSHOTS).index('byProject')
    const commitIndex = tx.objectStore(COMMITS).index('byProject')
    const branchIndex = tx.objectStore(BRANCHES).index('byProject')

    for (const store of [
      { index: entityIndex, store: tx.objectStore(ENTITIES) },
      { index: assetIndex, store: tx.objectStore(ASSETS) },
      { index: snapshotIndex, store: tx.objectStore(SNAPSHOTS) },
      { index: commitIndex, store: tx.objectStore(COMMITS) },
      { index: branchIndex, store: tx.objectStore(BRANCHES) }
    ]) {
      const cursorReq = store.index.openKeyCursor(IDBKeyRange.only(id))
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
      documents: []
    }
    for (const entityRow of entityRows) {
      const collection = ENTITY_KIND_TO_COLLECTION[entityRow.kind as EntityKind]
      if (collection) {
        ;(entities[collection] as unknown as unknown[]).push(entityRow.data)
      }
    }
    return {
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
    }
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
    projectStore.put(nextRow)
    commitStore.put(buildCommitRecord({ projectId, revision, createdAt: committedAt, batch }))
    await this.touchBranchTx(tx, projectId, batch.branchId, revision, row.revision)
    await this.pruneCommits(tx, projectId)
    await transactionDone(tx)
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
