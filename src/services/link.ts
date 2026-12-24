import type { EntityKind, EntityRef, Project, ReferencableKind } from '../schema'
import { normalizeTitle } from '../utils/text'
import { isDeleted } from './mutation'

export interface LinkTarget {
  kind: ReferencableKind
  id: string
  title: string
}

export interface ExtractedLink {
  type: 'wiki' | 'mention'
  raw: string
  label: string
  index: number
}

export interface LinkableSource {
  kind: EntityKind
  id: string
  title: string
  fields: Array<{ name: string; text: string }>
}

export interface BacklinkSource {
  kind: EntityKind
  id: string
  title: string
  field: string
  count: number
}

export interface BacklinkGroup {
  target: LinkTarget
  sources: BacklinkSource[]
}

const WIKI_PATTERN = /\[\[([^\]\n]{1,120})\]\]/g
const MENTION_PATTERN = /@([\u3400-\u9fffA-Za-z0-9_·-]{1,40})/g

export function extractLinks(text: string): ExtractedLink[] {
  const links: ExtractedLink[] = []
  if (!text) return links
  for (const match of text.matchAll(WIKI_PATTERN)) {
    const label = (match[1] ?? '').trim()
    if (!label) continue
    links.push({ type: 'wiki', raw: match[0], label, index: match.index ?? 0 })
  }
  for (const match of text.matchAll(MENTION_PATTERN)) {
    const label = (match[1] ?? '').trim()
    if (!label) continue
    links.push({ type: 'mention', raw: match[0], label, index: match.index ?? 0 })
  }
  return links
}

export interface LinkMention {
  type: 'wiki' | 'mention'
  label: string
  normalized: string
}

/** 供存储事务维护链接索引的轻量提及提取（[[标题]] 与 @名称）。 */
export function extractLinkMentions(text: string): LinkMention[] {
  if (!text) return []
  return extractLinks(text).map((link) => ({
    type: link.type,
    label: link.label,
    normalized: normalizeTitle(link.label)
  }))
}

export function buildTitleIndex(project: Project): Map<string, LinkTarget> {
  const index = new Map<string, LinkTarget>()
  const add = (target: LinkTarget, aliases: string[]) => {
    const keys = [target.title, ...aliases].map(normalizeTitle).filter(Boolean)
    for (const key of keys) {
      if (!index.has(key)) index.set(key, target)
    }
  }
  for (const character of project.entities.characters) {
    if (isDeleted(character)) continue
    add({ kind: 'character', id: character.id, title: character.name }, character.aliases)
  }
  for (const entry of project.entities.worldEntries) {
    if (isDeleted(entry)) continue
    add({ kind: 'worldEntry', id: entry.id, title: entry.title }, entry.aliases)
  }
  for (const doc of project.entities.documents) {
    if (isDeleted(doc)) continue
    add({ kind: 'document', id: doc.id, title: doc.title }, [])
  }
  return index
}

export function resolveText(project: Project, text: string): EntityRef[] {
  const index = buildTitleIndex(project)
  const refs: EntityRef[] = []
  const seen = new Set<string>()
  for (const link of extractLinks(text)) {
    const target = index.get(normalizeTitle(link.label))
    if (!target) continue
    const key = `${target.kind}:${target.id}`
    if (seen.has(key)) continue
    seen.add(key)
    refs.push({ kind: target.kind, id: target.id })
  }
  return refs
}

export function collectSources(project: Project): LinkableSource[] {
  const sources: LinkableSource[] = []
  for (const character of project.entities.characters) {
    if (isDeleted(character)) continue
    sources.push({
      kind: 'character',
      id: character.id,
      title: character.name,
      fields: [
        { name: 'summary', text: character.summary },
        { name: 'bioText', text: character.bioText }
      ]
    })
  }
  for (const entry of project.entities.worldEntries) {
    if (isDeleted(entry)) continue
    sources.push({
      kind: 'worldEntry',
      id: entry.id,
      title: entry.title,
      fields: [
        { name: 'summary', text: entry.summary },
        { name: 'bodyText', text: entry.bodyText }
      ]
    })
  }
  for (const doc of project.entities.documents) {
    if (isDeleted(doc)) continue
    sources.push({
      kind: 'document',
      id: doc.id,
      title: doc.title,
      fields: [
        { name: 'summary', text: doc.summary },
        { name: 'contentText', text: doc.contentText }
      ]
    })
  }
  for (const event of project.entities.events) {
    if (isDeleted(event)) continue
    sources.push({
      kind: 'event',
      id: event.id,
      title: event.title,
      fields: [{ name: 'descriptionText', text: event.descriptionText }]
    })
  }
  return sources
}

/** 反链：哪些实体在正文里提到了它（按来源去重、统计出现次数）。 */
export function computeBacklinks(project: Project): BacklinkGroup[] {
  const index = buildTitleIndex(project)
  const groups = new Map<string, BacklinkGroup>()
  for (const source of collectSources(project)) {
    for (const field of source.fields) {
      for (const link of extractLinks(field.text)) {
        const target = index.get(normalizeTitle(link.label))
        if (!target) continue
        if (target.kind === source.kind && target.id === source.id) continue
        const key = `${target.kind}:${target.id}`
        let group = groups.get(key)
        if (!group) {
          group = { target, sources: [] }
          groups.set(key, group)
        }
        const existing = group.sources.find(
          (s) => s.kind === source.kind && s.id === source.id && s.field === field.name
        )
        if (existing) existing.count += 1
        else {
          group.sources.push({
            kind: source.kind,
            id: source.id,
            title: source.title,
            field: field.name,
            count: 1
          })
        }
      }
    }
  }
  return Array.from(groups.values()).sort((a, b) => b.sources.length - a.sources.length)
}

export function backlinksFor(project: Project, ref: EntityRef): BacklinkSource[] {
  const group = computeBacklinks(project).find(
    (g) => g.target.kind === ref.kind && g.target.id === ref.id
  )
  return group?.sources ?? []
}

function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 重命名时改写引用文本（仅在用户明确选择时调用）。 */
export function rewriteLinks(text: string, oldTitle: string, newTitle: string): string {
  const escaped = escapeRegExp(oldTitle)
  return text
    .replace(new RegExp(`\\[\\[\\s*${escaped}\\s*\\]\\]`, 'g'), `[[${newTitle}]]`)
    .replace(new RegExp(`@${escaped}`, 'g'), `@${newTitle}`)
}

export interface RenameImpact {
  kind: EntityKind
  id: string
  title: string
  field: string
  count: number
}

export function findRenameImpacts(project: Project, oldTitle: string): RenameImpact[] {
  const impacts: RenameImpact[] = []
  for (const source of collectSources(project)) {
    for (const field of source.fields) {
      const count = extractLinks(field.text).filter(
        (link) => normalizeTitle(link.label) === normalizeTitle(oldTitle)
      ).length
      if (count > 0) {
        impacts.push({
          kind: source.kind,
          id: source.id,
          title: source.title,
          field: field.name,
          count
        })
      }
    }
  }
  return impacts
}
