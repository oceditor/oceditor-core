import { describe, expect, it } from 'vitest'
import { MapSchema, type MapDoc } from '../src/schema'
import { createMap } from '../src/model/factories'
import { diffEntity } from '../src/services/history'
import { generateHeightField, renderTerrainRGBA, terrainPixelSize } from '../src/terrain/generate'
import { createTerrain, normalizeTerrain, resolvePalette, terrainSignature } from '../src/terrain/params'
import type { Terrain } from '../src/schema'

const BASE: Terrain = normalizeTerrain({ seed: 42 })

describe('地形生成', () => {
  it('相同参数生成的高度场完全一致', () => {
    const a = generateHeightField(BASE, 64, 36)
    const b = generateHeightField(BASE, 64, 36)
    expect(Array.from(a)).toEqual(Array.from(b))
  })

  it('相同参数生成的像素完全一致', () => {
    const a = renderTerrainRGBA(BASE, 48, 27)
    const b = renderTerrainRGBA(BASE, 48, 27)
    expect(a.length).toBe(48 * 27 * 4)
    expect(Array.from(a)).toEqual(Array.from(b))
  })

  it('高度值始终在 0..1 之间', () => {
    const field = generateHeightField(BASE, 64, 36)
    for (const value of field) {
      expect(value).toBeGreaterThanOrEqual(0)
      expect(value).toBeLessThanOrEqual(1)
    }
  })

  it('RGBA 的 alpha 全部不透明', () => {
    const rgba = renderTerrainRGBA(BASE, 48, 27)
    for (let i = 3; i < rgba.length; i += 4) {
      expect(rgba[i]).toBe(255)
    }
  })

  it('不同种子得到不同地形', () => {
    const a = generateHeightField(normalizeTerrain({ ...BASE, seed: 1 }), 64, 36)
    const b = generateHeightField(normalizeTerrain({ ...BASE, seed: 2 }), 64, 36)
    expect(Array.from(a)).not.toEqual(Array.from(b))
  })

  it('影响画面的参数都会改变缓存签名', () => {
    const base = terrainSignature(BASE)
    expect(terrainSignature({ ...BASE, seed: 43 })).not.toBe(base)
    expect(terrainSignature({ ...BASE, waterLevel: 0.5 })).not.toBe(base)
    expect(terrainSignature({ ...BASE, ridge: 0.6 })).not.toBe(base)
    expect(terrainSignature({ ...BASE, lightAngle: 90 })).not.toBe(base)
    expect(terrainSignature({ ...BASE, palette: 'arid' })).not.toBe(base)
  })

  it('未知配色回退到默认配色', () => {
    const palette = resolvePalette('temperate')
    expect(Object.keys(palette).sort()).toEqual(['highland', 'lowland', 'peak', 'shore', 'water'])
    expect(resolvePalette('unknown')).toEqual(palette)
  })

  it('按长边换算像素尺寸并保持宽高比', () => {
    expect(terrainPixelSize(1600, 900, 512)).toEqual({ width: 512, height: 288 })
    expect(terrainPixelSize(900, 1600, 512)).toEqual({ width: 288, height: 512 })
    expect(terrainPixelSize(100, 100, 512)).toEqual({ width: 100, height: 100 })
  })
})

describe('地形数据兼容', () => {
  const legacyMap = {
    id: 'map_legacy01',
    name: '旧地图',
    imageAssetId: 'ast_image01',
    width: 1600,
    height: 900,
    markers: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    revision: 1
  }

  it('旧地图（无 terrain）仍然可以通过 schema 校验', () => {
    const parsed = MapSchema.safeParse(legacyMap)
    expect(parsed.success).toBe(true)
    expect(parsed.success && parsed.data.terrain).toBeUndefined()
  })

  it('新建地图默认带程序化地形', () => {
    const map = createMap()
    expect(map.terrain?.algorithm).toBe('fbm-v1')
    expect(map.imageAssetId).toBeUndefined()
  })

  it('可以显式创建不带地形的地图', () => {
    const map = createMap({ terrain: null })
    expect(map.terrain).toBeUndefined()
  })

  it('地形变化会进入历史 diff', () => {
    const before: MapDoc = { ...createMap({ terrain: { seed: 1 } }) }
    const after: MapDoc = {
      ...before,
      terrain: normalizeTerrain({ ...createTerrain({ seed: 1 }), seed: 2 })
    }
    const record = diffEntity('map', before, after)
    expect(record?.action).toBe('modified')
    expect(record?.fields?.some((field) => field.path === 'terrain')).toBe(true)
  })
})
