import type { Terrain } from '../schema/map'

/** 当前支持的地形生成算法标识。 */
export const TERRAIN_ALGORITHM = 'fbm-v1'

export interface Rgb {
  r: number
  g: number
  b: number
}

export interface TerrainPalette {
  water: Rgb
  shore: Rgb
  lowland: Rgb
  highland: Rgb
  peak: Rgb
}

export const TERRAIN_PALETTES: Record<string, TerrainPalette> = {
  temperate: {
    water: { r: 45, g: 88, b: 122 },
    shore: { r: 214, g: 199, b: 160 },
    lowland: { r: 111, g: 148, b: 92 },
    highland: { r: 140, g: 122, b: 92 },
    peak: { r: 232, g: 230, b: 226 }
  },
  arid: {
    water: { r: 47, g: 111, b: 126 },
    shore: { r: 224, g: 201, b: 138 },
    lowland: { r: 194, g: 163, b: 92 },
    highland: { r: 154, g: 107, b: 66 },
    peak: { r: 240, g: 227, b: 204 }
  },
  arctic: {
    water: { r: 44, g: 79, b: 107 },
    shore: { r: 207, g: 230, b: 239 },
    lowland: { r: 219, g: 233, b: 238 },
    highland: { r: 169, g: 194, b: 207 },
    peak: { r: 255, g: 255, b: 255 }
  },
  volcanic: {
    water: { r: 59, g: 31, b: 34 },
    shore: { r: 74, g: 58, b: 51 },
    lowland: { r: 91, g: 74, b: 63 },
    highland: { r: 58, g: 47, b: 43 },
    peak: { r: 194, g: 88, b: 45 }
  }
}

export const TERRAIN_PALETTE_LABELS: Record<string, string> = {
  temperate: '温带',
  arid: '干旱',
  arctic: '极地',
  volcanic: '火山'
}

export const DEFAULT_TERRAIN: Terrain = {
  algorithm: TERRAIN_ALGORITHM,
  seed: 0,
  scale: 4,
  octaves: 5,
  persistence: 0.5,
  lacunarity: 2,
  waterLevel: 0.38,
  ridge: 0.35,
  lightAngle: 315,
  lightStrength: 0.55,
  palette: 'temperate'
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function numberOr(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return clamp(value, min, max)
}

export function randomSeed(): number {
  return Math.floor(Math.random() * 0x100000000) >>> 0
}

/** 补齐缺省参数并裁剪到 schema 允许的范围。 */
export function normalizeTerrain(input?: Partial<Terrain> | null): Terrain {
  const source = input ?? {}
  return {
    algorithm:
      typeof source.algorithm === 'string' && source.algorithm ? source.algorithm : DEFAULT_TERRAIN.algorithm,
    seed: Math.floor(numberOr(source.seed, DEFAULT_TERRAIN.seed, 0, 0xffffffff)) >>> 0,
    scale: numberOr(source.scale, DEFAULT_TERRAIN.scale, 0.5, 16),
    octaves: Math.round(numberOr(source.octaves, DEFAULT_TERRAIN.octaves, 1, 8)),
    persistence: numberOr(source.persistence, DEFAULT_TERRAIN.persistence, 0, 1),
    lacunarity: numberOr(source.lacunarity, DEFAULT_TERRAIN.lacunarity, 1, 4),
    waterLevel: numberOr(source.waterLevel, DEFAULT_TERRAIN.waterLevel, 0, 1),
    ridge: numberOr(source.ridge, DEFAULT_TERRAIN.ridge, 0, 1),
    lightAngle: numberOr(source.lightAngle, DEFAULT_TERRAIN.lightAngle, 0, 360),
    lightStrength: numberOr(source.lightStrength, DEFAULT_TERRAIN.lightStrength, 0, 1),
    palette:
      typeof source.palette === 'string' && source.palette ? source.palette : DEFAULT_TERRAIN.palette
  }
}

/** 创建地形参数；未指定种子时随机生成，写入工程后即可复现。 */
export function createTerrain(input?: Partial<Terrain> | null): Terrain {
  return normalizeTerrain({ ...DEFAULT_TERRAIN, seed: randomSeed(), ...(input ?? {}) })
}

export function resolvePalette(id: string): TerrainPalette {
  return TERRAIN_PALETTES[id] ?? (TERRAIN_PALETTES.temperate as TerrainPalette)
}

/** 渲染缓存键：任一参数变化都会得到不同签名。 */
export function terrainSignature(terrain: Terrain): string {
  const t = normalizeTerrain(terrain)
  return [
    t.algorithm,
    t.seed,
    t.scale,
    t.octaves,
    t.persistence,
    t.lacunarity,
    t.waterLevel,
    t.ridge,
    t.lightAngle,
    t.lightStrength,
    t.palette
  ].join('|')
}

function trimNumber(value: number): string {
  return String(Math.round(value * 100) / 100)
}

/** 历史记录中展示的地形摘要，覆盖全部影响画面的参数。 */
export function terrainSummary(terrain?: Partial<Terrain> | null): string {
  if (!terrain) return '无'
  const t = normalizeTerrain(terrain)
  const palette = TERRAIN_PALETTE_LABELS[t.palette] ?? t.palette
  return [
    `种子 ${t.seed}`,
    `尺度 ${trimNumber(t.scale)}`,
    `细节 ${t.octaves}`,
    `持续度 ${trimNumber(t.persistence)}`,
    `频率倍率 ${trimNumber(t.lacunarity)}`,
    `水位 ${Math.round(t.waterLevel * 100)}%`,
    `山脊 ${Math.round(t.ridge * 100)}%`,
    `光照 ${Math.round(t.lightStrength * 100)}%/${Math.round(t.lightAngle)}°`,
    `配色 ${palette}`
  ].join(' · ')
}
