import { describe, expect, it } from 'vitest'
import { createChartEntry, createChartTemplate } from '../src/model/factories'
import { defaultChartDimensions } from '../src/model/defaults'
import {
  appendBinding,
  bindingCreatable,
  normalizeChartValues,
  radarGeometry,
  removeBinding,
  resolveChartDimensions,
  usageOfTemplate,
  validateChartValues
} from '../src/services/charts'

describe('五维图（N 维雷达图）', () => {
  it('支持 3/5/6 维与各维度不同满分归一化', () => {
    for (const count of [3, 5, 6]) {
      const dims = defaultChartDimensions(count)
      const values: Record<string, number> = {}
      dims.forEach((dim, index) => {
        dim.max = 10 + index * 5
        values[dim.id] = dim.max
      })
      const geometry = radarGeometry(dims, values, 240, 32)
      expect(geometry.axes).toHaveLength(count)
      expect(geometry.grid).toHaveLength(5)
      for (const axis of geometry.axes) {
        expect(axis.normalized).toBeCloseTo(1, 6)
        expect(Math.hypot(axis.x - geometry.center.x, axis.y - geometry.center.y)).toBeCloseTo(geometry.radius, 4)
      }
      expect(geometry.dataPath.startsWith('M')).toBe(true)
    }
  })

  it('超满分按满分封顶绘制且不静默修改存储值', () => {
    const dims = defaultChartDimensions(5)
    const values: Record<string, number> = { [dims[0]!.id]: 99, [dims[1]!.id]: 5 }
    const validation = validateChartValues(dims, values)
    expect(validation.ok).toBe(true)
    expect(validation.overMax).toHaveLength(1)
    expect(validation.overMax[0]!.value).toBe(99)
    expect(values[dims[0]!.id]).toBe(99)
    const normalized = normalizeChartValues(dims, values)
    expect(normalized[dims[0]!.id]).toBe(dims[0]!.max)
    expect(normalized[dims[1]!.id]).toBe(5)
    expect(validateChartValues(dims, { [dims[0]!.id]: -1 }).ok).toBe(false)
  })

  it('模板变更实时传播，删除模板后用内联快照兜底', () => {
    const template = createChartTemplate({ title: '战斗五维' })
    const chart = createChartEntry({
      title: '角色图',
      templateId: template.id,
      dimensions: template.dimensions,
      values: { dim_1: 3 }
    })
    const changed = {
      ...template,
      dimensions: [
        ...template.dimensions,
        { id: 'dim_extra', label: '意志', max: 20, order: 9 }
      ]
    }
    const resolved = resolveChartDimensions(chart, changed)
    expect(resolved.map((d) => d.id)).toContain('dim_extra')
    expect(resolved).toHaveLength(6)
    const fallback = resolveChartDimensions(chart, { ...template, deletedAt: '2026-01-02T00:00:00.000Z' })
    expect(fallback).toHaveLength(5)
    expect(fallback.map((d) => d.id)).not.toContain('dim_extra')
  })

  it('空数据与单维度退化不产生 NaN', () => {
    const empty = radarGeometry([], {}, 200, 20)
    expect(empty.axes).toHaveLength(0)
    expect(empty.dataPath).toBe('')
    const single = radarGeometry([{ id: 'd1', label: '唯一', max: 5, order: 0 }], { d1: 2 })
    expect(Number.isFinite(single.dataPoints[0]!.x)).toBe(true)
    expect(Number.isFinite(single.dataPoints[0]!.y)).toBe(true)
  })

  it('模板使用量统计与绑定唯一性', () => {
    const template = createChartTemplate({ title: '性格六维' })
    const target = { kind: 'character' as const, id: 'chr_abcdefghij' }
    const chart = createChartEntry({ title: '艾琳', templateId: template.id, target })
    expect(bindingCreatable([], target, template.id)).toBe(true)
    const list = appendBinding([], chart)
    expect(bindingCreatable(list, target, template.id)).toBe(false)
    expect(() => appendBinding(list, createChartEntry({ templateId: template.id, target }))).toThrow()
    expect(usageOfTemplate(list, template.id)).toBe(1)
    const removed = removeBinding(list, chart.id, '2026-02-01T00:00:00.000Z')
    expect(usageOfTemplate(removed, template.id)).toBe(0)
    expect(bindingCreatable(removed, target, template.id)).toBe(true)
  })
})
