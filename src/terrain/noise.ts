/** 确定性噪声实现：同一 seed 与坐标在任何环境下输出一致。 */

export interface NoiseSource {
  /** 512 长度置换表，前 256 项为 0..255 的排列，后 256 项重复。 */
  readonly perm: Uint8Array
}

/** mulberry32：纯整数位运算的伪随机数发生器。 */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function createNoiseSource(seed: number): NoiseSource {
  const random = mulberry32(seed)
  const base = new Uint8Array(256)
  for (let i = 0; i < 256; i += 1) base[i] = i
  for (let i = 255; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1))
    const swap = base[i]!
    base[i] = base[j]!
    base[j] = swap
  }
  const perm = new Uint8Array(512)
  for (let i = 0; i < 512; i += 1) perm[i] = base[i & 255]!
  return { perm }
}

function smoothstep(t: number): number {
  return t * t * (3 - 2 * t)
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

function lattice(noise: NoiseSource, ix: number, iy: number): number {
  return noise.perm[(noise.perm[ix & 255]! + (iy & 255)) & 255]! / 255
}

/** 双线性插值的 value noise，返回 0..1。 */
export function valueNoise2D(noise: NoiseSource, x: number, y: number): number {
  const x0 = Math.floor(x)
  const y0 = Math.floor(y)
  const tx = smoothstep(x - x0)
  const ty = smoothstep(y - y0)
  const a = lattice(noise, x0, y0)
  const b = lattice(noise, x0 + 1, y0)
  const c = lattice(noise, x0, y0 + 1)
  const d = lattice(noise, x0 + 1, y0 + 1)
  return lerp(lerp(a, b, tx), lerp(c, d, tx), ty)
}

function octaveCount(octaves: number): number {
  return Math.max(1, Math.min(8, Math.round(octaves)))
}

/** 每层旋转约 0.6435 弧度（3-4-5 勾股数），打散网格状伪影。 */
const ROTATE_COS = 0.8
const ROTATE_SIN = 0.6

/** 标准 fBm，返回 0..1。 */
export function fbm2D(
  noise: NoiseSource,
  x: number,
  y: number,
  octaves: number,
  persistence: number,
  lacunarity: number
): number {
  const count = octaveCount(octaves)
  let frequency = 1
  let amplitude = 1
  let sum = 0
  let total = 0
  let cos = 1
  let sin = 0
  for (let i = 0; i < count; i += 1) {
    const rx = (x * cos - y * sin) * frequency
    const ry = (x * sin + y * cos) * frequency
    sum += valueNoise2D(noise, rx, ry) * amplitude
    total += amplitude
    frequency *= lacunarity
    amplitude *= persistence
    const nextCos = cos * ROTATE_COS - sin * ROTATE_SIN
    sin = sin * ROTATE_COS + cos * ROTATE_SIN
    cos = nextCos
  }
  if (total === 0) return 0
  const value = sum / total
  return value < 0 ? 0 : value > 1 ? 1 : value
}

/** 山脊噪声：把噪声折叠成脊线，返回 0..1。 */
export function ridged2D(
  noise: NoiseSource,
  x: number,
  y: number,
  octaves: number,
  persistence: number,
  lacunarity: number
): number {
  const count = octaveCount(octaves)
  let frequency = 1
  let amplitude = 1
  let sum = 0
  let total = 0
  let cos = 1
  let sin = 0
  for (let i = 0; i < count; i += 1) {
    const rx = (x * cos - y * sin) * frequency
    const ry = (x * sin + y * cos) * frequency
    const n = valueNoise2D(noise, rx, ry)
    const ridge = 1 - Math.abs(n * 2 - 1)
    sum += ridge * ridge * amplitude
    total += amplitude
    frequency *= lacunarity
    amplitude *= persistence
    const nextCos = cos * ROTATE_COS - sin * ROTATE_SIN
    sin = sin * ROTATE_COS + cos * ROTATE_SIN
    cos = nextCos
  }
  if (total === 0) return 0
  const value = sum / total
  return value < 0 ? 0 : value > 1 ? 1 : value
}
