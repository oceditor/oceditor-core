import type { ProjectStore } from '../src/store/types'
import { RevisionConflictError, StoreNotFoundError } from '../src/store/errors'
import { createCharacter } from '../src/model/factories'
import { HISTORY_LIMIT } from '../src/services/history'

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

export async function runStoreContract(makeStore: () => ProjectStore | Promise<ProjectStore>) {
  const store = await makeStore()
  const meta = await store.createProject({ name: '契约测试工程', description: '描述' })

  const list = await store.listProjects()
  assert(list.some((p) => p.id === meta.id), '新建工程应出现在列表')

  let project = await store.loadProject(meta.id)
  assert(project.revision === 1, '初始 revision 应为 1')
  assert(project.settings.fieldDefs.length > 0, '应带默认字段定义')

  const character = createCharacter({ name: '林间' })
  const commit1 = await store.commit(meta.id, {
    baseRevision: project.revision,
    puts: [{ kind: 'character', entity: character }],
    deletes: [],
    commit: {
      source: 'manual-push',
      label: '新增角色',
      changes: [{ kind: 'character', id: character.id, label: '林间', action: 'added' }]
    }
  })
  assert(commit1.revision === 2, '提交后 revision 应 +1')

  const history = await store.listCommits(meta.id, { limit: 10 })
  assert(history.length === 1, '提交后应产生一条推送记录')
  assert(history[0]?.revision === 2, '推送记录应记录提交后的 revision')
  assert(history[0]?.source === 'manual-push', '推送记录应保留来源')
  assert(history[0]?.summary.added === 1, '推送记录应统计新增数量')
  const historyDetail = await store.readCommit(meta.id, history[0]!.id)
  assert(historyDetail.changes[0]?.label === '林间', '推送记录应保留变化明细')

  project = await store.loadProject(meta.id)
  const stored = project.entities.characters.find((c) => c.id === character.id)
  assert(stored?.name === '林间', '角色应被持久化')
  assert(stored.revision === 2, '实体的 revision 应同步')

  let conflict = false
  try {
    await store.commit(meta.id, {
      baseRevision: 1,
      puts: [{ kind: 'character', entity: { ...character, name: '过期写入' } }],
      deletes: []
    })
  } catch (error) {
    conflict = error instanceof RevisionConflictError
  }
  assert(conflict, '过期 baseRevision 应抛出 RevisionConflictError')

  const snapshot = await store.createSnapshot(meta.id, '手动快照')
  await store.commit(meta.id, {
    baseRevision: project.revision,
    puts: [{ kind: 'character', entity: { ...character, name: '改名后' } }],
    deletes: []
  })
  const beforeRestore = await store.loadProject(meta.id)
  assert(beforeRestore.entities.characters[0]?.name === '改名后', '改名应生效')

  await store.restoreSnapshot(meta.id, snapshot.id)
  const afterRestore = await store.loadProject(meta.id)
  assert(afterRestore.entities.characters[0]?.name === '林间', '回滚应恢复快照内容')
  const snapshots = await store.listSnapshots(meta.id)
  assert(snapshots.some((s) => s.kind === 'pre-restore'), '回滚前应自动生成 pre-restore 快照')

  const asset = await store.putAsset(meta.id, {
    name: 'avatar.png',
    mime: 'image/png',
    bytes: new Uint8Array([1, 2, 3, 4])
  })
  const deduped = await store.putAsset(meta.id, {
    name: 'avatar-copy.png',
    mime: 'image/png',
    bytes: new Uint8Array([1, 2, 3, 4])
  })
  assert(asset.id === deduped.id, '相同内容资产应去重')

  const usage = await store.getUsage()
  assert(usage.bytes >= 4, '占用空间应统计资产大小')

  await store.deleteAsset(meta.id, asset.id)
  await store.renameProject(meta.id, '重命名工程')
  const renamed = (await store.listProjects()).find((p) => p.id === meta.id)
  assert(renamed?.name === '重命名工程', '重命名应生效')

  // 设置变更走同一条提交管线，并单独记录一条 source=settings 的历史。
  const settingsCommit = await store.updateSettings(meta.id, { theme: 'dark' })
  const settingsHistory = (await store.listCommits(meta.id, { limit: 20 })).find(
    (item) => item.revision === settingsCommit.revision
  )
  assert(settingsHistory !== undefined, '设置提交应产生推送记录')
  assert(settingsHistory.source === 'settings', '设置提交应记录来源')

  // 历史裁剪：只保留最近 HISTORY_LIMIT 条。
  const retentionMeta = await store.createProject({ name: '历史裁剪工程' })
  let retention = await store.loadProject(retentionMeta.id)
  for (let i = 0; i < HISTORY_LIMIT + 5; i += 1) {
    const result = await store.commit(retentionMeta.id, {
      baseRevision: retention.revision,
      puts: [],
      deletes: [],
      commit: { source: 'auto-push' }
    })
    retention = { ...retention, revision: result.revision }
  }
  const retained = await store.listCommits(retentionMeta.id, { limit: 1000 })
  assert(retained.length === HISTORY_LIMIT, '历史应裁剪到上限条数')
  await store.deleteProject(retentionMeta.id)
  await store.purgeProject(retentionMeta.id)

  await store.deleteProject(meta.id)
  const afterDelete = await store.listProjects()
  assert(!afterDelete.some((p) => p.id === meta.id), '删除工程应生效')
  const trashed = await store.listTrashedProjects()
  assert(trashed.some((p) => p.id === meta.id), '删除工程应进入回收站')

  await store.restoreProject(meta.id)
  assert(
    !(await store.listTrashedProjects()).some((p) => p.id === meta.id),
    '恢复工程后应离开回收站'
  )

  await store.purgeProject(meta.id)
  let historyGone = false
  try {
    await store.readCommit(meta.id, history[0]!.id)
  } catch (error) {
    historyGone = error instanceof StoreNotFoundError
  }
  assert(historyGone, '彻底删除工程后历史记录应一并删除')
  await store.close?.()
}
