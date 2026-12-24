import type { ChartEntry, ChartTemplate, Project, WorkNode } from '../schema'
import { formatEventDate } from '../services/timeline'
import { withoutTrashed } from '../services/trash'
import { migrateProjectContent } from '../services/contentMigration'
import { currencyMatrix, formatRate } from '../services/currency'
import { radarGeometry, resolveChartDimensions } from '../services/charts'
import { buildTree } from '../services/workTree'
import { blocksToHtml } from './renderBlocks'
import { escapeHtml } from '../utils/text'

export interface HtmlExportOptions {
  assetUrls?: Record<string, string>
}

const STYLE = `
:root { color-scheme: light; --ink:#242220; --muted:#6f6a63; --line:#e6e1d8; --paper:#fbf9f4; --accent:#8a5a3b; }
* { box-sizing: border-box; }
body { margin:0; background:var(--paper); color:var(--ink); font-family: -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; line-height:1.75; }
.layout { display:grid; grid-template-columns: 260px minmax(0,1fr); min-height:100vh; }
nav { position:sticky; top:0; align-self:start; height:100vh; overflow:auto; padding:24px 18px; border-right:1px solid var(--line); background:#fffdf8; }
nav h1 { font-size:16px; margin:0 0 16px; }
nav a { display:block; color:var(--muted); text-decoration:none; font-size:13px; padding:4px 6px; border-radius:6px; }
nav a:hover { background:#f1ece2; color:var(--ink); }
nav .group { margin:14px 0 4px; font-size:11px; letter-spacing:.08em; color:#a49c90; text-transform:uppercase; }
main { padding:40px 56px 120px; max-width:860px; }
h1 { font-size:30px; margin:0 0 8px; }
h2 { font-size:22px; margin:36px 0 10px; padding-top:18px; border-top:1px solid var(--line); }
h3 { font-size:17px; margin:22px 0 8px; }
p { margin:8px 0; }
.meta { color:var(--muted); font-size:13px; margin-bottom:18px; }
.mention, .wikilink { color:var(--accent); text-decoration:none; border-bottom:1px dashed #c9a88b; }
.tags { display:flex; gap:6px; flex-wrap:wrap; margin:8px 0 16px; }
.tag { font-size:12px; color:var(--muted); border:1px solid var(--line); border-radius:999px; padding:1px 8px; }
figure { margin:16px 0; }
img { max-width:100%; border-radius:8px; }
blockquote { margin:12px 0; padding:4px 16px; border-left:3px solid #d9c9b5; color:var(--muted); }
table { border-collapse:collapse; width:100%; font-size:14px; margin:12px 0; }
th, td { border-bottom:1px solid var(--line); text-align:left; padding:8px 10px; vertical-align:top; }
.missing-image { color:#a49c90; font-size:13px; }
.empty { min-height:12px; }
.card { border:1px solid var(--line); border-radius:10px; padding:14px 16px; margin:12px 0; background:#fffdf8; }
@media print {
  nav { display:none; }
  .layout { display:block; }
  main { padding:0; max-width:none; }
  h2 { break-before: page; }
}
`

function chartSvg(chart: ChartEntry, templates: ChartTemplate[]): string {
  const template = chart.templateId ? templates.find((item) => item.id === chart.templateId) : undefined
  const dimensions = resolveChartDimensions(chart, template)
  const geometry = radarGeometry(dimensions, chart.values, 260, 42, template?.style)
  const parts: string[] = []
  for (const ring of geometry.grid) {
    parts.push(`<path d="${ring.path}" fill="none" stroke="#e6e1d8" stroke-width="1" />`)
  }
  for (const axis of geometry.axes) {
    parts.push(`<line x1="${geometry.center.x}" y1="${geometry.center.y}" x2="${axis.x === axis.x ? (geometry.center.x + Math.cos(axis.angle) * geometry.radius).toFixed(2) : geometry.center.x}" y2="${(geometry.center.y + Math.sin(axis.angle) * geometry.radius).toFixed(2)}" stroke="#e6e1d8" stroke-width="1" />`)
  }
  if (geometry.dataPath) {
    parts.push(`<path d="${geometry.dataPath}" fill="rgba(138,90,59,0.22)" stroke="#8a5a3b" stroke-width="2" />`)
  }
  for (const axis of geometry.axes) {
    parts.push(
      `<text x="${axis.labelX.toFixed(2)}" y="${axis.labelY.toFixed(2)}" font-size="10" text-anchor="middle" fill="#6f6a63">${escapeHtml(`${axis.label} ${axis.value}/${axis.max}`)}</text>`
    )
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${geometry.size} ${geometry.size}" width="${geometry.size}" height="${geometry.size}" role="img" aria-label="${escapeHtml(chart.title)}">${parts.join('')}</svg>`
}

export function toHtml(projectInput: Project, options: HtmlExportOptions = {}): string {
  const project = withoutTrashed(migrateProjectContent(projectInput))
  const resolveAsset = (assetId: string) => options.assetUrls?.[assetId]
  const assetName = new Map(project.assetIndex.map((a) => [a.id, a.name]))
  const categoryName = new Map(project.settings.categories.map((c) => [c.id, c.name]))
  const fieldDefs = new Map(project.settings.fieldDefs.map((d) => [d.id, d]))

  const nav: string[] = []
  const sections: string[] = []

  const renderFields = (scope: 'character' | 'worldEntry', fields: Record<string, { value: unknown }>) => {
    const defs = project.settings.fieldDefs
      .filter((def) => def.scope === scope)
      .sort((a, b) => a.order - b.order)
    const rows: string[] = []
    for (const def of defs) {
      const value = fields[def.id]?.value
      if (value === undefined || value === null || value === '') continue
      const text = Array.isArray(value) ? value.join('、') : String(value)
      rows.push(`<tr><th>${escapeHtml(def.label)}</th><td>${escapeHtml(text)}</td></tr>`)
    }
    if (rows.length === 0) return ''
    return `<table>${rows.join('')}</table>`
  }

  nav.push('<div class="group">角色</div>')
  for (const character of project.entities.characters) {
    nav.push(`<a href="#character-${character.id}">${escapeHtml(character.name)}</a>`)
    const avatar = character.avatarAssetId ? options.assetUrls?.[character.avatarAssetId] : undefined
    const gallery = character.gallery
      .map((assetId) => {
        const url = resolveAsset(assetId)
        return url ? `<img src="${escapeHtml(url)}" alt="${escapeHtml(assetName.get(assetId) ?? '')}" />` : ''
      })
      .join('')
    sections.push(`<section id="character-${character.id}">
      <h2>${escapeHtml(character.name)}</h2>
      <div class="meta">${escapeHtml(character.tagline || '角色')} · ${escapeHtml(character.status)}</div>
      ${avatar ? `<figure><img src="${escapeHtml(avatar)}" alt="${escapeHtml(character.name)}" /></figure>` : ''}
      ${character.summary ? `<p>${escapeHtml(character.summary)}</p>` : ''}
      ${character.tags.length > 0 ? `<div class="tags">${character.tags.map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join('')}</div>` : ''}
      ${renderFields('character', character.fields as Record<string, { value: unknown }>)}
      <div class="bio">${blocksToHtml(character.bio, { resolveAsset })}</div>
      ${gallery ? `<h3>图集</h3><div class="gallery">${gallery}</div>` : ''}
    </section>`)
  }

  nav.push('<div class="group">世界观</div>')
  for (const entry of project.entities.worldEntries) {
    nav.push(`<a href="#worldEntry-${entry.id}">${escapeHtml(entry.title)}</a>`)
    sections.push(`<section id="worldEntry-${entry.id}">
      <h2>${escapeHtml(entry.title)}</h2>
      <div class="meta">${escapeHtml(categoryName.get(entry.categoryId) ?? '条目')} · ${escapeHtml(entry.status)}</div>
      ${entry.summary ? `<p>${escapeHtml(entry.summary)}</p>` : ''}
      ${entry.tags.length > 0 ? `<div class="tags">${entry.tags.map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join('')}</div>` : ''}
      ${renderFields('worldEntry', entry.fields as Record<string, { value: unknown }>)}
      ${blocksToHtml(entry.body, { resolveAsset })}
    </section>`)
  }

  nav.push('<div class="group">正文</div>')
  const orderedDocs = [...project.entities.documents].sort((a, b) => a.order - b.order)
  for (const doc of orderedDocs) {
    nav.push(`<a href="#document-${doc.id}">${escapeHtml(doc.title)}</a>`)
    sections.push(`<article id="document-${doc.id}">
      <h2>${escapeHtml(doc.title)}</h2>
      <div class="meta">${escapeHtml(doc.status)} · ${doc.wordCount} 字</div>
      ${blocksToHtml(doc.content, { resolveAsset })}
    </article>`)
  }

  if (project.entities.events.length > 0) {
    nav.push('<div class="group">时间线</div>')
    nav.push('<a href="#timeline">大事年表</a>')
    const rows = project.entities.events
      .map(
        (event) =>
          `<tr><td>${escapeHtml(formatEventDate(project, event))}</td><td>${escapeHtml(event.title)}</td><td>${escapeHtml(event.descriptionText)}</td></tr>`
      )
      .join('')
    sections.push(`<section id="timeline"><h2>大事年表</h2><table><thead><tr><th>时间</th><th>事件</th><th>说明</th></tr></thead><tbody>${rows}</tbody></table></section>`)
  }

  if (project.entities.relations.length > 0) {
    nav.push('<a href="#relations">关系一览</a>')
    const nameOf = new Map(project.entities.characters.map((c) => [c.id, c.name]))
    const items = project.entities.relations
      .map((relation) => {
        const type = project.settings.relationTypes.find((t) => t.id === relation.typeId)
        const from = nameOf.get(relation.from.id) ?? relation.from.id
        const to = nameOf.get(relation.to.id) ?? relation.to.id
        return `<li>${escapeHtml(from)} — ${escapeHtml(relation.label ?? type?.name ?? '关系')} → ${escapeHtml(to)}</li>`
      })
      .join('')
    sections.push(`<section id="relations"><h2>关系一览</h2><ul>${items}</ul></section>`)
  }

  // 作品目录树
  const works = [...project.entities.works].sort((a, b) => a.order - b.order)
  const nodeById = new Map(project.entities.workNodes.map((node) => [node.id, node]))
  const docsById = new Map(project.entities.documents.map((item) => [item.id, item]))
  const entriesById = new Map(project.entities.worldEntries.map((item) => [item.id, item]))
  const currenciesById = new Map(project.entities.currencies.map((item) => [item.id, item]))
  const chartsById = new Map(project.entities.charts.map((item) => [item.id, item]))
  const nodeLabel = (node: WorkNode): string => {
    if (node.nodeType === 'folder') return node.title?.trim() || '未命名目录'
    if (node.targetKind === 'document') return docsById.get(node.targetId ?? '')?.title ?? '未命名文档'
    if (node.targetKind === 'worldEntry') return entriesById.get(node.targetId ?? '')?.title ?? '未命名条目'
    if (node.targetKind === 'currency') return currenciesById.get(node.targetId ?? '')?.title ?? '未命名货币'
    if (node.targetKind === 'chart') return chartsById.get(node.targetId ?? '')?.title ?? '未命名五维图'
    return '未命名'
  }
  if (works.length > 0) {
    nav.push('<div class="group">作品</div>')
    const workSections: string[] = []
    for (const work of works) {
      nav.push(`<a href="#work-${work.id}">${escapeHtml(work.title)}</a>`)
      const tree = buildTree(project.entities.workNodes, work.id)
      const renderTree = (items: typeof tree): string => {
        if (items.length === 0) return ''
        return `<ul>${items
          .map((item) => {
            const label = escapeHtml(nodeLabel(item.node))
            const anchor =
              item.node.nodeType === 'article'
                ? `#${item.node.targetKind}-${item.node.targetId}`
                : `#work-${work.id}-${item.node.id}`
            return `<li><a href="${anchor}">${label}</a>${renderTree(item.children)}</li>`
          })
          .join('')}</ul>`
      }
      workSections.push(
        `<section id="work-${work.id}"><h2>${escapeHtml(work.title)}</h2><div class="meta">${escapeHtml(work.kind)} · ${escapeHtml(work.articleKind)}</div>${renderTree(tree) || '<p class="empty">（暂无内容）</p>'}</section>`
      )
    }
    sections.push(...workSections)
  }

  // 货币
  if (project.entities.currencies.length > 0) {
    nav.push('<div class="group">货币</div>')
    nav.push('<a href="#currencies">货币与汇率</a>')
    const rows = project.entities.currencies
      .map((currency) => {
        const anchors = currency.anchors
          .map((anchor) =>
            anchor.type === 'currency'
              ? `1 ${currency.title} = ${formatRate(anchor.rate)} ${project.entities.currencies.find((item) => item.id === anchor.targetCurrencyId)?.title ?? anchor.targetCurrencyId}`
              : `1 ${currency.title} = ${formatRate(anchor.quantityPerUnit)} ${escapeHtml(anchor.name)}${anchor.unit ? `（${escapeHtml(anchor.unit)}）` : ''}${
                  anchor.price
                    ? `，1 单位 = ${formatRate(anchor.price.amount)} ${
                        anchor.price.currency.type === 'world'
                          ? project.entities.currencies.find((item) => item.id === (anchor.price as { currency: { currencyId: string } }).currency.currencyId)?.title ?? ''
                          : anchor.price.currency.code
                      }`
                    : ''
                }`
          )
          .join('；')
        const custom = currency.customRates
          .map((rate) => `1 ${currency.title} = ${formatRate(rate.rate)} ${project.entities.currencies.find((item) => item.id === rate.targetCurrencyId)?.title ?? rate.targetCurrencyId}`)
          .join('；')
        return `<tr><td>${escapeHtml(currency.title)}</td><td>${escapeHtml([currency.code, currency.symbol].filter(Boolean).join(' / '))}</td><td>${anchors}</td><td>${escapeHtml(custom)}</td></tr>`
      })
      .join('')
    const matrixRows = currencyMatrix(project.entities.currencies)
      .map(
        (cell) =>
          `<tr><td>${escapeHtml(cell.fromTitle)}</td><td>${escapeHtml(cell.toTitle)}</td><td>${formatRate(cell.rate)}</td><td>${cell.source === 'custom' ? '自定义' : '锚定推导'}</td><td>${escapeHtml(cell.path.join(' → '))}</td></tr>`
      )
      .join('')
    sections.push(`<section id="currencies"><h2>货币与汇率</h2><table><thead><tr><th>货币</th><th>代码/符号</th><th>锚定</th><th>自定义汇率</th></tr></thead><tbody>${rows}</tbody></table><h3>换算表</h3><table><thead><tr><th>从</th><th>到</th><th>汇率</th><th>来源</th><th>路径</th></tr></thead><tbody>${matrixRows}</tbody></table></section>`)
  }

  // 五维图
  if (project.entities.chartTemplates.length > 0 || project.entities.charts.length > 0) {
    nav.push('<a href="#charts">五维图</a>')
    const templateCards = project.entities.chartTemplates
      .map(
        (template) =>
          `<div class="card"><h3>${escapeHtml(template.title)}</h3><p class="meta">${template.dimensions.length} 个维度</p><p>${escapeHtml(template.description)}</p><p>${template.dimensions
            .map((item) => `${escapeHtml(item.label)}（${formatRate(item.max)}）`)
            .join('、')}</p></div>`
      )
      .join('')
    const chartCards = project.entities.charts
      .map((chart) => {
        const target = chart.target ? `${chart.target.kind}:${chart.target.id}` : '单独条目'
        return `<div class="card"><h3>${escapeHtml(chart.title)}</h3><p class="meta">绑定目标：${escapeHtml(target)}</p>${chartSvg(chart, project.entities.chartTemplates)}</div>`
      })
      .join('')
    sections.push(`<section id="charts"><h2>五维图</h2>${templateCards}${chartCards}</section>`)
  }

  const fieldDefNote = fieldDefs.size > 0 ? '' : ''

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(project.name)} · OCEditor</title>
<style>${STYLE}</style>
</head>
<body>
<div class="layout">
<nav>
<h1>${escapeHtml(project.name)}</h1>
${project.description ? `<p class="meta">${escapeHtml(project.description)}</p>` : ''}
${nav.join('\n')}
</nav>
<main>
<h1>${escapeHtml(project.name)}</h1>
<div class="meta">共 ${project.entities.characters.length} 个角色 · ${project.entities.worldEntries.length} 个条目 · ${orderedDocs.length} 篇正文</div>
${sections.join('\n')}
${fieldDefNote}
</main>
</div>
</body>
</html>`
}
