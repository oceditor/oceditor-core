import type { InstalledModRecord } from '../mod/install'
import type { ModStorage } from '../mod/storage'

const MOD_DB_NAME = 'oceditor-mods'
const MOD_DB_VERSION = 1
const MODS_STORE = 'mods'
const BLOBS_STORE = 'blobs'

interface ModBlobRow {
  id: string
  bytes: Uint8Array
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('IndexedDB 操作失败'))
  })
}

/**
 * 已安装模组的 IndexedDB 存储：记录与原始 .ocmod 字节分开存。
 * 独立于工程数据库，避免与 schema v3 的 upgrade 版本互相牵制。
 */
export class BrowserModStorage implements ModStorage {
  private db: Promise<IDBDatabase> | null = null

  private open(): Promise<IDBDatabase> {
    if (this.db) return this.db
    this.db = new Promise<IDBDatabase>((resolve, reject) => {
      if (!globalThis.indexedDB) {
        reject(new Error('当前环境不支持 IndexedDB'))
        return
      }
      const req = globalThis.indexedDB.open(MOD_DB_NAME, MOD_DB_VERSION)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(MODS_STORE)) {
          db.createObjectStore(MODS_STORE, { keyPath: 'id' })
        }
        if (!db.objectStoreNames.contains(BLOBS_STORE)) {
          db.createObjectStore(BLOBS_STORE, { keyPath: 'id' })
        }
      }
      req.onsuccess = () => {
        const db = req.result
        db.onversionchange = () => {
          db.close()
          this.db = null
        }
        resolve(db)
      }
      req.onerror = () => {
        this.db = null
        reject(req.error ?? new Error('无法打开模组数据库'))
      }
    })
    return this.db
  }

  async list(): Promise<InstalledModRecord[]> {
    const db = await this.open()
    const rows = await request(
      db.transaction(MODS_STORE, 'readonly').objectStore(MODS_STORE).getAll() as IDBRequest<
        InstalledModRecord[]
      >
    )
    return rows.sort((a, b) => a.id.localeCompare(b.id))
  }

  async get(id: string): Promise<InstalledModRecord | null> {
    const db = await this.open()
    const row = await request(
      db.transaction(MODS_STORE, 'readonly').objectStore(MODS_STORE).get(id) as IDBRequest<
        InstalledModRecord | undefined
      >
    )
    return row ?? null
  }

  async put(record: InstalledModRecord): Promise<void> {
    const db = await this.open()
    await request(db.transaction(MODS_STORE, 'readwrite').objectStore(MODS_STORE).put(record))
  }

  async remove(id: string): Promise<void> {
    const db = await this.open()
    const tx = db.transaction([MODS_STORE, BLOBS_STORE], 'readwrite')
    tx.objectStore(MODS_STORE).delete(id)
    tx.objectStore(BLOBS_STORE).delete(id)
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error ?? new Error('删除模组失败'))
    })
  }

  async readBytes(id: string): Promise<Uint8Array | null> {
    const db = await this.open()
    const row = await request(
      db.transaction(BLOBS_STORE, 'readonly').objectStore(BLOBS_STORE).get(id) as IDBRequest<
        ModBlobRow | undefined
      >
    )
    if (!row) return null
    return row.bytes instanceof Uint8Array ? row.bytes.slice() : new Uint8Array(row.bytes)
  }

  async writeBytes(id: string, bytes: Uint8Array): Promise<void> {
    const db = await this.open()
    await request(
      db.transaction(BLOBS_STORE, 'readwrite').objectStore(BLOBS_STORE).put({ id, bytes } satisfies ModBlobRow)
    )
  }

  async close(): Promise<void> {
    if (!this.db) return
    const db = await this.db.catch(() => null)
    db?.close()
    this.db = null
  }
}
