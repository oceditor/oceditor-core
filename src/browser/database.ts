/** 工作区数据库的统一打开入口：工程、推送历史、按需内容索引与本地草稿共用同一个 IndexedDB。 */
export const WORKSPACE_DB_NAME = 'oceditor'
export const WORKSPACE_DB_VERSION = 4

export const WORKSPACE_STORES = {
  projects: 'projects',
  entities: 'entities',
  assets: 'assets',
  snapshots: 'snapshots',
  commits: 'commits',
  drafts: 'drafts',
  branches: 'branches',
  searchCache: 'searchCache',
  contentIndex: 'contentIndex',
  contentDrafts: 'contentDrafts',
  searchShards: 'searchShards',
  linkIndex: 'linkIndex'
} as const

let cached: Promise<IDBDatabase> | null = null

function upgrade(db: IDBDatabase): void {
  const {
    projects,
    entities,
    assets,
    snapshots,
    commits,
    drafts,
    branches,
    searchCache,
    contentIndex,
    contentDrafts,
    searchShards,
    linkIndex
  } = WORKSPACE_STORES
  if (!db.objectStoreNames.contains(projects)) {
    db.createObjectStore(projects, { keyPath: 'id' })
  }
  if (!db.objectStoreNames.contains(entities)) {
    const store = db.createObjectStore(entities, { keyPath: ['projectId', 'kind', 'id'] })
    store.createIndex('byProject', 'projectId')
  }
  if (!db.objectStoreNames.contains(assets)) {
    const store = db.createObjectStore(assets, { keyPath: 'id' })
    store.createIndex('byProject', 'projectId')
  }
  if (!db.objectStoreNames.contains(snapshots)) {
    const store = db.createObjectStore(snapshots, { keyPath: 'meta.id' })
    store.createIndex('byProject', 'meta.projectId')
  }
  if (!db.objectStoreNames.contains(commits)) {
    const store = db.createObjectStore(commits, { keyPath: 'id' })
    store.createIndex('byProject', 'projectId')
    store.createIndex('byProjectCreated', ['projectId', 'createdAt'])
  }
  if (!db.objectStoreNames.contains(drafts)) {
    db.createObjectStore(drafts, { keyPath: 'key' })
  }
  if (!db.objectStoreNames.contains(branches)) {
    const store = db.createObjectStore(branches, { keyPath: 'id' })
    store.createIndex('byProject', 'projectId')
  }
  if (!db.objectStoreNames.contains(searchCache)) {
    db.createObjectStore(searchCache, { keyPath: 'projectId' })
  }
  if (!db.objectStoreNames.contains(contentIndex)) {
    const store = db.createObjectStore(contentIndex, { keyPath: ['projectId', 'kind', 'id'] })
    store.createIndex('byProject', 'projectId')
    store.createIndex('byProjectKind', ['projectId', 'kind'])
    store.createIndex('byWorkParentOrder', ['projectId', 'workId', 'parentKey', 'order', 'id'])
    store.createIndex('byWorkUpdated', ['projectId', 'workId', 'targetUpdatedAt'])
    store.createIndex('byWorkTitle', ['projectId', 'workId', 'targetTitle'])
    store.createIndex('byWorkWordCount', ['projectId', 'workId', 'targetWordCount'])
    store.createIndex('byTarget', ['projectId', 'targetKind', 'targetId'])
    store.createIndex('byTemplate', ['projectId', 'templateId'])
    store.createIndex('byChartTarget', ['projectId', 'chartTargetKey', 'templateId'])
    store.createIndex('byKindUpdated', ['projectId', 'kind', 'updatedAt'])
  }
  if (!db.objectStoreNames.contains(contentDrafts)) {
    const store = db.createObjectStore(contentDrafts, { keyPath: ['projectId', 'kind', 'id'] })
    store.createIndex('byProject', 'projectId')
  }
  if (!db.objectStoreNames.contains(searchShards)) {
    const store = db.createObjectStore(searchShards, { keyPath: ['projectId', 'shard'] })
    store.createIndex('byProject', 'projectId')
  }
  if (!db.objectStoreNames.contains(linkIndex)) {
    const store = db.createObjectStore(linkIndex, {
      keyPath: ['projectId', 'targetKey', 'sourceKind', 'sourceId']
    })
    store.createIndex('bySource', ['projectId', 'sourceKind', 'sourceId'])
    store.createIndex('byProjectTarget', ['projectId', 'targetKey'])
  }
}

/**
 * 打开（必要时创建）工作区数据库。
 * 所有仓库共用同一个连接，避免不同模块用相同版本号打开导致 upgrade 不再触发。
 */
export function openWorkspaceDatabase(): Promise<IDBDatabase> {
  if (cached) return cached
  cached = new Promise<IDBDatabase>((resolve, reject) => {
    if (!globalThis.indexedDB) {
      reject(new Error('当前环境不支持 IndexedDB'))
      return
    }
    const request = globalThis.indexedDB.open(WORKSPACE_DB_NAME, WORKSPACE_DB_VERSION)
    request.onupgradeneeded = () => upgrade(request.result)
    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = () => {
        db.close()
        cached = null
      }
      resolve(db)
    }
    request.onerror = () => {
      cached = null
      reject(request.error ?? new Error('无法打开 IndexedDB'))
    }
  })
  return cached
}

/** 仅供测试使用：重置缓存的连接。 */
export function resetWorkspaceDatabaseCache(): void {
  cached = null
}
