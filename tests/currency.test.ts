import { describe, expect, it } from 'vitest'
import type { Currency } from '../src/schema'
import { createCurrency } from '../src/model/factories'
import {
  convertCurrency,
  currencyMatrix,
  findAnchorIssues,
  findCurrencyRateConflicts,
  formatRate,
  resolveRate
} from '../src/services/currency'

const T = '2026-01-01T00:00:00.000Z'
function cur(id: string, title: string, patch: Partial<Currency> = {}): Currency {
  return {
    ...createCurrency({ title }),
    id: `cur_${id}`,
    createdAt: T,
    updatedAt: T,
    ...patch
  }
}

function sampleCurrencies() {
  const gold = cur('gold', '金币', {
    anchors: [
      { id: 'anc_1', type: 'currency', targetCurrencyId: 'cur_silver', rate: 20, primary: true }
    ]
  })
  const silver = cur('silver', '银币', {
    anchors: [{ id: 'anc_2', type: 'currency', targetCurrencyId: 'cur_copper', rate: 10, primary: true }]
  })
  const copper = cur('copper', '铜币')
  return [gold, silver, copper]
}

describe('货币汇率与换算', () => {
  it('直接锚定链式换算 1 金币 = 200 铜币，反向一致', () => {
    const list = sampleCurrencies()
    const forward = resolveRate(list, 'cur_gold', 'cur_copper')
    expect(forward.rate).toBeCloseTo(200, 6)
    expect(forward.source).toBe('anchor')
    expect(forward.path).toEqual(['金币', '银币', '铜币'])
    const backward = resolveRate(list, 'cur_copper', 'cur_gold')
    expect(backward.rate).toBeCloseTo(1 / 200, 8)
    const converted = convertCurrency(list, 3, 'cur_gold', { type: 'currency', id: 'cur_copper' })
    expect(converted.result).toBeCloseTo(600, 6)
    expect(resolveRate(list, 'cur_gold', 'cur_gold').rate).toBe(1)
  })

  it('自定义汇率覆盖推导结果，删除后恢复', () => {
    const [gold] = sampleCurrencies()
    const list = sampleCurrencies().map((currency) =>
      currency.id === 'cur_gold'
        ? {
            ...currency,
            customRates: [{ id: 'rate_1', targetCurrencyId: 'cur_copper', rate: 150 }]
          }
        : currency
    )
    const custom = resolveRate(list, 'cur_gold', 'cur_copper')
    expect(custom.rate).toBeCloseTo(150, 8)
    expect(custom.source).toBe('custom')
    // 反向自动取倒数
    expect(resolveRate(list, 'cur_copper', 'cur_gold').rate).toBeCloseTo(1 / 150, 8)
    // 删除自定义后恢复锚定推导
    const restored = list.map((currency) => (currency.id === 'cur_gold' ? { ...currency, customRates: [] } : currency))
    expect(resolveRate(restored, 'cur_gold', 'cur_copper').rate).toBeCloseTo(200, 6)
    expect(gold!.customRates).toHaveLength(0)
  })

  it('双向自定义汇率冲突给出警告且不丢任一侧', () => {
    const list = sampleCurrencies().map((currency) => {
      if (currency.id === 'cur_gold') {
        return { ...currency, customRates: [{ id: 'rate_1', targetCurrencyId: 'cur_copper', rate: 150 }] }
      }
      if (currency.id === 'cur_copper') {
        return { ...currency, customRates: [{ id: 'rate_2', targetCurrencyId: 'cur_gold', rate: 0.005 }] }
      }
      return currency
    })
    const conflicts = findCurrencyRateConflicts(list)
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0]!.a).toBe('cur_gold')
    const resolution = resolveRate(list, 'cur_gold', 'cur_copper')
    expect(resolution.rate).toBeCloseTo(150, 8)
    expect(resolution.warnings.join('')).toContain('冲突')
    // 反方向同样取查询方向来源侧（铜币→金币）的自定义汇率
    const reverse = resolveRate(list, 'cur_copper', 'cur_gold')
    expect(reverse.rate).toBeCloseTo(0.005, 8)
    expect(reverse.warnings.join('')).toContain('冲突')
  })

  it('物品锚定 + 现实货币价格推导 1 金币 = 30 CNY', () => {
    const gold = cur('gold', '金币', {
      anchors: [
        {
          id: 'anc_rice',
          type: 'item',
          name: '大米',
          unit: '斤',
          quantityPerUnit: 10,
          price: { amount: 3, currency: { type: 'real', code: 'CNY' } },
          primary: true
        }
      ]
    })
    const list = [gold]
    const res = convertCurrency(list, 2, 'cur_gold', { type: 'real', code: 'CNY' })
    expect(res.rate).toBeCloseTo(30, 6)
    expect(res.result).toBeCloseTo(60, 6)
    expect(res.path.join(' → ')).toContain('大米')
    expect(res.source).toBe('real')
  })

  it('共享锚定物互转与物品价格锚定到另一世界货币', () => {
    const gold = cur('gold', '金币', {
      anchors: [{ id: 'a1', type: 'item', name: '大米', unit: '斤', quantityPerUnit: 10, primary: true }]
    })
    const silver = cur('silver', '银币', {
      anchors: [{ id: 'a2', type: 'item', name: '大米', unit: '斤', quantityPerUnit: 20, primary: true }]
    })
    const shared = resolveRate([gold, silver], 'cur_gold', 'cur_silver')
    expect(shared.rate).toBeCloseTo(0.5, 6)
    expect(shared.source).toBe('shared')

    const goldPriced = cur('gold2', '金元', {
      anchors: [
        {
          id: 'a3',
          type: 'item',
          name: '大米',
          unit: '斤',
          quantityPerUnit: 10,
          price: { amount: 2, currency: { type: 'world', currencyId: 'cur_silver' } }
        }
      ]
    })
    const priced = resolveRate([goldPriced, silver], 'cur_gold2', 'cur_silver')
    expect(priced.rate).toBeCloseTo(20, 6)
    expect(priced.source).toBe('item')
  })

  it('货币换算表与格式化', () => {
    const list = sampleCurrencies()
    const matrix = currencyMatrix(list)
    expect(matrix).toHaveLength(6)
    const cell = matrix.find((item) => item.from === 'cur_gold' && item.to === 'cur_copper')!
    expect(cell.rate).toBeCloseTo(200, 6)
    expect(formatRate(200)).toBe('200')
    expect(formatRate(null)).toBe('—')
  })

  it('校验非法锚定与自定义汇率', () => {
    const bad = cur('bad', '坏币', {
      anchors: [
        { id: 'a1', type: 'currency', targetCurrencyId: 'cur_bad', rate: 1 },
        { id: 'a2', type: 'currency', targetCurrencyId: 'cur_none', rate: 1 },
        {
          id: 'a3',
          type: 'item',
          name: '',
          quantityPerUnit: 0,
          price: { amount: 1, currency: { type: 'world', currencyId: 'cur_bad' } }
        }
      ],
      customRates: [
        { id: 'r1', targetCurrencyId: 'cur_bad', rate: 0 },
        { id: 'r2', targetCurrencyId: 'cur_none', rate: 2 },
        { id: 'r3', targetCurrencyId: 'cur_none', rate: 3 }
      ]
    })
    const issues = findAnchorIssues([bad])
    const codes = issues.map((item) => item.code)
    expect(codes).toEqual(
      expect.arrayContaining(['self-anchor', 'missing-currency', 'self-rate', 'missing-custom-target', 'duplicate-rate'])
    )
  })
})
