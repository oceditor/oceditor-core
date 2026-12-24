import type { Currency, CurrencyAnchor, CurrencyRate } from '../schema'
import { DEFAULT_REAL_CURRENCY_CODES } from '../schema'

export const CUSTOM_RATE_EPSILON = 1e-6
export const REAL_CURRENCY_CODES = DEFAULT_REAL_CURRENCY_CODES

export type CurrencyRateSource = 'identity' | 'custom' | 'anchor' | 'item' | 'shared' | 'real'

export interface RateAlternative {
  rate: number
  source: CurrencyRateSource
  path: string[]
  formula: string
}

export interface RateResolution {
  from: string
  to: string
  rate: number | null
  source: CurrencyRateSource | null
  path: string[]
  formula: string
  warnings: string[]
  alternatives?: RateAlternative[]
}

export type CurrencyTarget = { type: 'currency'; id: string } | { type: 'real'; code: string }

export interface ConvertResult extends RateResolution {
  amount: number
  result: number | null
}

export interface CurrencyMatrixCell extends RateResolution {
  fromTitle: string
  toTitle: string
}

export interface CurrencyRateConflict {
  a: string
  b: string
  aTitle: string
  bTitle: string
  rateAB: number
  rateBA: number
  message: string
}

export interface CurrencyAnchorIssue {
  currencyId: string
  anchorId?: string
  code: string
  message: string
  severity: 'error' | 'warning'
}

export interface CurrencyGraphNode {
  id: string
  label: string
  kind: 'currency' | 'real'
}

export type GraphEdgeKind = 'anchor' | 'item' | 'shared' | 'real'

export interface CurrencyGraphEdge {
  from: string
  to: string
  rate: number
  kind: GraphEdgeKind
  classLevel: number
  primary: boolean
  order: number
  path: string[]
  formula: string
}

export interface CurrencyGraph {
  nodes: Map<string, CurrencyGraphNode>
  edges: CurrencyGraphEdge[]
  adjacency: Map<string, CurrencyGraphEdge[]>
}

function realNodeId(code: string): string {
  return `real:${code}`
}

function isPositiveFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

function relDiff(a: number, b: number): number {
  const scale = Math.max(Math.abs(a), Math.abs(b), 1e-12)
  return Math.abs(a - b) / scale
}

function normalizeKey(input: string): string {
  return input.trim().toLowerCase()
}

export function formatRate(rate: number | null | undefined): string {
  if (typeof rate !== 'number' || !Number.isFinite(rate)) return '—'
  if (rate === 0) return '0'
  const fixed = Number(rate.toFixed(6))
  if (fixed !== 0) return String(fixed)
  return rate.toPrecision(6)
}

export function buildCurrencyGraph(currenciesInput: Currency[]): CurrencyGraph {
  const currencies = currenciesInput.filter((currency) => !currency.deletedAt)
  const nodes = new Map<string, CurrencyGraphNode>()
  const edges: CurrencyGraphEdge[] = []
  let edgeOrder = 0

  for (const currency of currencies) {
    nodes.set(currency.id, { id: currency.id, label: currency.title, kind: 'currency' })
  }

  const addEdge = (
    from: string,
    to: string,
    rate: number,
    kind: GraphEdgeKind,
    classLevel: number,
    primary: boolean,
    path: string[],
    formula: string
  ): void => {
    if (!isPositiveFinite(rate)) return
    edges.push({ from, to, rate, kind, classLevel, primary, order: edgeOrder++, path, formula })
  }

  const addBoth = (
    from: string,
    to: string,
    rate: number,
    kind: GraphEdgeKind,
    classLevel: number,
    primary: boolean,
    forwardPath: string[],
    forwardFormula: string,
    backwardPath: string[],
    backwardFormula: string
  ): void => {
    addEdge(from, to, rate, kind, classLevel, primary, forwardPath, forwardFormula)
    addEdge(to, from, 1 / rate, kind, classLevel, primary, backwardPath, backwardFormula)
  }

  const sharedGroups = new Map<
    string,
    Array<{ currency: Currency; anchor: Extract<CurrencyAnchor, { type: 'item' }> }>
  >()

  for (const currency of currencies) {
    const anchors = currency.anchors
      .map((anchor, index) => ({ anchor, index }))
      .sort((a, b) => {
        const primaryDiff = Number(Boolean(b.anchor.primary)) - Number(Boolean(a.anchor.primary))
        return primaryDiff || a.index - b.index
      })
      .map((item) => item.anchor)

    for (const anchor of anchors) {
      if (anchor.type === 'currency') {
        const target = nodes.get(anchor.targetCurrencyId)
        if (!target || anchor.targetCurrencyId === currency.id) continue
        if (!isPositiveFinite(anchor.rate)) continue
        addBoth(
          currency.id,
          anchor.targetCurrencyId,
          anchor.rate,
          'anchor',
          0,
          Boolean(anchor.primary),
          [currency.title, target.label],
          `1 ${currency.title} = ${formatRate(anchor.rate)} ${target.label}`,
          [target.label, currency.title],
          `1 ${target.label} = ${formatRate(1 / anchor.rate)} ${currency.title}`
        )
        continue
      }

      const price = anchor.price
      if (price && isPositiveFinite(price.amount) && isPositiveFinite(anchor.quantityPerUnit)) {
        if (price.currency.type === 'world') {
          const target = nodes.get(price.currency.currencyId)
          if (!target || price.currency.currencyId === currency.id) continue
          const weight = anchor.quantityPerUnit * price.amount
          if (!isPositiveFinite(weight)) continue
          const itemLabel = anchor.unit ? `${anchor.name}（${anchor.unit}）` : anchor.name
          addBoth(
            currency.id,
            price.currency.currencyId,
            weight,
            'item',
            1,
            Boolean(anchor.primary),
            [currency.title, itemLabel, target.label],
            `1 ${currency.title} = ${formatRate(anchor.quantityPerUnit)} ${itemLabel} × ${formatRate(price.amount)} ${target.label} = ${formatRate(weight)} ${target.label}`,
            [target.label, itemLabel, currency.title],
            `1 ${target.label} = ${formatRate(1 / weight)} ${currency.title}`
          )
        } else if (price.currency.type === 'real') {
          const code = price.currency.code
          const nodeId = realNodeId(code)
          if (!nodes.has(nodeId)) nodes.set(nodeId, { id: nodeId, label: code, kind: 'real' })
          const weight = anchor.quantityPerUnit * price.amount
          if (!isPositiveFinite(weight)) continue
          const itemLabel = anchor.unit ? `${anchor.name}（${anchor.unit}）` : anchor.name
          addBoth(
            currency.id,
            nodeId,
            weight,
            'real',
            3,
            Boolean(anchor.primary),
            [currency.title, itemLabel, code],
            `1 ${currency.title} = ${formatRate(anchor.quantityPerUnit)} ${itemLabel} × ${formatRate(price.amount)} ${code} = ${formatRate(weight)} ${code}`,
            [code, itemLabel, currency.title],
            `1 ${code} = ${formatRate(1 / weight)} ${currency.title}`
          )
        }
      }

      if (!price) {
        const key = anchor.targetEntryId
          ? `entry:${anchor.targetEntryId}`
          : `item:${normalizeKey(anchor.name)}|${normalizeKey(anchor.unit ?? '')}`
        const bucket = sharedGroups.get(key)
        if (bucket) bucket.push({ currency, anchor })
        else sharedGroups.set(key, [{ currency, anchor }])
      }
    }
  }

  for (const group of sharedGroups.values()) {
    if (group.length < 2) continue
    for (let i = 0; i < group.length; i += 1) {
      for (let j = i + 1; j < group.length; j += 1) {
        const left = group[i]!
        const right = group[j]!
        if (left.currency.id === right.currency.id) continue
        if (!isPositiveFinite(left.anchor.quantityPerUnit) || !isPositiveFinite(right.anchor.quantityPerUnit)) {
          continue
        }
        const ratio = left.anchor.quantityPerUnit / right.anchor.quantityPerUnit
        if (!isPositiveFinite(ratio)) continue
        const itemLabel = left.anchor.unit ? `${left.anchor.name}（${left.anchor.unit}）` : left.anchor.name
        const primary = Boolean(left.anchor.primary || right.anchor.primary)
        addBoth(
          left.currency.id,
          right.currency.id,
          ratio,
          'shared',
          2,
          primary,
          [left.currency.title, itemLabel, right.currency.title],
          `1 ${left.currency.title} = ${formatRate(left.anchor.quantityPerUnit)} ${itemLabel} = ${formatRate(ratio)} ${right.currency.title}`,
          [right.currency.title, itemLabel, left.currency.title],
          `1 ${right.currency.title} = ${formatRate(1 / ratio)} ${left.currency.title}`
        )
      }
    }
  }

  const adjacency = new Map<string, CurrencyGraphEdge[]>()
  for (const edge of edges) {
    const bucket = adjacency.get(edge.from)
    if (bucket) bucket.push(edge)
    else adjacency.set(edge.from, [edge])
  }
  return { nodes, edges, adjacency }
}

interface PathResult {
  rate: number
  cost: number
  source: CurrencyRateSource
  path: string[]
  formula: string
}

function edgeCost(edge: CurrencyGraphEdge): number {
  return edge.classLevel * 10000 + (edge.primary ? 0 : 1000) + 1 + edge.order * 1e-6
}

function sourceOfEdges(edges: CurrencyGraphEdge[]): CurrencyRateSource {
  if (edges.some((edge) => edge.kind === 'real')) return 'real'
  if (edges.every((edge) => edge.kind === 'shared')) return 'shared'
  if (edges.some((edge) => edge.kind === 'item')) return 'item'
  if (edges.some((edge) => edge.kind === 'anchor')) return 'anchor'
  return 'shared'
}

function findGraphPaths(graph: CurrencyGraph, fromNode: string, toNode: string): PathResult[] {
  if (fromNode === toNode) {
    return [{ rate: 1, cost: 0, source: 'identity', path: [graph.nodes.get(fromNode)?.label ?? fromNode], formula: '1 = 1' }]
  }
  if (!graph.nodes.has(fromNode) || !graph.nodes.has(toNode)) return []
  const results: PathResult[] = []
  const maxPaths = 128
  const maxDepth = Math.min(12, graph.nodes.size)
  const visited = new Set<string>([fromNode])
  const collectedEdges: CurrencyGraphEdge[] = []

  const walk = (current: string, logSum: number, cost: number): void => {
    if (results.length >= maxPaths) return
    if (collectedEdges.length >= maxDepth) return
    const outgoing = graph.adjacency.get(current) ?? []
    for (const edge of outgoing) {
      if (visited.has(edge.to)) continue
      const nextLog = logSum + Math.log(edge.rate)
      const nextCost = cost + edgeCost(edge)
      collectedEdges.push(edge)
      if (edge.to === toNode) {
        const rate = Math.exp(nextLog)
        if (isPositiveFinite(rate)) {
          const path: string[] = []
          for (const item of collectedEdges) {
            if (path.length === 0) path.push(...item.path)
            else path.push(...item.path.slice(1))
          }
          results.push({
            rate,
            cost: nextCost,
            source: sourceOfEdges(collectedEdges),
            path,
            formula: collectedEdges.map((item) => item.formula).join('；')
          })
        }
      } else {
        visited.add(edge.to)
        walk(edge.to, nextLog, nextCost)
        visited.delete(edge.to)
      }
      collectedEdges.pop()
      if (results.length >= maxPaths) return
    }
  }

  walk(fromNode, 0, 0)
  results.sort((a, b) => a.cost - b.cost)
  return results
}

function toResolution(
  from: string,
  to: string,
  _currencyMap: Map<string, Currency>,
  paths: PathResult[]
): RateResolution {
  if (paths.length === 0) {
    return {
      from,
      to,
      rate: null,
      source: null,
      path: [],
      formula: '',
      warnings: ['无法推导汇率：两种货币之间缺少可连通的锚定或自定义汇率']
    }
  }
  const best = paths[0]!
  const warnings: string[] = []
  const alternatives: RateAlternative[] = []
  for (const candidate of paths.slice(1)) {
    if (relDiff(candidate.rate, best.rate) > CUSTOM_RATE_EPSILON) {
      alternatives.push({
        rate: candidate.rate,
        source: candidate.source,
        path: candidate.path,
        formula: candidate.formula
      })
    }
  }
  if (alternatives.length > 0) {
    const alt = alternatives[0]!
    warnings.push(
      `存在多条换算路径且结果不一致：主路径 ${formatRate(best.rate)}（${best.path.join(' → ')}），备选 ${formatRate(alt.rate)}（${alt.path.join(' → ')}）`
    )
  }
  return {
    from,
    to,
    rate: best.rate,
    source: best.source,
    path: best.path,
    formula: best.formula,
    warnings,
    ...(alternatives.length > 0 ? { alternatives } : {})
  }
}

function graphLabelFallback(id: string): string {
  return id.startsWith('real:') ? id.slice(5) : id
}

function findCustomRate(currency: Currency, targetId: string): CurrencyRate | undefined {
  return currency.customRates.find((item) => item.targetCurrencyId === targetId && isPositiveFinite(item.rate))
}

/** 解析 from → to（均为世界货币）汇率；自定义汇率最高优先级。 */
export function resolveRate(currencies: Currency[], from: string, to: string): RateResolution {
  const live = currencies.filter((currency) => !currency.deletedAt)
  const map = new Map(live.map((currency) => [currency.id, currency]))
  const fromCurrency = map.get(from)
  const toCurrency = map.get(to)
  if (!fromCurrency || !toCurrency) {
    return {
      from,
      to,
      rate: null,
      source: null,
      path: [],
      formula: '',
      warnings: ['货币不存在或已删除']
    }
  }
  if (from === to) {
    return {
      from,
      to,
      rate: 1,
      source: 'identity',
      path: [fromCurrency.title],
      formula: '1 = 1',
      warnings: []
    }
  }

  const forwardCustom = findCustomRate(fromCurrency, to)
  const backwardCustom = findCustomRate(toCurrency, from)
  if (forwardCustom || backwardCustom) {
    const warnings: string[] = []
    let rate = 0
    let formula = ''
    if (forwardCustom) {
      rate = forwardCustom.rate
      formula = `1 ${fromCurrency.title} = ${formatRate(rate)} ${toCurrency.title}（自定义）`
    } else if (backwardCustom) {
      rate = 1 / backwardCustom.rate
      formula = `1 ${toCurrency.title} = ${formatRate(backwardCustom.rate)} ${fromCurrency.title}（自定义反向）`
    }
    if (forwardCustom && backwardCustom) {
      const implied = 1 / backwardCustom.rate
      if (relDiff(forwardCustom.rate, implied) > CUSTOM_RATE_EPSILON) {
        warnings.push(
          `双向自定义汇率冲突：${fromCurrency.title}→${toCurrency.title} 为 ${formatRate(forwardCustom.rate)}，反向换算为 ${formatRate(implied)}`
        )
      }
    }
    return {
      from,
      to,
      rate,
      source: 'custom',
      path: [fromCurrency.title, toCurrency.title],
      formula,
      warnings
    }
  }

  const graph = buildCurrencyGraph(live)
  const paths = findGraphPaths(graph, from, to)
  const resolution = toResolution(from, to, map, paths)
  return resolution
}

/** 换算为世界货币或现实货币；纯函数、不依赖网络。 */
export function convertCurrency(
  currencies: Currency[],
  amount: number,
  from: string,
  to: CurrencyTarget
): ConvertResult {
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0) {
    throw new Error('金额必须是 ≥ 0 的有限数字')
  }
  const live = currencies.filter((currency) => !currency.deletedAt)
  const map = new Map(live.map((currency) => [currency.id, currency]))
  const fromCurrency = map.get(from)
  if (!fromCurrency) {
    return {
      from,
      to: to.type === 'currency' ? to.id : to.code,
      amount,
      result: null,
      rate: null,
      source: null,
      path: [],
      formula: '',
      warnings: ['货币不存在或已删除']
    }
  }

  let resolution: RateResolution
  if (to.type === 'currency') {
    resolution = resolveRate(live, from, to.id)
  } else {
    const code = to.code.trim()
    const graph = buildCurrencyGraph(live)
    if (!graph.nodes.has(realNodeId(code))) {
      graph.nodes.set(realNodeId(code), { id: realNodeId(code), label: code, kind: 'real' })
    }
    const paths = findGraphPaths(graph, from, realNodeId(code))
    const base = toResolution(from, realNodeId(code), map, paths)
    resolution = { ...base, to: code, path: base.path.map((item) => (item === realNodeId(code) ? code : item)) }
  }

  const rate = resolution.rate
  const result = rate === null ? null : amount * rate
  const formula =
    rate === null
      ? resolution.formula
      : `${formatRate(amount)} × ${formatRate(rate)} = ${formatRate(result)}`
  return { ...resolution, amount, result, formula }
}

/** 所有世界货币两两换算表（不含自身到自身）。 */
export function currencyMatrix(currencies: Currency[]): CurrencyMatrixCell[] {
  const live = currencies.filter((currency) => !currency.deletedAt)
  const cells: CurrencyMatrixCell[] = []
  for (const from of live) {
    for (const to of live) {
      if (from.id === to.id) continue
      const resolution = resolveRate(live, from.id, to.id)
      cells.push({ ...resolution, fromTitle: from.title, toTitle: to.title })
    }
  }
  return cells
}

/** 查找双向自定义汇率互相矛盾（相对误差 > 1e-6）的货币对。 */
export function findCurrencyRateConflicts(currencies: Currency[]): CurrencyRateConflict[] {
  const live = currencies.filter((currency) => !currency.deletedAt)
  const conflicts: CurrencyRateConflict[] = []
  for (let i = 0; i < live.length; i += 1) {
    for (let j = i + 1; j < live.length; j += 1) {
      const a = live[i]!
      const b = live[j]!
      const ab = findCustomRate(a, b.id)
      const ba = findCustomRate(b, a.id)
      if (!ab || !ba) continue
      const implied = 1 / ba.rate
      if (relDiff(ab.rate, implied) > CUSTOM_RATE_EPSILON) {
        conflicts.push({
          a: a.id,
          b: b.id,
          aTitle: a.title,
          bTitle: b.title,
          rateAB: ab.rate,
          rateBA: ba.rate,
          message: `双向自定义汇率冲突：1 ${a.title} = ${formatRate(ab.rate)} ${b.title}，而 1 ${b.title} = ${formatRate(ba.rate)} ${a.title}`
        })
      }
    }
  }
  return conflicts
}

export interface AnchorIssueOptions {
  entries?: Array<{ id: string }>
}

/** 检查货币锚定与自定义汇率的非法/孤立问题，不修改数据。 */
export function findAnchorIssues(
  currencies: Currency[],
  options: AnchorIssueOptions = {}
): CurrencyAnchorIssue[] {
  const live = currencies.filter((currency) => !currency.deletedAt)
  const ids = new Set(live.map((currency) => currency.id))
  const entryIds = options.entries ? new Set(options.entries.map((entry) => entry.id)) : null
  const issues: CurrencyAnchorIssue[] = []

  for (const currency of live) {
    const primaries = currency.anchors.filter((anchor) => anchor.primary).length
    if (primaries > 1) {
      issues.push({
        currencyId: currency.id,
        code: 'multiple-primary',
        message: `「${currency.title}」设置了 ${primaries} 个主锚定，仅第一个生效`,
        severity: 'warning'
      })
    }
    for (const anchor of currency.anchors) {
      if (anchor.type === 'currency') {
        if (anchor.targetCurrencyId === currency.id) {
          issues.push({
            currencyId: currency.id,
            anchorId: anchor.id,
            code: 'self-anchor',
            message: `「${currency.title}」的锚定目标不能是自身`,
            severity: 'error'
          })
        } else if (!ids.has(anchor.targetCurrencyId)) {
          issues.push({
            currencyId: currency.id,
            anchorId: anchor.id,
            code: 'missing-currency',
            message: `「${currency.title}」锚定的货币不存在：${anchor.targetCurrencyId}`,
            severity: 'error'
          })
        }
        if (!isPositiveFinite(anchor.rate)) {
          issues.push({
            currencyId: currency.id,
            anchorId: anchor.id,
            code: 'invalid-rate',
            message: `「${currency.title}」的直接锚定汇率必须是有限正数`,
            severity: 'error'
          })
        }
      } else {
        if (!anchor.name.trim()) {
          issues.push({
            currencyId: currency.id,
            anchorId: anchor.id,
            code: 'missing-name',
            message: `「${currency.title}」的物品锚定缺少锚定物名称`,
            severity: 'error'
          })
        }
        if (!isPositiveFinite(anchor.quantityPerUnit)) {
          issues.push({
            currencyId: currency.id,
            anchorId: anchor.id,
            code: 'invalid-quantity',
            message: `「${currency.title}」的购买力 quantityPerUnit 必须是有限正数`,
            severity: 'error'
          })
        }
        if (anchor.targetEntryId && entryIds && !entryIds.has(anchor.targetEntryId)) {
          issues.push({
            currencyId: currency.id,
            anchorId: anchor.id,
            code: 'missing-entry',
            message: `「${currency.title}」锚定物关联的条目不存在：${anchor.targetEntryId}`,
            severity: 'warning'
          })
        }
        if (anchor.price) {
          if (!isPositiveFinite(anchor.price.amount)) {
            issues.push({
              currencyId: currency.id,
              anchorId: anchor.id,
              code: 'invalid-price',
              message: `「${currency.title}」的锚定物价格必须是有限正数`,
              severity: 'error'
            })
          }
          if (anchor.price.currency.type === 'world') {
            if (anchor.price.currency.currencyId === currency.id) {
              issues.push({
                currencyId: currency.id,
                anchorId: anchor.id,
                code: 'self-price-currency',
                message: `「${currency.title}」的锚定物价格不能以本币计价（可用购买力倒数表达）`,
                severity: 'error'
              })
            } else if (!ids.has(anchor.price.currency.currencyId)) {
              issues.push({
                currencyId: currency.id,
                anchorId: anchor.id,
                code: 'missing-price-currency',
                message: `「${currency.title}」的锚定物价格货币不存在：${anchor.price.currency.currencyId}`,
                severity: 'error'
              })
            }
          } else if (!anchor.price.currency.code.trim()) {
            issues.push({
              currencyId: currency.id,
              anchorId: anchor.id,
              code: 'invalid-real-code',
              message: `「${currency.title}」的现实货币代码不能为空`,
              severity: 'error'
            })
          }
        }
      }
    }

    const seenTargets = new Set<string>()
    for (const rate of currency.customRates) {
      if (rate.targetCurrencyId === currency.id) {
        issues.push({
          currencyId: currency.id,
          anchorId: rate.id,
          code: 'self-rate',
          message: `「${currency.title}」的自定义汇率目标不能是自身`,
          severity: 'error'
        })
      } else if (!ids.has(rate.targetCurrencyId)) {
        issues.push({
          currencyId: currency.id,
          anchorId: rate.id,
          code: 'missing-custom-target',
          message: `「${currency.title}」的自定义汇率目标货币不存在：${rate.targetCurrencyId}`,
          severity: 'error'
        })
      }
      if (!isPositiveFinite(rate.rate)) {
        issues.push({
          currencyId: currency.id,
          anchorId: rate.id,
          code: 'invalid-rate',
          message: `「${currency.title}」的自定义汇率必须是有限正数`,
          severity: 'error'
        })
      }
      if (seenTargets.has(rate.targetCurrencyId)) {
        issues.push({
          currencyId: currency.id,
          anchorId: rate.id,
          code: 'duplicate-rate',
          message: `「${currency.title}」对同一目标货币填写了多条自定义汇率`,
          severity: 'warning'
        })
      }
      seenTargets.add(rate.targetCurrencyId)
    }
  }

  for (const conflict of findCurrencyRateConflicts(live)) {
    issues.push({
      currencyId: conflict.a,
      code: 'rate-conflict',
      message: conflict.message,
      severity: 'warning'
    })
  }
  return issues
}

/** 校验单条锚定/自定义汇率录入（表单用）。 */
export function validateAnchorInput(anchor: CurrencyAnchor, currencyId?: string): string[] {
  const errors: string[] = []
  if (anchor.type === 'currency') {
    if (!anchor.targetCurrencyId) errors.push('请选择目标货币')
    if (currencyId && anchor.targetCurrencyId === currencyId) errors.push('不能锚定自身')
    if (!isPositiveFinite(anchor.rate)) errors.push('汇率必须是大于 0 的有限数字')
  } else {
    if (!anchor.name.trim()) errors.push('锚定物名称不能为空')
    if (!isPositiveFinite(anchor.quantityPerUnit)) errors.push('购买力必须是大于 0 的有限数字')
    if (anchor.price) {
      if (!isPositiveFinite(anchor.price.amount)) errors.push('锚定物价格必须是大于 0 的有限数字')
      if (anchor.price.currency.type === 'world' && anchor.price.currency.currencyId === currencyId) {
        errors.push('价格货币不能是本币')
      }
    }
  }
  return errors
}
