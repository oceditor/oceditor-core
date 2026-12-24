import type {
  AssetMeta,
  Character,
  ChartEntry,
  ChartTemplate,
  Currency,
  DocumentDoc,
  Project,
  WorkNode,
  WorldEntry
} from '../schema'
import { formatEventDate } from '../services/timeline'
import { withoutTrashed } from '../services/trash'
import { migrateProjectContent } from '../services/contentMigration'
import { currencyMatrix, formatRate } from '../services/currency'
import { resolveChartDimensions, validateChartValues } from '../services/charts'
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

function currencyMarkdown(
  project: Project,
  currency: Currency,
  assetPath: (id: string) => string | undefined
): string {
  const head = frontmatter([
    ['id', currency.id],
    ['type', 'currency'],
    ['code', currency.code],
    ['symbol', currency.symbol],
    ['status', currency.status],
    ['tags', currency.tags]
  ])
  const parts = [head, `# ${currency.title}`, '']
  if (currency.description) parts.push(currency.description, '')
  if (currency.anchors.length > 0) {
    parts.push('## 锚定物', '', '| 类型 | 锚定目标 | 汇率/购买力 | 价格 | 主锚定 |', '| --- | --- | --- | --- | --- |')
    for (const anchor of currency.anchors) {
      if (anchor.type === 'currency') {
        const target = project.entities.currencies.find((item) => item.id === anchor.targetCurrencyId)
        parts.push(
          `| 货币 | ${target?.title ?? anchor.targetCurrencyId} | ${formatRate(anchor.rate)} | - | ${anchor.primary ? '是' : ''} |`
        )
      } else {
        const priceText = anchor.price
          ? `${formatRate(anchor.price.amount)} ${
              anchor.price.currency.type === 'world'
                ? project.entities.currencies.find((item) => item.id === (anchor.price as { currency: { currencyId: string } }).currency.currencyId)?.title ?? ''
                : anchor.price.currency.code
            }`
          : '-'
        parts.push(
          `| 物品 | ${anchor.name}${anchor.unit ? `（${anchor.unit}）` : ''} | ${formatRate(anchor.quantityPerUnit)} | ${priceText} | ${anchor.primary ? '是' : ''} |`
        )
      }
    }
    parts.push('')
  }
  if (currency.customRates.length > 0) {
    parts.push('## 自定义汇率', '', '| 目标货币 | 汇率 | 备注 |', '| --- | --- | --- |')
    for (const rate of currency.customRates) {
      const target = project.entities.currencies.find((item) => item.id === rate.targetCurrencyId)
      parts.push(`| ${target?.title ?? rate.targetCurrencyId} | ${formatRate(rate.rate)} | ${rate.note ?? ''} |`)
    }
    parts.push('')
  }
  const cells = currencyMatrix(project.entities.currencies).filter(
    (cell) => cell.from === currency.id || cell.to === currency.id
  )
  if (cells.length > 0) {
    parts.push('## 换算表', '', '| 从 | 到 | 汇率 | 来源 | 路径 |', '| --- | --- | --- | --- | --- |')
    for (const cell of cells) {
      parts.push(
        `| ${cell.fromTitle} | ${cell.toTitle} | ${formatRate(cell.rate)} | ${cell.source === 'custom' ? '自定义' : '锚定推导'} | ${cell.path.join(' → ')} |`
      )
    }
    parts.push('')
  }
  if (currency.bodyText || currency.body) {
    parts.push('## 说明', '', blocksToMarkdown(currency.body, { assetPath }), '')
  }
  return parts.join('\n')
}

function chartMarkdown(
  chart: ChartEntry,
  templates: ChartTemplate[],
  targetLabel: string
): string {
  const template = chart.templateId ? templates.find((item) => item.id === chart.templateId) : undefined
  const dimensions = resolveChartDimensions(chart, template)
  const validation = validateChartValues(dimensions, chart.values)
  const head = frontmatter([
    ['id', chart.id],
    ['type', 'chart'],
    ['template', template?.title],
    ['target', targetLabel],
    ['status', chart.status],
    ['tags', chart.tags]
  ])
  const parts = [head, `# ${chart.title}`, '']
  if (chart.note) parts.push(chart.note, '')
  parts.push('| 维度 | 满分 | 分值 |', '| --- | --- | --- |')
  for (const dimension of dimensions) {
    parts.push(`| ${dimension.label} | ${formatRate(dimension.max)} | ${chart.values[dimension.id] ?? 0} |`)
  }
  if (validation.overMax.length > 0) {
    parts.push('', `> 提示：有 ${validation.overMax.length} 项超出满分，绘图按满分封顶。`)
  }
  parts.push('')
  return parts.join('\n')
}

export function toMarkdown(projectInput: Project): Record<string, string> {
  const project = migrateProjectContent(projectInput)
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

  // 作品目录：按作品 / 目录路径输出文章树
  const works = [...data.entities.works].sort((a, b) => a.order - b.order)
  const nodes = data.entities.workNodes
  const nodeById = new Map(nodes.map((node) => [node.id, node]))
  const docsById = new Map(data.entities.documents.map((item) => [item.id, item]))
  const entriesById = new Map(data.entities.worldEntries.map((item) => [item.id, item]))
  const currenciesById = new Map(data.entities.currencies.map((item) => [item.id, item]))
  const chartsById = new Map(data.entities.charts.map((item) => [item.id, item]))
  const targetLabelOf = (node: WorkNode): string => {
    if (node.nodeType === 'folder') return node.title?.trim() || '未命名目录'
    if (node.targetKind === 'document') return docsById.get(node.targetId ?? '')?.title ?? '未命名文档'
    if (node.targetKind === 'worldEntry') return entriesById.get(node.targetId ?? '')?.title ?? '未命名条目'
    if (node.targetKind === 'currency') return currenciesById.get(node.targetId ?? '')?.title ?? '未命名货币'
    if (node.targetKind === 'chart') return chartsById.get(node.targetId ?? '')?.title ?? '未命名五维图'
    return '未命名'
  }
  const nodePath = (node: WorkNode): string[] => {
    const parts: string[] = [targetLabelOf(node)]
    let current = nodeById.get(node.parentId ?? '')
    const guard = new Set<string>()
    while (current && !guard.has(current.id)) {
      guard.add(current.id)
      parts.unshift(targetLabelOf(current))
      current = current.parentId ? nodeById.get(current.parentId) : undefined
    }
    return parts
  }
  const workFiles: string[] = []
  for (const work of works) {
    const workRoot = `works/${safeFileName(work.title)}`
    const workNodes = nodes.filter((node) => node.workId === work.id)
    for (const node of workNodes) {
      if (node.nodeType === 'folder') continue
      const segments = nodePath(node).map((part) => safeFileName(part))
      const name = `${workRoot}/${segments.join('/')}.md`
      let body = ''
      if (node.targetKind === 'document') {
        const doc = docsById.get(node.targetId ?? '')
        if (doc) body = documentMarkdown(doc, resolve)
      } else if (node.targetKind === 'worldEntry') {
        const entry = entriesById.get(node.targetId ?? '')
        if (entry) body = entryMarkdown(project, entry, resolve)
      } else if (node.targetKind === 'currency') {
        const currency = currenciesById.get(node.targetId ?? '')
        if (currency) body = currencyMarkdown(project, currency, resolve)
      } else if (node.targetKind === 'chart') {
        const chart = chartsById.get(node.targetId ?? '')
        if (chart) body = chartMarkdown(chart, data.entities.chartTemplates, '')
      }
      if (body) {
        files[name] = body
        workFiles.push(name)
      }
    }
  }

  // 五维图模板与绑定图表清单
  const chartLines = ['# 五维图', '']
  if (data.entities.chartTemplates.length > 0) {
    chartLines.push('## 模板', '')
    for (const template of data.entities.chartTemplates) {
      chartLines.push(
        `### ${template.title}`,
        '',
        template.description,
        '',
        `维度：${template.dimensions.map((item) => `${item.label}（满分 ${formatRate(item.max)}）`).join('、')}`,
        ''
      )
    }
  }
  if (data.entities.charts.length > 0) {
    chartLines.push('## 图表', '')
    for (const chart of data.entities.charts) {
      const template = chart.templateId
        ? data.entities.chartTemplates.find((item) => item.id === chart.templateId)
        : undefined
      const dimensions = resolveChartDimensions(chart, template)
      const target = chart.target ? `${chart.target.kind}:${chart.target.id}` : '单独条目'
      chartLines.push(
        `### ${chart.title}`,
        '',
        `- 模板：${template?.title ?? '内联维度'}`,
        `- 绑定目标：${target}`,
        `- 分值：${dimensions.map((item) => `${item.label}=${chart.values[item.id] ?? 0}/${formatRate(item.max)}`).join('、')}`,
        ''
      )
    }
  }
  files['charts/README.md'] = chartLines.join('\n')

  // 货币汇总
  const currencyLines = ['# 货币', '']
  for (const currency of data.entities.currencies) {
    currencyLines.push(`## ${currency.title}${currency.code ? `（${currency.code}）` : ''}`, '')
    if (currency.description) currencyLines.push(currency.description, '')
    for (const anchor of currency.anchors) {
      if (anchor.type === 'currency') {
        const target = data.entities.currencies.find((item) => item.id === anchor.targetCurrencyId)
        currencyLines.push(`- 锚定货币：1 ${currency.title} = ${formatRate(anchor.rate)} ${target?.title ?? anchor.targetCurrencyId}`)
      } else {
        const price = anchor.price
          ? `，1 ${anchor.unit || '单位'} ${anchor.name} = ${formatRate(anchor.price.amount)} ${
              anchor.price.currency.type === 'world'
                ? data.entities.currencies.find((item) => item.id === (anchor.price as { currency: { currencyId: string } }).currency.currencyId)?.title ?? ''
                : anchor.price.currency.code
            }`
          : ''
        currencyLines.push(`- 锚定物品：1 ${currency.title} = ${formatRate(anchor.quantityPerUnit)} ${anchor.name}${anchor.unit ? `（${anchor.unit}）` : ''}${price}`)
      }
    }
    for (const rate of currency.customRates) {
      const target = data.entities.currencies.find((item) => item.id === rate.targetCurrencyId)
      currencyLines.push(`- 自定义汇率：1 ${currency.title} = ${formatRate(rate.rate)} ${target?.title ?? rate.targetCurrencyId}`)
    }
    currencyLines.push('')
  }
  const matrixCells = currencyMatrix(data.entities.currencies)
  if (matrixCells.length > 0) {
    currencyLines.push('## 换算表', '', '| 从 | 到 | 汇率 | 来源 |', '| --- | --- | --- | --- |')
    for (const cell of matrixCells) {
      currencyLines.push(
        `| ${cell.fromTitle} | ${cell.toTitle} | ${formatRate(cell.rate)} | ${cell.source === 'custom' ? '自定义' : '锚定推导'} |`
      )
    }
    currencyLines.push('')
  }
  files['currencies/README.md'] = currencyLines.join('\n')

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
    `- 作品：${data.entities.works.length} 个`,
    `- 货币：${data.entities.currencies.length} 种`,
    `- 五维图模板/图表：${data.entities.chartTemplates.length}/${data.entities.charts.length}`,
    '',
    '## 文件索引',
    '',
    ...characterFiles.map((f) => `- [${f}](${encodeURI(f)})`),
    ...entryFiles.map((f) => `- [${f}](${encodeURI(f)})`),
    ...docFiles.map((f) => `- [${f}](${encodeURI(f)})`),
    ...workFiles.map((f) => `- [${f}](${encodeURI(f)})`),
    '- [时间线](timeline.md)',
    '- [关系](relations.md)',
    '- [地图](maps/README.md)',
    '- [货币](currencies/README.md)',
    '- [五维图](charts/README.md)',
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
