import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { runStoreContract } from './contract'
import { IndexedDbStore } from '../src/browser/IndexedDbStore'

describe('IndexedDbStore 契约', () => {
  it('满足 ProjectStore 契约', async () => {
    await expect(
      runStoreContract(() => new IndexedDbStore())
    ).resolves.toBeUndefined()
  }, 20000)
})
