import type {
  AssetMeta,
  BranchInput,
  BranchPatch,
  CommitRecord,
  HistoryBranch,
  Project,
  ProjectMeta,
  SearchCacheRecord,
  Settings,
  SnapshotMeta
} from '../schema'
import type { CommitBatch, CommitListOptions, CommitResult } from '../store/types'
import type { RepairReport } from '../services/repair'

/** 协议版本与应用层常量；server 与 webui 共用，避免两端漂移。 */
export const PROTOCOL_VERSION = 1
export const WS_PATH = '/ws/v1'
export const WS_SUBPROTOCOL = 'oceditor-v1'
export const CHUNK_SIZE = 256 * 1024
export const MAX_WS_FRAME_BYTES = 1024 * 1024
/** 二进制分片帧的类型字节。 */
export const CHUNK_FRAME_TYPE = 0x01
const CHUNK_HEADER_MAX = 4096

export const REPO_OPS = [
  'projects.list',
  'projects.create',
  'projects.get',
  'projects.rename',
  'projects.delete',
  'projects.restore',
  'settings.update',
  'commit.create',
  'history.list',
  'history.get',
  'branches.list',
  'branches.create',
  'branches.update',
  'branches.delete',
  'branches.switch',
  'searchCache.read',
  'searchCache.write',
  'backups.list',
  'backups.create',
  'backups.delete',
  'backups.restore',
  'snapshots.list',
  'snapshots.create',
  'snapshots.get',
  'snapshots.restore',
  'assets.upload',
  'assets.download',
  'assets.delete',
  'export.download',
  'import.upload',
  'maintenance.report',
  'maintenance.repair',
  'admin.status',
  'admin.users.list',
  'admin.users.create',
  'admin.users.update',
  'admin.users.delete',
  'admin.users.setPassword',
  'admin.roles.list',
  'admin.roles.create',
  'admin.roles.update',
  'admin.roles.delete',
  'admin.permissions.list',
  'admin.permissions.create',
  'admin.permissions.update',
  'admin.permissions.delete',
  'admin.sessions.list',
  'admin.sessions.revoke',
  'admin.devices.list',
  'admin.devices.revoke',
  'admin.invites.list',
  'admin.invites.create',
  'admin.invites.revoke',
  'projects.members.list',
  'projects.members.set',
  'projects.members.remove',
  'projects.members.candidates',
  'admin.audit.list',
  'projects.audit.list',
  'content.shell',
  'content.list',
  'content.get',
  'content.commit',
  'content.search',
  'content.locate',
  'content.backlinks',
  'content.chartTemplates',
  'content.charts'
] as const

export type OpName = (typeof REPO_OPS)[number]
export type UploadOpName = 'assets.upload' | 'import.upload'
export type BinaryOpName = 'assets.download' | 'export.download'

export function isUploadOp(op: string): op is UploadOpName {
  return op === 'assets.upload' || op === 'import.upload'
}

export function isBinaryOp(op: string): op is BinaryOpName {
  return op === 'assets.download' || op === 'export.download'
}

export interface RpcError {
  /** 与旧 HTTP 错误体保持一致，例如 revision_conflict / asset_in_use / project_exists。 */
  code: string
  message: string
  details?: unknown
}

export interface ServerHello {
  status: string
  version: string
  apiVersion: number
  dataDir: string
  uptime: number
  formats: string[]
  maxAssetBytes: number
  wsPath: string
}

export interface StreamMeta {
  mime: string
  filename: string
  size: number
}

export type ClientFrame =
  | { v: 1; type: 'hello'; token?: string; client?: { name: string; version?: string } }
  | { v: 1; type: 'req'; id: string; op: OpName; payload?: unknown }
  | { v: 1; type: 'upload-begin'; id: string; op: UploadOpName; payload: unknown }
  | { v: 1; type: 'upload-end'; id: string; size: number; sha256: string }
  | { v: 1; type: 'abort'; id: string }
  | { v: 1; type: 'ping'; t: number }

export type ServerFrame =
  | { v: 1; type: 'hello-ack'; server: ServerHello }
  | { v: 1; type: 'res'; id: string; ok: true; payload: unknown }
  | { v: 1; type: 'res'; id: string; ok: false; error: RpcError }
  | { v: 1; type: 'upload-ready'; id: string }
  | { v: 1; type: 'stream-begin'; id: string; meta: StreamMeta }
  | { v: 1; type: 'stream-end'; id: string; ok: true }
  | { v: 1; type: 'pong'; t: number }

/** 历史列表项：不含变化明细，明细按需拉取。 */
export type CommitListItem = Omit<CommitRecord, 'changes'>

export interface BackupManifestInfo {
  id: string
  createdAt: string
  label: string
  database: string
  databaseSize: number
  assetCount: number
  assets: Record<string, string>
}

export interface BackupListResult {
  enabled: boolean
  intervalHours: number
  retain: number
  backups: BackupManifestInfo[]
}

export interface MaintenanceProjectReport extends RepairReport {
  projectId: string
  name?: string
}

export type MaintenanceReportResult =
  | (RepairReport & { projectId: string })
  | { issueCount: number; reports: MaintenanceProjectReport[] }

export interface MaintenanceRepairResult {
  projectId: string
  fixed: number
  remaining: number
  revision: number
  report: RepairReport
}

export type ExportFormat = 'oce' | 'json' | 'md' | 'html'

/** 审计日志查询过滤条件（服务器级与工程级共用）。 */
export interface AuditFilterPayload {
  limit?: number
  before?: string
  projectId?: string
  userId?: string
  action?: string
  result?: string
}

export interface OpPayloadMap {
  'projects.list': { trash?: boolean }
  'projects.create': { name?: string; description?: string; project?: Project }
  'projects.get': { id: string }
  'projects.rename': {
    id: string
    name?: string
    description?: string
    coverAssetId?: string | null
    baseRevision: number
  }
  'projects.delete': { id: string; confirm: string; purge?: boolean }
  'projects.restore': { id: string }
  'settings.update': { id: string; settings: Partial<Settings>; baseRevision?: number }
  'commit.create': { id: string; batch: CommitBatch }
  'history.list': { id: string } & CommitListOptions
  'history.get': { id: string; commitId: string }
  'branches.list': { id: string }
  'branches.create': { id: string; input: BranchInput }
  'branches.update': { id: string; branchId: string; patch: BranchPatch }
  'branches.delete': { id: string; branchId: string }
  'branches.switch': { id: string; branchId: string }
  'searchCache.read': { id: string }
  'searchCache.write': { record: SearchCacheRecord }
  'backups.list': Record<string, never>
  'backups.create': { label?: string }
  'backups.delete': { id: string }
  'backups.restore': { id: string }
  'snapshots.list': { id: string }
  'snapshots.create': { id: string; label?: string }
  'snapshots.get': { id: string; snapshotId: string }
  'snapshots.restore': { id: string; snapshotId: string }
  'assets.upload': { projectId: string; name: string; mime: string; size: number }
  'assets.download': { projectId: string; assetId: string }
  'assets.delete': { projectId: string; assetId: string }
  'export.download': { projectId: string; format: ExportFormat }
  'import.upload': { projectId: string; overwrite: boolean; size: number }
  'maintenance.report': { projectId?: string }
  'maintenance.repair': { projectId: string; safeOnly?: boolean }
  'admin.status': Record<string, never>
  'admin.users.list': Record<string, never>
  'admin.users.create': { name: string; displayName?: string; password?: string; role: string }
  'admin.users.update': { id: string; displayName?: string; role?: string; disabled?: boolean }
  'admin.users.delete': { id: string }
  'admin.users.setPassword': { id: string; newPassword: string }
  'admin.roles.list': Record<string, never>
  'admin.roles.create': { key: string; name: string; description?: string; permissions: string[] }
  'admin.roles.update': { key: string; name?: string; description?: string; permissions?: string[] }
  'admin.roles.delete': { key: string }
  'admin.permissions.list': Record<string, never>
  'admin.permissions.create': { code: string; name: string; description?: string; group?: string }
  'admin.permissions.update': { code: string; name?: string; description?: string; group?: string }
  'admin.permissions.delete': { code: string }
  'admin.sessions.list': Record<string, never>
  'admin.sessions.revoke': { id: string }
  'admin.devices.list': Record<string, never>
  'admin.devices.revoke': { id: string }
  'admin.invites.list': Record<string, never>
  'admin.invites.create': { role: string; ttlHours?: number }
  'admin.invites.revoke': { id: string }
  'projects.members.list': { id: string }
  'projects.members.set': { id: string; userId: string; access: 'read' | 'write' | 'owner' }
  'projects.members.remove': { id: string; userId: string }
  'projects.members.candidates': { id: string }
  'admin.audit.list': AuditFilterPayload
  'projects.audit.list': AuditFilterPayload & { id: string }
  'content.shell': { id: string }
  'content.list': { id: string; query?: Record<string, unknown> }
  'content.get': { id: string; kind: string; targetId: string }
  'content.commit': { id: string; batch?: Record<string, unknown> }
  'content.search': { id: string; query?: Record<string, unknown> }
  'content.locate': { id: string; kind: string; targetId: string }
  'content.backlinks': { id: string; target?: Record<string, unknown> }
  'content.chartTemplates': { id: string }
  'content.charts': { id: string; query?: Record<string, unknown> }
}

export interface OpResultMap {
  'projects.list': ProjectMeta[]
  'projects.create': ProjectMeta
  'projects.get': Project
  'projects.rename': CommitResult
  'projects.delete': null
  'projects.restore': null
  'settings.update': CommitResult
  'commit.create': CommitResult
  'history.list': CommitListItem[]
  'history.get': CommitRecord
  'branches.list': HistoryBranch[]
  'branches.create': HistoryBranch
  'branches.update': HistoryBranch
  'branches.delete': null
  'branches.switch': CommitResult
  'searchCache.read': SearchCacheRecord | null
  'searchCache.write': null
  'backups.list': BackupListResult
  'backups.create': BackupManifestInfo
  'backups.delete': null
  'backups.restore': { restored: string; preRestore: string }
  'snapshots.list': SnapshotMeta[]
  'snapshots.create': SnapshotMeta
  'snapshots.get': Project
  'snapshots.restore': CommitResult
  'assets.upload': AssetMeta
  'assets.download': StreamMeta
  'assets.delete': null
  'export.download': StreamMeta
  'import.upload': ProjectMeta
  'maintenance.report': MaintenanceReportResult
  'maintenance.repair': MaintenanceRepairResult
  'admin.status': Record<string, unknown>
  'admin.users.list': { users: Array<Record<string, unknown>> }
  'admin.users.create': Record<string, unknown>
  'admin.users.update': Record<string, unknown>
  'admin.users.delete': null
  'admin.users.setPassword': null
  'admin.roles.list': { roles: Array<Record<string, unknown>> }
  'admin.roles.create': Record<string, unknown>
  'admin.roles.update': Record<string, unknown>
  'admin.roles.delete': null
  'admin.permissions.list': { catalog: Array<Record<string, unknown>> }
  'admin.permissions.create': Record<string, unknown>
  'admin.permissions.update': Record<string, unknown>
  'admin.permissions.delete': null
  'admin.sessions.list': { sessions: Array<Record<string, unknown>> }
  'admin.sessions.revoke': null
  'admin.devices.list': { devices: Array<Record<string, unknown>> }
  'admin.devices.revoke': null
  'admin.invites.list': { invites: Array<Record<string, unknown>> }
  'admin.invites.create': { invite: Record<string, unknown>; token: string }
  'admin.invites.revoke': null
  'projects.members.list': { members: Array<Record<string, unknown>> }
  'projects.members.set': { members: Array<Record<string, unknown>> }
  'projects.members.remove': { members: Array<Record<string, unknown>> }
  'projects.members.candidates': { users: Array<Record<string, unknown>> }
  'admin.audit.list': { logs: Array<Record<string, unknown>>; hasMore: boolean }
  'projects.audit.list': { logs: Array<Record<string, unknown>>; hasMore: boolean }
  'content.shell': Record<string, unknown>
  'content.list': Record<string, unknown>
  'content.get': Record<string, unknown>
  'content.commit': Record<string, unknown>
  'content.search': Record<string, unknown>
  'content.locate': Record<string, unknown> | null
  'content.backlinks': Array<Record<string, unknown>>
  'content.chartTemplates': Array<Record<string, unknown>>
  'content.charts': Array<Record<string, unknown>>
}

export type RequestOpName = Exclude<OpName, BinaryOpName | UploadOpName>
export type OpPayload<K extends OpName> = OpPayloadMap[K]
export type OpResult<K extends OpName> = OpResultMap[K]

export interface ChunkHeader {
  id: string
  seq: number
}

/** 二进制帧：[1B type][4B BE headerLen][JSON header][payload]。 */
export function encodeChunkFrame(header: ChunkHeader, payload: Uint8Array): Uint8Array {
  const headerBytes = new TextEncoder().encode(JSON.stringify(header))
  const frame = new Uint8Array(1 + 4 + headerBytes.byteLength + payload.byteLength)
  frame[0] = CHUNK_FRAME_TYPE
  new DataView(frame.buffer, frame.byteOffset, frame.byteLength).setUint32(1, headerBytes.byteLength)
  frame.set(headerBytes, 5)
  frame.set(payload, 5 + headerBytes.byteLength)
  return frame
}

export function decodeChunkFrame(
  data: Uint8Array
): { header: ChunkHeader; payload: Uint8Array } | null {
  if (data.byteLength < 5) return null
  if (data[0] !== CHUNK_FRAME_TYPE) return null
  const headerLength = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(1)
  if (headerLength === 0 || headerLength > CHUNK_HEADER_MAX) return null
  const headerEnd = 5 + headerLength
  if (headerEnd > data.byteLength) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder().decode(data.subarray(5, headerEnd)))
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') return null
  const candidate = parsed as { id?: unknown; seq?: unknown }
  if (typeof candidate.id !== 'string' || candidate.id.length === 0) return null
  if (typeof candidate.seq !== 'number' || !Number.isInteger(candidate.seq) || candidate.seq < 0) {
    return null
  }
  return {
    header: { id: candidate.id, seq: candidate.seq },
    payload: data.subarray(headerEnd)
  }
}
