import type { EntityChangeRecord, Project, Settings } from '../schema'
import type { EntityDelete, EntityPut, ProjectMetaPatch } from './types'

export type DraftScope = 'local' | 'remote'

/** 尚未推送的增量：实体、工程设置与工程元信息。 */
export interface DraftPending {
  puts: EntityPut[]
  deletes: EntityDelete[]
  settings?: Partial<Settings>
  project?: ProjectMetaPatch
}

/**
 * 本机草稿：附着于某个数据源与某个 revision。
 * 远程数据源编辑时先写这里，推送成功后再删除。
 */
export interface DraftRecord {
  key: string
  projectId: string
  scope: DraftScope
  sourceUrl?: string
  /** 草稿所基于的数据源 revision。 */
  baseRevision: number
  updatedAt: string
  pending: DraftPending
  /** 已累计的变化摘要，用于推送时生成历史记录。 */
  changes: EntityChangeRecord[]
  /** 服务器不可达时的兜底快照（含未推送修改）。 */
  baseSnapshot?: {
    project: Project
    savedAt: string
  }
}

/** 去掉尾部斜杠，避免同一服务器因写法不同产生两份草稿。 */
export function normalizeSourceUrl(url: string): string {
  return url.trim().replace(/\/+$/, '')
}

export function draftKey(scope: DraftScope, sourceUrl: string | undefined, projectId: string): string {
  return `${scope}:${scope === 'remote' ? normalizeSourceUrl(sourceUrl ?? '') : ''}:${projectId}`
}

export function hasDraftPending(draft: DraftRecord): boolean {
  const { puts, deletes, settings, project } = draft.pending
  return puts.length > 0 || deletes.length > 0 || settings !== undefined || project !== undefined
}
