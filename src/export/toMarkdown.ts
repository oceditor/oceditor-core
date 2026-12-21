import type { AssetMeta, Character, DocumentDoc, Project, WorldEntry } from '../schema'
import { formatEventDate } from '../services/timeline'
import { withoutTrashed } from '../services/trash'
import { blocksToMarkdown } from './renderBlocks'

const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i

export function safeFileName(input: string, fallback = '未命名'): string {
  let name = input
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '')
  if (!name || name === '.' || name === '..' || /^\.+$/.test(name)) return fallback
  if (WINDOWS_RESERVED_NAME.test(name)) name = `_${name}`
  return name || fallback
}

function frontmatter(pairs: Array<[string, string | number | string[] | undefined]>): string {
  const lines: string[] = ['---']
  for (const [key, value] of pairs) {
    if (value === undefined || value === '') continue
    if (Array.isArray(value)) {
      lines.push(`${key}:`)
      for (const item of value) lines.push(`  - ${item}`)
    } else {
      lines.push(`${key}: ${value}`)
    }
  }
  lines.push('---', '')
  return lines.join('\n')
}

function fieldsTable(project: Project, scope: 'character' | 'worldEntry', fields: Record<string, { value: unknown }>): string {
  const defs = project.settings.fieldDefs
    .filter((def) => def.scope === scope)
    .sort((a, b) => a.order - b.order)
  const rows: string[] = []
  for (const def of defs) {
    const entry = fields[def.id]
    if (!entry || entry.value === null || entry.value === '') continue
    const value = Array.isArray(entry.value) ? entry.value.join('、') : String(entry.value)
    rows.push(`| ${def.label} | ${value.replace(/\|/g, '\\|')} |`)
  }
  if (rows.length === 0) return ''
  return ['| 字段 | 内容 |', '| --- | --- |', ...rows, ''].join('\n')
}

function assetPathMap(project: Project): Map<string, string> {
  const map = new Map<string, string>()
  for (const asset of project.assetIndex) {
    map.set(asset.id, `assets/${safeFileName(asset.name)}`)
  }
  return map
}

function characterMarkdown(project: Project, character: Character, assetPath: (id: string) => string | undefined): string {
  const head = frontmatter([
    ['id', character.id],
    ['type', 'character'],
    ['status', character.status],
    ['aliases', character.aliases],
    ['tags', character.tags]
  ])
  const parts = [head, `# ${character.name}`, '']
  if (character.tagline) parts.push(`> ${character.tagline}`, '')
  if (character.summary) parts.push(character.summary, '')
  const table = fieldsTable(project, 'character', character.fields)
  if (table) parts.push(table)
  if (character.bioText || character.bio) {
    parts.push('## 档案', '', blocksToMarkdown(character.bio, { assetPath }), '')
  }
  if (character.gallery.length > 0) {
    parts.push('## 图集', '')
    for (const assetId of character.gallery) {
      const path = assetPath(assetId)
      if (path) parts.push(`![${character.name}](${path})`, '')
    }
  }
  return parts.join('\n')
}

function entryMarkdown(project: Project, entry: WorldEntry, assetPath: (id: string) => string | undefined): string {
  const category = project.settings.categories.find((c) => c.id === entry.categoryId)
  const head = frontmatter([
    ['id', entry.id],
    ['type', 'worldEntry'],
    ['category', category?.name],
    ['status', entry.status],
    ['aliases', entry.aliases],
    ['tags', entry.tags]
  ])
  const parts = [head, `# ${entry.title}`, '']
  if (entry.summary) parts.push(entry.summary, '')
  const table = fieldsTable(project, 'worldEntry', entry.fields)
  if (table) parts.push(table)
  parts.push(blocksToMarkdown(entry.body, { assetPath }), '')
  return parts.join('\n')
}

function documentMarkdown(doc: DocumentDoc, assetPath: (id: string) => string | undefined): string {
  const head = frontmatter([
    ['id', doc.id],
    ['type', 'document'],
    ['status', doc.status],
    ['wordCount', doc.wordCount],
    ['tags', doc.tags]
  ])
  return [head, `# ${doc.title}`, '', blocksToMarkdown(doc.content, { assetPath }), ''].join('\n')
}

export function toMarkdown(project: Project): Record<string, string> {
  const data = withoutTrashed(project)
  const files: Record<string, string> = {}
  const assetPaths = assetPathMap(project)
  const resolve = (id: string) => assetPaths.get(id)

  const characterFiles: string[] = []
  for (const character of data.entities.characters) {
    const name = `characters/${safeFileName(character.name)}.md`
    files[name] = characterMarkdown(project, character, resolve)
    characterFiles.push(name)
  }

  const entryFiles: string[] = []
  for (const entry of data.entities.worldEntries) {
    const name = `world/${safeFileName(entry.title)}.md`
    files[name] = entryMarkdown(project, entry, resolve)
    entryFiles.push(name)
  }

  const docFiles: string[] = []
  for (const doc of [...data.entities.documents].sort((a, b) => a.order - b.order)) {
    const name = `documents/${String(doc.order).padStart(2, '0')}-${safeFileName(doc.title)}.md`
    files[name] = documentMarkdown(doc, resolve)
    docFiles.push(name)
  }

  const timelineLines = ['# 时间线', '']
  for (const event of data.entities.events) {
    timelineLines.push(`- **${formatEventDate(project, event)}** · ${event.title}`)
    if (event.descriptionText) timelineLines.push(`  ${event.descriptionText.replace(/\n/g, ' ')}`)
  }
  files['timeline.md'] = timelineLines.join('\n')

  const relationLines = ['# 关系', '']
  const nameOf = new Map(data.entities.characters.map((c) => [c.id, c.name]))
  for (const relation of data.entities.relations) {
    const type = project.settings.relationTypes.find((t) => t.id === relation.typeId)
    const from = nameOf.get(relation.from.id) ?? relation.from.id
    const to = nameOf.get(relation.to.id) ?? relation.to.id
    relationLines.push(`- ${from} —${relation.label ?? type?.name ?? '关系'}→ ${to}`)
  }
  files['relations.md'] = relationLines.join('\n')

  const mapLines = ['# 地图', '']
  for (const map of data.entities.maps) {
    mapLines.push(`## ${map.name}`, '')
    for (const marker of map.markers) {
      mapLines.push(`- ${marker.label}（${Math.round(marker.x * 100)}%, ${Math.round(marker.y * 100)}%）`)
    }
    mapLines.push('')
  }
  files['maps/README.md'] = mapLines.join('\n')

  const readme = [
    `# ${project.name}`,
    '',
    project.description || '（暂无简介）',
    '',
    '## 目录',
    '',
    `- 角色：${data.entities.characters.length} 个`,
    `- 世界观条目：${data.entities.worldEntries.length} 个`,
    `- 正文文档：${data.entities.documents.length} 篇`,
    `- 时间线事件：${data.entities.events.length} 个`,
    `- 关系：${data.entities.relations.length} 条`,
    '',
    '## 文件索引',
    '',
    ...characterFiles.map((f) => `- [${f}](${encodeURI(f)})`),
    ...entryFiles.map((f) => `- [${f}](${encodeURI(f)})`),
    ...docFiles.map((f) => `- [${f}](${encodeURI(f)})`),
    '- [时间线](timeline.md)',
    '- [关系](relations.md)',
    '- [地图](maps/README.md)',
    ''
  ].join('\n')
  files['README.md'] = readme

  return files
}

export function markdownAssets(project: Project, assets: Array<{ meta: AssetMeta; bytes: Uint8Array }>): Array<{ path: string; bytes: Uint8Array }> {
  const paths = assetPathMap(project)
  return assets
    .map((asset) => {
      const path = paths.get(asset.meta.id)
      return path ? { path, bytes: asset.bytes } : null
    })
    .filter((item): item is { path: string; bytes: Uint8Array } => item !== null)
}
