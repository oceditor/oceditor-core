import type { Work, WorkKind, WorkTargetKind, WorkView } from '../schema'
import { WORK_KIND_DEFS, defaultViewsForKind, builtinRecentView, builtinTreeView } from '../model/defaults'
import { newId, nowIso } from '../utils/id'

export { WORK_KIND_DEFS, WORK_KINDS, defaultViewsForKind, builtinTreeView, builtinRecentView } from '../model/defaults'

export function workKindLabel(kind: WorkKind): string {
  return WORK_KIND_DEFS[kind].label
}

/** 校验某个作品类型是否允许放入指定条目类型。 */
export function isTargetKindAllowed(workKind: WorkKind, targetKind: WorkTargetKind): boolean {
  return WORK_KIND_DEFS[workKind].allowedTargetKinds.includes(targetKind)
}

export function assertTargetKindAllowed(workKind: WorkKind, targetKind: WorkTargetKind): void {
  if (!isTargetKindAllowed(workKind, targetKind)) {
    throw new Error(`「${workKindLabel(workKind)}」不允许放置 ${targetKind} 类型条目`)
  }
}

export function createDefaultView(workKind: WorkKind, name: string, base?: Partial<WorkView>): WorkView {
  const fallback = defaultViewsForKind(workKind)[0] ?? builtinTreeView()
  return {
    id: newId('vw'),
    name: name.trim() || '新视图',
    mode: base?.mode ?? fallback.mode,
    groupBy: base?.groupBy ?? 'none',
    sort: base?.sort ?? fallback.sort,
    ...(base?.filter ? { filter: base.filter } : {})
  }
}

export function normalizeWorkOrder(works: Work[]): Work[] {
  return [...works]
    .sort((a, b) => a.order - b.order || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    .map((work, index) => ({ ...work, order: index }))
}

export function nextWorkOrder(works: Work[]): number {
  if (works.length === 0) return 0
  return Math.max(...works.map((work) => work.order)) + 1
}

export function sortWorks(works: Work[]): Work[] {
  return [...works]
    .filter((work) => !work.deletedAt)
    .sort((a, b) => {
      if (a.status !== b.status) return a.status === 'active' ? -1 : 1
      return a.order - b.order || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)
    })
}

/** 返回默认视图；defaultViewId 失效时回退首个视图。 */
export function resolveWorkView(work: Work, viewId?: string): WorkView | undefined {
  if (viewId) {
    const found = work.views.find((view) => view.id === viewId)
    if (found) return found
  }
  if (work.defaultViewId) {
    const fallback = work.views.find((view) => view.id === work.defaultViewId)
    if (fallback) return fallback
  }
  return work.views[0]
}

export function validateViewFilter(view: Pick<WorkView, 'name' | 'filter'>): string[] {
  const errors: string[] = []
  if (!view.name.trim()) errors.push('视图名称不能为空')
  const filter = view.filter
  if (filter?.nodeTypes?.some((item) => item !== 'article' && item !== 'folder')) {
    errors.push('视图节点类型筛选非法')
  }
  return errors
}

export function touchWork(work: Work, at: string = nowIso()): Work {
  return { ...work, updatedAt: at, revision: work.revision + 1 }
}
