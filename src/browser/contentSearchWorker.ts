import type { EntityKind } from '../schema'
import type { SearchDoc, SearchHit } from '../services/search'
import {
  SEARCH_SHARD_COUNT,
  createSearchShard,
  mergeSearchShardResults,
  mergeSearchShards,
  searchShardDocs,
  shardOf
} from '../services/search'

export {
  SEARCH_SHARD_COUNT,
  createSearchShard,
  mergeSearchShardResults,
  mergeSearchShards,
  searchShardDocs,
  shardOf
}

/** 把搜索文档按 shardOf 分到固定数量分片，便于 IndexedDB 局部重建。 */
export function groupDocsToShards(docs: SearchDoc[], count: number = SEARCH_SHARD_COUNT): SearchDoc[][] {
  const buckets: SearchDoc[][] = Array.from({ length: count }, () => [])
  for (const doc of docs) {
    const shard = shardOf(doc.id, count)
    buckets[shard]!.push(doc)
  }
  return buckets
}

/** 后台 Worker/测试共用的分片查询入口。 */
export function queryShards(
  payloads: string[],
  query: string,
  options: { kinds?: EntityKind[]; limit?: number } = {}
): SearchHit[] {
  return mergeSearchShards(payloads, query, options)
}

/** 纯函数式按子串匹配文档，保证中文与多语言检索一致（与远程 LIKE/FTS 回退一致）。 */
export interface ScoredDoc {
  doc: SearchDoc
  score: number
}

export function searchDocsBySubstring(docs: SearchDoc[], query: string): ScoredDoc[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return []
  const hits: ScoredDoc[] = []
  for (const doc of docs) {
    const title = doc.title.toLowerCase()
    const subtitle = doc.subtitle.toLowerCase()
    const tags = doc.tags.toLowerCase()
    const text = doc.text.toLowerCase()
    if (![title, subtitle, tags, text].some((piece) => piece.includes(needle))) continue
    let score = 0
    if (title.includes(needle)) score += 5
    if (subtitle.includes(needle)) score += 2
    if (tags.includes(needle)) score += 1
    if (text.includes(needle)) score += 1
    hits.push({ doc, score })
  }
  return hits.sort((a, b) => b.score - a.score || a.doc.id.localeCompare(b.doc.id))
}
