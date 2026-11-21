import type { DraftRecord } from '../store/draft'
import { openWorkspaceDatabase, WORKSPACE_STORES } from './database'

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('IndexedDB 请求失败'))
  })
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB 事务失败'))
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB 事务被中止'))
  })
}

/** 本机草稿的 IndexedDB 存储，与工程库共用同一个数据库。 */
export class DraftStore {
  async get(key: string): Promise<DraftRecord | undefined> {
    const db = await openWorkspaceDatabase()
    return requestToPromise(
      db
        .transaction(WORKSPACE_STORES.drafts, 'readonly')
        .objectStore(WORKSPACE_STORES.drafts)
        .get(key) as IDBRequest<DraftRecord | undefined>
    )
  }

  async list(): Promise<DraftRecord[]> {
    const db = await openWorkspaceDatabase()
    return requestToPromise(
      db
        .transaction(WORKSPACE_STORES.drafts, 'readonly')
        .objectStore(WORKSPACE_STORES.drafts)
        .getAll() as IDBRequest<DraftRecord[]>
    )
  }

  async put(record: DraftRecord): Promise<void> {
    const db = await openWorkspaceDatabase()
    const tx = db.transaction(WORKSPACE_STORES.drafts, 'readwrite')
    tx.objectStore(WORKSPACE_STORES.drafts).put(record)
    await transactionDone(tx)
  }

  async delete(key: string): Promise<void> {
    const db = await openWorkspaceDatabase()
    const tx = db.transaction(WORKSPACE_STORES.drafts, 'readwrite')
    tx.objectStore(WORKSPACE_STORES.drafts).delete(key)
    await transactionDone(tx)
  }

  /** 删除某个工程的全部草稿（工程被删除时调用）。 */
  async deleteProject(projectId: string): Promise<void> {
    const drafts = await this.list()
    for (const draft of drafts) {
      if (draft.projectId === projectId) await this.delete(draft.key)
    }
  }

  /** 兼容连接生命周期，共享数据库不会被关闭。 */
  async close(): Promise<void> {
    return
  }
}
