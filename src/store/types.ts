import type {
  AssetMeta,
  BranchInput,
  BranchPatch,
  Character,
  ChartEntry,
  ChartTemplate,
  CommitInput,
  CommitRecord,
  Currency,
  DocumentDoc,
  EntityKind,
  HistoryBranch,
  MapDoc,
  Project,
  ProjectMeta,
  Relation,
  SearchCacheRecord,
  Settings,
  SnapshotKind,
  SnapshotMeta,
  TimelineEvent,
  Work,
  WorkNode,
  WorldEntry
} from '../schema'

export type StoreKind = 'memory' | 'indexeddb' | 'remote'

export type Entity =
  | Character
  | WorldEntry
  | Relation
  | TimelineEvent
  | MapDoc
  | DocumentDoc
  | Work
  | WorkNode
  | Currency
  | ChartTemplate
  | ChartEntry

export interface EntityPut {
  kind: EntityKind
  entity: Entity
}

export interface EntityDelete {
  kind: EntityKind
  id: string
}

export interface ProjectMetaPatch {
  name?: string
  description?: string
  coverAssetId?: string | null
}

/**
 * 一次提交。实体、工程设置、工程元信息与历史记录在同一个事务内完成，
 * 因此一次提交只递增一个 revision。
 */
export interface CommitBatch {
  baseRevision: number
  puts: EntityPut[]
  deletes: EntityDelete[]
  settings?: Partial<Settings>
  project?: ProjectMetaPatch
  commit?: CommitInput
  /** 本次提交归属的历史分支；缺省时归入工程默认分支。 */
  branchId?: string
}

export interface CommitResult {
  revision: number
  committedAt: string
}

export interface CommitListOptions {
  limit?: number
  /** 游标：返回该提交记录之前（更旧）的记录。 */
  before?: string
  /** 只返回指定分支的提交。 */
  branchId?: string
}

export interface PutAssetInput {
  name: string
  mime: string
  bytes: Uint8Array
  width?: number
  height?: number
}

export interface AssetReference {
  kind: EntityKind | 'project'
  id: string
  label: string
}

export interface ProjectStore {
  readonly kind: StoreKind
  listProjects(): Promise<ProjectMeta[]>
  createProject(input: { name: string; description?: string }): Promise<ProjectMeta>
  renameProject(id: string, name: string, description?: string): Promise<void>
  /** 软删除工程（进入回收站）。 */
  deleteProject(id: string): Promise<void>
  listTrashedProjects(): Promise<ProjectMeta[]>
  restoreProject(id: string): Promise<void>
  /** 彻底删除工程及其全部数据。 */
  purgeProject(id: string): Promise<void>
  loadProject(id: string): Promise<Project>
  commit(projectId: string, batch: CommitBatch): Promise<CommitResult>
  /** 更新工程级设置（字段定义、分类、关系类型、纪年、主题）。 */
  updateSettings(
    projectId: string,
    settings: Partial<Settings>,
    baseRevision?: number
  ): Promise<CommitResult>
  listCommits(projectId: string, options?: CommitListOptions): Promise<CommitRecord[]>
  readCommit(projectId: string, commitId: string): Promise<CommitRecord>
  listBranches(projectId: string): Promise<HistoryBranch[]>
  createBranch(projectId: string, input: BranchInput): Promise<HistoryBranch>
  updateBranch(projectId: string, branchId: string, patch: BranchPatch): Promise<HistoryBranch>
  deleteBranch(projectId: string, branchId: string): Promise<void>
  switchBranch(projectId: string, branchId: string): Promise<CommitResult>
  readSearchCache(projectId: string): Promise<SearchCacheRecord | undefined>
  writeSearchCache(record: SearchCacheRecord): Promise<void>
  deleteSearchCache(projectId: string): Promise<void>
  listSnapshots(projectId: string): Promise<SnapshotMeta[]>
  createSnapshot(projectId: string, label?: string, kind?: SnapshotKind): Promise<SnapshotMeta>
  readSnapshot(projectId: string, snapshotId: string): Promise<Project>
  restoreSnapshot(projectId: string, snapshotId: string): Promise<CommitResult>
  putAsset(projectId: string, input: PutAssetInput): Promise<AssetMeta>
  getAssetUrl(projectId: string, assetId: string): Promise<string>
  deleteAsset(projectId: string, assetId: string): Promise<void>
  getUsage(): Promise<{ bytes: number; quota?: number }>
  close?(): Promise<void>
}
