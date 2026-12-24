import type { ChartDimension, ChartEntry, ChartStyle, ChartTarget, ChartTemplate } from '../schema'
import { nowIso } from '../utils/id'

export interface ChartValueIssue {
  id: string
  label: string
  value: number
  max: number
}

export interface ChartValueValidation {
  ok: boolean
  errors: string[]
  invalid: ChartValueIssue[]
  overMax: ChartValueIssue[]
}

export interface RadarPoint {
  x: number
  y: number
}

export interface RadarAxis extends RadarPoint {
  id: string
  label: string
  max: number
  value: number
  normalized: number
  angle: number
  labelX: number
  labelY: number
  color?: string
}

export interface RadarGridRing {
  level: number
  ratio: number
  points: RadarPoint[]
  path: string
}

export interface RadarGeometry {
  size: number
  center: RadarPoint
  radius: number
  levels: number
  shape: 'polygon' | 'circle'
  dimensions: ChartDimension[]
  axes: RadarAxis[]
  grid: RadarGridRing[]
  dataPoints: RadarPoint[]
  dataPath: string
}

function sortedDimensions(dimensions: ChartDimension[]): ChartDimension[] {
  return [...dimensions].sort((a, b) => a.order - b.order)
}

/** 模板存在且未删除时实时使用模板维度；否则回退图表内联维度快照。 */
export function resolveChartDimensions(chart: ChartEntry, template?: ChartTemplate): ChartDimension[] {
  if (template && !template.deletedAt) return sortedDimensions(template.dimensions)
  return sortedDimensions(chart.dimensions)
}

export function validateChartValues(
  dimensions: ChartDimension[],
  values: Record<string, number>
): ChartValueValidation {
  const invalid: ChartValueIssue[] = []
  const overMax: ChartValueIssue[] = []
  const errors: string[] = []
  for (const dimension of dimensions) {
    const raw = values[dimension.id] ?? 0
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) {
      invalid.push({ id: dimension.id, label: dimension.label, value: raw, max: dimension.max })
      errors.push(`「${dimension.label}」分值必须是 ≥ 0 的有限数字`)
      continue
    }
    if (raw > dimension.max) {
      overMax.push({ id: dimension.id, label: dimension.label, value: raw, max: dimension.max })
    }
  }
  return { ok: invalid.length === 0, errors, invalid, overMax }
}

/** 归一化用于绘图：缺省 0，超出满分按满分封顶，不修改原始保存值。 */
export function normalizeChartValues(
  dimensions: ChartDimension[],
  values: Record<string, number>
): Record<string, number> {
  const result: Record<string, number> = {}
  for (const dimension of dimensions) {
    const raw = values[dimension.id] ?? 0
    const value = typeof raw === 'number' && Number.isFinite(raw) ? raw : 0
    result[dimension.id] = Math.max(0, Math.min(dimension.max, value))
  }
  return result
}

function pointsToPath(points: RadarPoint[]): string {
  if (points.length === 0) return ''
  return `${points.map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x.toFixed(2)} ${point.y.toFixed(2)}`).join(' ')} Z`
}

/** 纯几何计算：任意 N 维、各维度独立满分归一化，供 React 与 HTML 导出共用。 */
export function radarGeometry(
  dimensionsInput: ChartDimension[],
  values: Record<string, number>,
  size = 240,
  padding = 32,
  style?: ChartStyle
): RadarGeometry {
  const dimensions = sortedDimensions(dimensionsInput)
  const center = { x: size / 2, y: size / 2 }
  const radius = Math.max(0, size / 2 - padding)
  const levels = Math.max(1, Math.min(10, Math.floor(style?.levels ?? 5)))
  const shape: 'polygon' | 'circle' = style?.shape === 'circle' ? 'circle' : 'polygon'
  const count = dimensions.length

  if (count === 0) {
    return {
      size,
      center,
      radius,
      levels,
      shape,
      dimensions,
      axes: [],
      grid: [],
      dataPoints: [],
      dataPath: ''
    }
  }

  const normalizedMap = normalizeChartValues(dimensions, values)
  const angleOf = (index: number) => -Math.PI / 2 + (index * 2 * Math.PI) / count

  const axes: RadarAxis[] = dimensions.map((dimension, index) => {
    const angle = angleOf(index)
    const value = normalizedMap[dimension.id] ?? 0
    const normalized = dimension.max > 0 ? Math.max(0, Math.min(1, value / dimension.max)) : 0
    const labelRadius = radius + 16
    return {
      id: dimension.id,
      label: dimension.label,
      max: dimension.max,
      value,
      normalized,
      angle,
      x: center.x + Math.cos(angle) * radius * normalized,
      y: center.y + Math.sin(angle) * radius * normalized,
      labelX: center.x + Math.cos(angle) * labelRadius,
      labelY: center.y + Math.sin(angle) * labelRadius,
      ...(dimension.color ? { color: dimension.color } : {})
    }
  })

  const grid: RadarGridRing[] = []
  for (let level = 1; level <= levels; level += 1) {
    const ratio = level / levels
    const points: RadarPoint[] = dimensions.map((_, index) => {
      const angle = angleOf(index)
      return {
        x: center.x + Math.cos(angle) * radius * ratio,
        y: center.y + Math.sin(angle) * radius * ratio
      }
    })
    grid.push({ level, ratio, points, path: pointsToPath(points) })
  }

  const dataPoints: RadarPoint[] = axes.map((axis) => ({ x: axis.x, y: axis.y }))

  return {
    size,
    center,
    radius,
    levels,
    shape,
    dimensions,
    axes,
    grid,
    dataPoints,
    dataPath: pointsToPath(dataPoints)
  }
}

export function usageOfTemplate(charts: ChartEntry[], templateId: string): number {
  return charts.filter((chart) => !chart.deletedAt && chart.templateId === templateId).length
}

export function findActiveBinding(
  charts: ChartEntry[],
  target: ChartTarget,
  templateId: string
): ChartEntry | undefined {
  return charts.find(
    (chart) =>
      !chart.deletedAt &&
      chart.templateId === templateId &&
      chart.target?.kind === target.kind &&
      chart.target?.id === target.id
  )
}

/** 同一 (target, templateId) 只允许一个有效绑定。 */
export function bindingCreatable(
  charts: ChartEntry[],
  target: ChartTarget,
  templateId: string
): boolean {
  return !findActiveBinding(charts, target, templateId)
}

export function appendBinding(charts: ChartEntry[], entry: ChartEntry): ChartEntry[] {
  if (entry.target && entry.templateId && !bindingCreatable(charts, entry.target, entry.templateId)) {
    throw new Error('该实体已绑定此模板')
  }
  return [...charts, entry]
}

export function removeBinding(
  charts: ChartEntry[],
  chartId: string,
  at: string = nowIso()
): ChartEntry[] {
  return charts.map((chart) =>
    chart.id === chartId && !chart.deletedAt ? { ...chart, deletedAt: at, updatedAt: at } : chart
  )
}
