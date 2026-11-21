export const AUTO_SNAPSHOT_COMMIT_THRESHOLD = 20
export const AUTO_SNAPSHOT_INTERVAL_MS = 10 * 60 * 1000
export const AUTO_SNAPSHOT_RETENTION = 50

export interface AutoSnapshotState {
  lastSnapshotAt: string | null
  commitsSinceSnapshot: number
  now?: number
}

export function shouldAutoSnapshot(state: AutoSnapshotState): boolean {
  if (!state.lastSnapshotAt) return true
  if (state.commitsSinceSnapshot >= AUTO_SNAPSHOT_COMMIT_THRESHOLD) return true
  const now = state.now ?? Date.now()
  const last = new Date(state.lastSnapshotAt).getTime()
  if (!Number.isFinite(last)) return true
  return now - last >= AUTO_SNAPSHOT_INTERVAL_MS
}
