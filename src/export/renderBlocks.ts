import type { RichDoc } from '../schema'
import { escapeHtml } from '../utils/text'

interface RichNode {
  type?: string
  text?: string
  attrs?: Record<string, unknown>
  content?: RichNode[]
  marks?: Array<{ type?: string; attrs?: Record<string, unknown> }>
}

export interface RenderOptions {
  resolveAsset?: (assetId: string) => string | undefined
  assetPath?: (assetId: string) => string | undefined
}

function asNode(value: unknown): RichNode | null {
  if (!value || typeof value !== 'object') return null
  return value as RichNode
}

export function blocksToText(doc: RichDoc, options: RenderOptions = {}): string {
  void options
  const lines: string[] = []
  const walkInline = (node: RichNode): string => {
    if (node.type === 'text') return node.text ?? ''
    if (node.type === 'hardBreak') return '\n'
    if (node.type === 'mention' || node.type === 'wikiLink') {
      const label = node.attrs?.label ?? node.attrs?.title ?? node.attrs?.id
      return typeof label === 'string' ? (node.type === 'mention' ? `@${label}` : `[[${label}]]`) : ''
    }
    if (node.type === 'image') return ''
    return (node.content ?? []).map(walkInline).join('')
  }
  const walkBlock = (node: RichNode, depth: number) => {
    const type = node.type ?? ''
    if (type === 'text' || type === 'mention' || type === 'wikiLink' || type === 'hardBreak') {
      const text = walkInline(node).trim()
      if (text) lines.push(text)
      return
    }
    if (type === 'image') return
    if (type === 'horizontalRule') {
      lines.push('---')
      return
    }
    if (type === 'bulletList' || type === 'orderedList') {
      let index = 1
      for (const item of node.content ?? []) {
        const prefix = type === 'orderedList' ? `${index}. ` : '- '
        const itemText = (item.content ?? [])
          .map((child) => walkInline(child))
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim()
        if (itemText) lines.push(`${'  '.repeat(depth)}${prefix}${itemText}`)
        index += 1
      }
      return
    }
    const ownText = (node.content ?? [])
      .filter((child) => child.type === 'text' || child.type === 'mention' || child.type === 'wikiLink')
      .map((child) => walkInline(child))
      .join('')
      .trim()
    if (ownText) lines.push(ownText)
    for (const child of node.content ?? []) {
      if (child.type === 'text' || child.type === 'mention' || child.type === 'wikiLink') continue
      walkBlock(child, depth + (type === 'listItem' ? 1 : 0))
    }
  }
  const root = asNode(doc)
  if (!root) return ''
  for (const child of root.content ?? []) walkBlock(child, 0)
  return lines.join('\n')
}

/** 链接 scheme 白名单：仅允许 http/https/mailto 与相对地址，其余（javascript:/data:/vbscript: 等）降级为 #。 */
export function safeLinkHref(raw: unknown): string {
  const href = String(raw ?? '').trim()
  if (!href) return '#'
  if (/^(https?:|mailto:)/i.test(href)) return href
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return '#'
  return href
}

function renderMarks(text: string, marks: RichNode['marks'], options: RenderOptions): string {
  let html = escapeHtml(text)
  for (const mark of marks ?? []) {
    const type = mark.type
    if (type === 'bold') html = `<strong>${html}</strong>`
    else if (type === 'italic') html = `<em>${html}</em>`
    else if (type === 'strike') html = `<del>${html}</del>`
    else if (type === 'underline') html = `<u>${html}</u>`
    else if (type === 'code') html = `<code>${html}</code>`
    else if (type === 'link') {
      const href = safeLinkHref(mark.attrs?.href)
      html = `<a href="${escapeHtml(href)}" rel="noreferrer">${html}</a>`
    }
  }
  void options
  return html
}

function renderInline(node: RichNode, options: RenderOptions): string {
  if (node.type === 'text') return renderMarks(node.text ?? '', node.marks, options)
  if (node.type === 'hardBreak') return '<br />'
  if (node.type === 'mention') {
    const label = String(node.attrs?.label ?? node.attrs?.name ?? '')
    const id = String(node.attrs?.id ?? '')
    const kind = String(node.attrs?.kind ?? 'character')
    return `<a class="mention" href="#${kind}-${escapeHtml(id)}">@${escapeHtml(label)}</a>`
  }
  if (node.type === 'wikiLink') {
    const title = String(node.attrs?.title ?? '')
    const id = String(node.attrs?.id ?? '')
    const kind = String(node.attrs?.kind ?? 'worldEntry')
    return `<a class="wikilink" href="#${kind}-${escapeHtml(id)}">${escapeHtml(title)}</a>`
  }
  if (node.type === 'image') {
    const assetId = String(node.attrs?.assetId ?? '')
    const src = assetId ? options.resolveAsset?.(assetId) : undefined
    const alt = String(node.attrs?.alt ?? '')
    if (!src) return `<span class="missing-image">[图片 ${escapeHtml(assetId || '未设置')}]</span>`
    return `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}" loading="lazy" />`
  }
  return (node.content ?? []).map((child) => renderInline(child, options)).join('')
}

export function blocksToHtml(doc: RichDoc, options: RenderOptions = {}): string {
  const renderNode = (node: RichNode): string => {
    const type = node.type ?? ''
    const children = node.content ?? []
    switch (type) {
      case 'paragraph': {
        const inner = children.map((c) => renderInline(c, options)).join('')
        return inner ? `<p>${inner}</p>` : '<p class="empty"></p>'
      }
      case 'heading': {
        const level = Math.min(6, Math.max(1, Number(node.attrs?.level ?? 2)))
        return `<h${level}>${children.map((c) => renderInline(c, options)).join('')}</h${level}>`
      }
      case 'bulletList':
        return `<ul>${children.map(renderNode).join('')}</ul>`
      case 'orderedList':
        return `<ol>${children.map(renderNode).join('')}</ol>`
      case 'listItem':
        return `<li>${children.map(renderNode).join('')}</li>`
      case 'blockquote':
        return `<blockquote>${children.map(renderNode).join('')}</blockquote>`
      case 'codeBlock':
        return `<pre><code>${escapeHtml(children.map((c) => c.text ?? '').join(''))}</code></pre>`
      case 'horizontalRule':
        return '<hr />'
      case 'image':
        return `<p>${renderInline(node, options)}</p>`
      case 'text':
      case 'mention':
      case 'wikiLink':
      case 'hardBreak':
        return renderInline(node, options)
      default:
        if (children.length > 0) return `<div class="block-${escapeHtml(type)}">${children.map(renderNode).join('')}</div>`
        return ''
    }
  }
  const root = asNode(doc)
  if (!root) return ''
  return (root.content ?? []).map(renderNode).join('\n')
}

export function blocksToMarkdown(doc: RichDoc, options: RenderOptions = {}): string {
  const inline = (node: RichNode): string => {
    if (node.type === 'text') {
      let text = node.text ?? ''
      for (const mark of node.marks ?? []) {
        if (mark.type === 'bold') text = `**${text}**`
        else if (mark.type === 'italic') text = `*${text}*`
        else if (mark.type === 'strike') text = `~~${text}~~`
        else if (mark.type === 'code') text = `\`${text}\``
        else if (mark.type === 'link') text = `[${text}](${String(mark.attrs?.href ?? '')})`
      }
      return text
    }
    if (node.type === 'hardBreak') return '  \n'
    if (node.type === 'mention') return `@${String(node.attrs?.label ?? '')}`
    if (node.type === 'wikiLink') return `[[${String(node.attrs?.title ?? '')}]]`
    if (node.type === 'image') {
      const assetId = String(node.attrs?.assetId ?? '')
      const path = assetId ? options.assetPath?.(assetId) : undefined
      return `![${String(node.attrs?.alt ?? '')}](${path ?? ''})`
    }
    return (node.content ?? []).map(inline).join('')
  }
  const block = (node: RichNode, depth = 0): string => {
    const children = node.content ?? []
    switch (node.type) {
      case 'paragraph':
        return children.map(inline).join('')
      case 'heading': {
        const level = Math.min(6, Math.max(1, Number(node.attrs?.level ?? 2)))
        return `${'#'.repeat(level)} ${children.map(inline).join('')}`
      }
      case 'bulletList':
        return children
          .map((item) => `${'  '.repeat(depth)}- ${(item.content ?? []).map((c) => block(c, depth + 1)).join('\n')}`)
          .join('\n')
      case 'orderedList':
        return children
          .map(
            (item, index) =>
              `${'  '.repeat(depth)}${index + 1}. ${(item.content ?? []).map((c) => block(c, depth + 1)).join('\n')}`
          )
          .join('\n')
      case 'listItem':
        return children.map((c) => block(c, depth)).join('\n')
      case 'blockquote':
        return children
          .map((c) => block(c, depth))
          .join('\n')
          .split('\n')
          .map((line) => `> ${line}`)
          .join('\n')
      case 'codeBlock':
        return `\`\`\`\n${children.map((c) => c.text ?? '').join('')}\n\`\`\``
      case 'horizontalRule':
        return '---'
      case 'image':
        return inline(node)
      default:
        return children.map((c) => block(c, depth)).join('\n\n')
    }
  }
  const root = asNode(doc)
  if (!root) return ''
  return (root.content ?? [])
    .map((node) => block(node))
    .filter((text) => text.trim().length > 0)
    .join('\n\n')
}
