import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import type { Project } from '../schema'
import { validateProject } from '../services/validation'
import { withoutTrashed } from '../services/trash'
import { migrateProjectContent } from '../services/contentMigration'
import { safeFileName } from './toMarkdown'

export const OCE_PACKAGE_VERSION = 1

export interface OceAssetFile {
  path: string
  bytes: Uint8Array
}

export interface OceManifest {
  app: 'oceditor'
  packageVersion: number
  formatVersion: number
  exportedAt: string
  assetCount: number
}

export function toOce(projectInput: Project, assets: OceAssetFile[] = []): Uint8Array {
  const project = migrateProjectContent(projectInput)
  const manifest: OceManifest = {
    app: 'oceditor',
    packageVersion: OCE_PACKAGE_VERSION,
    formatVersion: project.formatVersion,
    exportedAt: new Date().toISOString(),
    assetCount: assets.length
  }
  const files: Record<string, Uint8Array> = {
    'manifest.json': strToU8(JSON.stringify(manifest, null, 2)),
    'project.json': strToU8(JSON.stringify(withoutTrashed(project), null, 2))
  }
  const used = new Set<string>()
  for (const asset of assets) {
    const base = safeFileName(asset.path.replace(/^assets\//, ''), 'asset')
    let path = `assets/${base}`
    let counter = 1
    while (used.has(path)) {
      const dot = base.lastIndexOf('.')
      const stem = dot > 0 ? base.slice(0, dot) : base
      const ext = dot > 0 ? base.slice(dot) : ''
      path = `assets/${stem}-${counter}${ext}`
      counter += 1
    }
    used.add(path)
    files[path] = asset.bytes
  }
  return zipSync(files, { level: 6 })
}

export function fromOce(bytes: Uint8Array): {
  project: Project
  manifest: OceManifest
  assets: OceAssetFile[]
} {
  const entries = unzipSync(bytes)
  const manifestBytes = entries['manifest.json']
  const projectBytes = entries['project.json']
  if (!manifestBytes || !projectBytes) {
    throw new Error('不是有效的 .oce 工程包：缺少 manifest.json 或 project.json')
  }
  const manifest = JSON.parse(strFromU8(manifestBytes)) as OceManifest
  if (manifest.app !== 'oceditor') {
    throw new Error('不是有效的 .oce 工程包')
  }
  if (manifest.packageVersion > OCE_PACKAGE_VERSION) {
    throw new Error(`工程包版本 ${manifest.packageVersion} 高于当前支持版本 ${OCE_PACKAGE_VERSION}`)
  }
  const raw = JSON.parse(strFromU8(projectBytes))
  const result = validateProject(raw && typeof raw === 'object' ? migrateProjectContent(raw as Project) : raw)
  if (!result.ok || !result.project) {
    const first = result.issues[0]
    throw new Error(`工程数据校验失败${first ? `：${first.path} ${first.message}` : ''}`)
  }
  const assets: OceAssetFile[] = []
  for (const [path, data] of Object.entries(entries)) {
    if (path.startsWith('assets/') && data.byteLength > 0) {
      assets.push({ path, bytes: data })
    }
  }
  return { project: result.project, manifest, assets }
}
