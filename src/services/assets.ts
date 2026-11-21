import type { AssetMeta, Project, RichDoc } from '../schema'
import type { AssetReference } from '../store/types'

function walkDocForAssetIds(doc: unknown, out: Set<string>): void {
  if (!doc || typeof doc !== 'object') return
  const node = doc as Record<string, unknown>
  const attrs = node.attrs
  if (attrs && typeof attrs === 'object') {
    const assetId = (attrs as Record<string, unknown>).assetId
    if (typeof assetId === 'string') out.add(assetId)
  }
  const content = node.content
  if (Array.isArray(content)) {
    for (const child of content) walkDocForAssetIds(child, out)
  }
}

export function docAssetIds(doc: RichDoc): string[] {
  const set = new Set<string>()
  walkDocForAssetIds(doc, set)
  return Array.from(set)
}

/** 找出工程中被引用的资产位置，用于删除保护。 */
export function collectAssetReferences(project: Project, assetId: string): AssetReference[] {
  const refs: AssetReference[] = []
  if (project.coverAssetId === assetId) {
    refs.push({ kind: 'project', id: project.id, label: '工程封面' })
  }
  for (const character of project.entities.characters) {
    if (character.avatarAssetId === assetId) {
      refs.push({ kind: 'character', id: character.id, label: `${character.name} 的头像` })
    }
    if (character.gallery.includes(assetId)) {
      refs.push({ kind: 'character', id: character.id, label: `${character.name} 的图集` })
    }
    if (docAssetIds(character.bio).includes(assetId)) {
      refs.push({ kind: 'character', id: character.id, label: `${character.name} 的简介配图` })
    }
  }
  for (const entry of project.entities.worldEntries) {
    if (docAssetIds(entry.body).includes(assetId)) {
      refs.push({ kind: 'worldEntry', id: entry.id, label: `${entry.title} 的正文配图` })
    }
  }
  for (const doc of project.entities.documents) {
    if (docAssetIds(doc.content).includes(assetId)) {
      refs.push({ kind: 'document', id: doc.id, label: `${doc.title} 的正文配图` })
    }
  }
  for (const map of project.entities.maps) {
    if (map.imageAssetId === assetId) {
      refs.push({ kind: 'map', id: map.id, label: `${map.name} 的底图` })
    }
  }
  return refs
}

export function assetUsageCount(project: Project): Map<string, number> {
  const usage = new Map<string, number>()
  for (const asset of project.assetIndex) {
    usage.set(asset.id, collectAssetReferences(project, asset.id).length)
  }
  return usage
}

export function findAssetById(project: Project, assetId: string): AssetMeta | undefined {
  return project.assetIndex.find((a) => a.id === assetId)
}
