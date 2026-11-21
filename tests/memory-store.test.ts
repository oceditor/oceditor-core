import { describe, expect, it } from 'vitest'
import { runStoreContract } from './contract'
import { MemoryStore } from '../src/store/MemoryStore'

describe('MemoryStore 契约', () => {
  it('满足 ProjectStore 契约', async () => {
    await expect(runStoreContract(() => new MemoryStore())).resolves.toBeUndefined()
  })

  it('提交是纯函数式的，不修改已加载快照', async () => {
    const store = new MemoryStore()
    const meta = await store.createProject({ name: '纯函数测试' })
    const loaded = await store.loadProject(meta.id)
    const next = await store.commit(meta.id, {
      baseRevision: loaded.revision,
      puts: [],
      deletes: []
    })
    expect(loaded.revision).toBe(1)
    expect(next.revision).toBe(2)
  })
})
