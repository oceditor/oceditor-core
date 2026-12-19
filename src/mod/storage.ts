import type { InstalledModRecord } from './install'

/** 已安装模组的持久化契约：浏览器用 IndexedDB，测试与桌面宿主可换成内存实现。 */
export interface ModStorage {
  list(): Promise<InstalledModRecord[]>
  get(id: string): Promise<InstalledModRecord | null>
  put(record: InstalledModRecord): Promise<void>
  remove(id: string): Promise<void>
  /** 原始 .ocmod 字节，供宿主重新实例化 WASM。 */
  readBytes(id: string): Promise<Uint8Array | null>
  writeBytes(id: string, bytes: Uint8Array): Promise<void>
  close(): Promise<void>
}

export class MemoryModStorage implements ModStorage {
  private records = new Map<string, InstalledModRecord>()
  private blobs = new Map<string, Uint8Array>()

  async list(): Promise<InstalledModRecord[]> {
    return [...this.records.values()].map((record) => structuredClone(record))
  }

  async get(id: string): Promise<InstalledModRecord | null> {
    const record = this.records.get(id)
    return record ? structuredClone(record) : null
  }

  async put(record: InstalledModRecord): Promise<void> {
    this.records.set(record.id, structuredClone(record))
  }

  async remove(id: string): Promise<void> {
    this.records.delete(id)
    this.blobs.delete(id)
  }

  async readBytes(id: string): Promise<Uint8Array | null> {
    const bytes = this.blobs.get(id)
    return bytes ? bytes.slice() : null
  }

  async writeBytes(id: string, bytes: Uint8Array): Promise<void> {
    this.blobs.set(id, bytes.slice())
  }

  async close(): Promise<void> {
    this.records.clear()
    this.blobs.clear()
  }
}
