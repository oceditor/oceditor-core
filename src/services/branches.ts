import type { CommitRecord, HistoryBranch } from '../schema'
import { newId, nowIso } from '../utils/id'

export const DEFAULT_BRANCH_NAME = 'main'

const BRANCH_COLORS = ['#6366f1', '#0ea5e9', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#14b8a6']

export function branchColor(seed: string): string {
  let hash = 0
  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash * 31 + seed.charCodeAt(index)) >>> 0
  }
  return BRANCH_COLORS[hash % BRANCH_COLORS.length] ?? BRANCH_COLORS[0]!
}

/** 为工程创建默认分支；已存在时返回现有默认分支。 */
export function ensureDefaultBranch(projectId: string, revision: number): HistoryBranch {
  const now = nowIso()
  return {
    id: newId('brc'),
    projectId,
    name: DEFAULT_BRANCH_NAME,
    color: BRANCH_COLORS[0]!,
    headRevision: revision,
    baseRevision: revision,
    createdAt: now,
    updatedAt: now
  }
}

export function defaultBranchOf(branches: HistoryBranch[], projectId: string, revision: number): HistoryBranch {
  return (
    branches.find((branch) => branch.name === DEFAULT_BRANCH_NAME && !branch.deletedAt) ??
    branches.filter((branch) => !branch.deletedAt)[0] ??
    ensureDefaultBranch(projectId, revision)
  )
}

export interface BranchLane {
  branch: HistoryBranch
  commits: CommitRecord[]
}

/** 按分支分组提交，并按时间倒序输出，供时间线泳道渲染。 */
export function buildBranchLanes(
  commits: CommitRecord[],
  branches: HistoryBranch[]
): BranchLane[] {
  const lanes = new Map<string, BranchLane>()
  for (const branch of branches) {
    if (branch.deletedAt) continue
    lanes.set(branch.id, { branch, commits: [] })
  }
  for (const commit of commits) {
    const key = commit.branchId ?? ''
    const lane = lanes.get(key)
    if (lane) lane.commits.push(commit)
    else {
      const fallback = lanes.values().next().value as BranchLane | undefined
      if (fallback) fallback.commits.push(commit)
    }
  }
  return Array.from(lanes.values()).sort((a, b) => {
    if (a.branch.name === DEFAULT_BRANCH_NAME) return -1
    if (b.branch.name === DEFAULT_BRANCH_NAME) return 1
    return a.branch.createdAt.localeCompare(b.branch.createdAt)
  })
}
