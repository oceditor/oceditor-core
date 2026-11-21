import type { Terrain } from '../schema/map'
import { createNoiseSource, fbm2D, ridged2D } from './noise'
import { normalizeTerrain, resolvePalette, type Rgb, type TerrainPalette } from './params'

/** 光影强度基准，让不同分辨率下观感接近。 */
const SHADE_REFERENCE_EDGE = 512
const SHADE_GAIN = 16

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value
}

/** 按长边换算出渲染像素尺寸，保持地图宽高比。 */
export function terrainPixelSize(
  width: number,
  height: number,
  longEdge: number
): { width: number; height: number } {
  const safeWidth = Math.max(1, Math.round(width))
  const safeHeight = Math.max(1, Math.round(height))
  const longest = Math.max(safeWidth, safeHeight)
  const target = Math.max(16, Math.floor(longEdge))
  const factor = Math.min(1, target / longest)
  return {
    width: Math.max(1, Math.round(safeWidth * factor)),
    height: Math.max(1, Math.round(safeHeight * factor))
  }
}

/** 生成 0..1 的高度场，索引为 y * width + x。 */
export function generateHeightField(
  terrain: Terrain,
  pixelWidth: number,
  pixelHeight: number
): Float32Array {
  const params = normalizeTerrain(terrain)
  const width = Math.max(1, Math.floor(pixelWidth))
  const height = Math.max(1, Math.floor(pixelHeight))
  const noise = createNoiseSource(params.seed)
  const aspect = width / height
  const field = new Float32Array(width * height)
  for (let y = 0; y < height; y += 1) {
    const ny = (y + 0.5) / height - 0.5
    for (let x = 0; x < width; x += 1) {
      const nx = ((x + 0.5) / width - 0.5) * aspect
      const sx = nx * params.scale
      const sy = ny * params.scale
      const base = fbm2D(noise, sx, sy, params.octaves, params.persistence, params.lacunarity)
      const value =
        params.ridge > 0
          ? base * (1 - params.ridge) +
            ridged2D(noise, sx, sy, params.octaves, params.persistence, params.lacunarity) * params.ridge
          : base
      field[y * width + x] = clamp01(value)
    }
  }
  return field
}

function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return {
    r: a.r + (b.r - a.r) * t,
    g: a.g + (b.g - a.g) * t,
    b: a.b + (b.b - a.b) * t
  }
}

function scaleRgb(color: Rgb, factor: number): Rgb {
  return { r: color.r * factor, g: color.g * factor, b: color.b * factor }
}

function colorForHeight(height: number, palette: TerrainPalette, waterLevel: number): Rgb {
  if (height < waterLevel) {
    const depth = waterLevel <= 0 ? 1 : clamp01(height / waterLevel)
    return mix(scaleRgb(palette.water, 0.62), palette.water, depth)
  }
  const span = Math.max(1e-6, 1 - waterLevel)
  const t = clamp01((height - waterLevel) / span)
  if (t < 0.06) return mix(palette.shore, palette.lowland, t / 0.06)
  if (t < 0.5) return mix(palette.lowland, palette.highland, (t - 0.06) / 0.44)
  return mix(palette.highland, palette.peak, (t - 0.5) / 0.5)
}

function buildPaletteLut(terrain: Terrain): Uint8Array {
  const palette = resolvePalette(terrain.palette)
  const lut = new Uint8Array(256 * 3)
  for (let i = 0; i < 256; i += 1) {
    const rgb = colorForHeight(i / 255, palette, terrain.waterLevel)
    lut[i * 3] = Math.round(rgb.r)
    lut[i * 3 + 1] = Math.round(rgb.g)
    lut[i * 3 + 2] = Math.round(rgb.b)
  }
  return lut
}

/** 生成 RGBA 像素；长度为 pixelWidth * pixelHeight * 4，alpha 恒为 255。 */
export function renderTerrainRGBA(
  terrain: Terrain,
  pixelWidth: number,
  pixelHeight: number
): Uint8ClampedArray {
  const params = normalizeTerrain(terrain)
  const width = Math.max(1, Math.floor(pixelWidth))
  const height = Math.max(1, Math.floor(pixelHeight))
  const field = generateHeightField(params, width, height)
  const lut = buildPaletteLut(params)
  const rgba = new Uint8ClampedArray(width * height * 4)
  const angle = (params.lightAngle * Math.PI) / 180
  const lightX = Math.cos(angle)
  const lightY = Math.sin(angle)
  const relief = width / SHADE_REFERENCE_EDGE

  for (let y = 0; y < height; y += 1) {
    const row = y * width
    const rowUp = (y > 0 ? y - 1 : y) * width
    const rowDown = (y < height - 1 ? y + 1 : y) * width
    for (let x = 0; x < width; x += 1) {
      const value = field[row + x]!
      const left = field[row + (x > 0 ? x - 1 : x)]!
      const right = field[row + (x < width - 1 ? x + 1 : x)]!
      const up = field[rowUp + x]!
      const down = field[rowDown + x]!
      const gradientX = (right - left) * relief
      const gradientY = (down - up) * relief
      const lit = (gradientX * lightX + gradientY * lightY) * SHADE_GAIN * params.lightStrength
      const isWater = value < params.waterLevel
      const shade = clamp01(0.5 + lit * (isWater ? 0.35 : 1))
      const shade8 = Math.round(shade * 255)
      const index = Math.min(255, Math.max(0, Math.round(value * 255))) * 3
      const offset = (row + x) * 4
      rgba[offset] = (lut[index]! * shade8) / 255
      rgba[offset + 1] = (lut[index + 1]! * shade8) / 255
      rgba[offset + 2] = (lut[index + 2]! * shade8) / 255
      rgba[offset + 3] = 255
    }
  }
  return rgba
}
