import type { ContentDraft } from '../store/contentTypes'
import { openWorkspaceDatabase, WORKSPACE_STORES } from './database'

const STORE = WORKSPACE_STORES.contentDrafts

function reqToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('IndexedDB 请求失败'))
  })
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB 事务失败'))
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB 事务被中止'))
  })
}

/** 逐篇文章草稿日志存储（与旧 DraftStore 并存互不影响）。 */
export class ContentDraftStore {
  private async db(): Promise<IDBDatabase> {
    return openWorkspaceDatabase()
  }

  async put(draft: ContentDraft): Promise<void> {
    const db = await this.db()
    const tx = db.transaction(STORE, 'readwrite')
    tx.objectStore(STORE).put(draft)
    await txDone(tx)
  }

  async get(projectId: string, kind: string, id: string): Promise<ContentDraft | undefined> {
    const db = await this.db()
    const tx = db.transaction(STORE, 'readonly')
    const row = await reqToPromise(
      tx.objectStore(STORE).get([projectId, kind, id]) as IDBRequest<ContentDraft | undefined>
    )
    return row
  }

  async delete(projectId: string, kind: string, id: string): Promise<void> {
    const db = await this.db()
    const tx = db.transaction(STORE, 'readwrite')
    tx.objectStore(STORE).delete([projectId, kind, id])
    await txDone(tx)
  }

  async listByProject(projectId: string): Promise<ContentDraft[]> {
    const db = await this.db()
    const tx = db.transaction(STORE, 'readonly')
    const rows = await reqToPromise(
      tx.objectStore(STORE).index('byProject').getAll(IDBKeyRange.only(projectId)) as IDBRequest<
        ContentDraft[]
      >
    )
    return rows
  }

  async deleteProject(projectId: string): Promise<void> {
    const db = await this.db()
    const tx = db.transaction(STORE, 'readwrite')
    const store = tx.objectStore(STORE)
    const keys = await reqToPromise(
      store.index('byProject').getAllKeys(IDBKeyRange.only(projectId)) as IDBRequest<IDBValidKey[]>
    )
    for (const key of keys) store.delete(key)
    await txDone(tx)
  }
}
