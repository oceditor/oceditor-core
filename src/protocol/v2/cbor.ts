/**
 * 协议 v2 的 CBOR 编解码（RFC 8949 子集，确定性编码）。
 *
 * 与其他实现共享的三条硬规则：
 * 1. map 键按"编码后的键字节"逐字节升序排列；
 * 2. 浮点一律 float64（0xFB），整数用最短形式；
 * 3. 业务对象的键经 FIELD_IDS 映射为整数；`x` 扩展内部一律字符串键。
 */
import { EXTENSION_FIELD_ID, FIELD_IDS, FIELD_NAMES } from './generated/fields'
import { PROTOCOL_LIMITS } from './generated/opcodes'

export class CborError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CborError'
  }
}

/** 原样透传的 CBOR 片段（用于未知字段与未知键）。 */
export class CborRaw {
  constructor(readonly bytes: Uint8Array) {}
}

export const UNKNOWN_FIELDS = Symbol.for('oceditor.cbor.unknown')

export interface UnknownEntry {
  key: number
  raw: Uint8Array
}

const MAX_DEPTH = PROTOCOL_LIMITS.maxCborDepth
const MAX_ITEMS = PROTOCOL_LIMITS.maxCborContainerItems
const MAX_STRING_BYTES = PROTOCOL_LIMITS.maxCborStringBytes

/** 以自有属性写入，避免 `__proto__` 等特殊键污染原型。 */
function setOwn(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true })
}

const MAJOR_UINT = 0
const MAJOR_NINT = 1
const MAJOR_BYTES = 2
const MAJOR_TEXT = 3
const MAJOR_ARRAY = 4
const MAJOR_MAP = 5
const MAJOR_TAG = 6
const MAJOR_SIMPLE = 7

/* ------------------------------- 编码 ------------------------------- */

type Chunk = Uint8Array

function concat(chunks: Chunk[]): Uint8Array {
  let total = 0
  for (const chunk of chunks) total += chunk.byteLength
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

function encodeHead(major: number, value: number): Uint8Array {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new CborError(`CBOR 头只接受非负安全整数：${String(value)}`)
  }
  const head = major << 5
  if (value < 24) return Uint8Array.of(head | value)
  if (value <= 0xff) return Uint8Array.of(head | 24, value)
  if (value <= 0xffff) return Uint8Array.of(head | 25, value >>> 8, value & 0xff)
  if (value <= 0xffffffff) {
    return Uint8Array.of(head | 26, (value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff)
  }
  const big = BigInt(value)
  const out = new Uint8Array(9)
  out[0] = head | 27
  for (let index = 0; index < 8; index += 1) {
    out[8 - index] = Number((big >> BigInt(index * 8)) & 0xffn)
  }
  return out
}

function encodeNumber(value: number): Uint8Array {
  if (Number.isInteger(value)) {
    if (value >= 0) return encodeHead(MAJOR_UINT, value)
    return encodeHead(MAJOR_NINT, -1 - value)
  }
  if (!Number.isFinite(value)) {
    throw new CborError(`CBOR 不支持非有限浮点：${String(value)}`)
  }
  const out = new Uint8Array(9)
  out[0] = 0xfb
  new DataView(out.buffer, out.byteOffset, out.byteLength).setFloat64(1, value, false)
  return out
}

const textEncoder = new TextEncoder()

function encodeString(value: string): Uint8Array {
  const bytes = textEncoder.encode(value)
  if (bytes.byteLength > MAX_STRING_BYTES) throw new CborError('CBOR 文本超过长度上限')
  return concat([encodeHead(MAJOR_TEXT, bytes.byteLength), bytes])
}

function encodeBytes(value: Uint8Array): Uint8Array {
  if (value.byteLength > MAX_STRING_BYTES) throw new CborError('CBOR 字节串超过长度上限')
  return concat([encodeHead(MAJOR_BYTES, value.byteLength), value])
}

function sortedEntries(entries: Array<{ keyBytes: Uint8Array; valueBytes: Uint8Array }>): Uint8Array[] {
  entries.sort((left, right) => compareBytes(left.keyBytes, right.keyBytes))
  const chunks: Uint8Array[] = []
  for (const entry of entries) {
    chunks.push(entry.keyBytes, entry.valueBytes)
  }
  return chunks
}

function compareBytes(left: Uint8Array, right: Uint8Array): number {
  const limit = Math.min(left.byteLength, right.byteLength)
  for (let index = 0; index < limit; index += 1) {
    const diff = (left[index] as number) - (right[index] as number)
    if (diff !== 0) return diff
  }
  return left.byteLength - right.byteLength
}

function encodeMap(value: Record<string, unknown>, useFieldIds: boolean, depth: number): Uint8Array {
  const entries: Array<{ keyBytes: Uint8Array; valueBytes: Uint8Array }> = []
  const legacy: Record<string, unknown> = {}
  let extension: Record<string, unknown> | null = null

  for (const [key, item] of Object.entries(value)) {
    if (item === undefined) continue
    if (useFieldIds && key === 'x') {
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        extension = { ...(item as Record<string, unknown>) }
      }
      continue
    }
    const id = useFieldIds ? FIELD_IDS[key] : undefined
    if (useFieldIds && id === undefined) {
      legacy[key] = item
      continue
    }
    entries.push({
      keyBytes: useFieldIds ? encodeHead(MAJOR_UINT, id as number) : encodeString(key),
      valueBytes: encodeValue(item, useFieldIds, depth + 1)
    })
  }

  if (Object.keys(legacy).length > 0) {
    const merged = { ...(extension ?? {}) }
    const previous = merged.legacy
    merged.legacy =
      previous && typeof previous === 'object' && !Array.isArray(previous)
        ? { ...(previous as Record<string, unknown>), ...legacy }
        : legacy
    extension = merged
  }

  if (extension) {
    entries.push({
      keyBytes: encodeHead(MAJOR_UINT, EXTENSION_FIELD_ID),
      valueBytes: encodeMap(extension, false, depth + 1)
    })
  }

  const unknown = (value as Record<PropertyKey, unknown>)[UNKNOWN_FIELDS]
  if (Array.isArray(unknown)) {
    for (const entry of unknown as UnknownEntry[]) {
      entries.push({ keyBytes: encodeHead(MAJOR_UINT, entry.key), valueBytes: entry.raw })
    }
  }
  if (entries.length > MAX_ITEMS) throw new CborError('CBOR 映射元素数超过上限')

  return concat([encodeHead(MAJOR_MAP, entries.length), ...sortedEntries(entries)])
}

function encodeValue(value: unknown, useFieldIds: boolean, depth: number): Uint8Array {
  if (depth > MAX_DEPTH) throw new CborError('CBOR 嵌套超过上限')
  if (value === null) return Uint8Array.of(0xf6)
  if (value === undefined) return Uint8Array.of(0xf6)
  if (typeof value === 'boolean') return Uint8Array.of(value ? 0xf5 : 0xf4)
  if (typeof value === 'number') return encodeNumber(value)
  if (typeof value === 'bigint') {
    if (value >= 0n) return encodeHead(MAJOR_UINT, Number(value))
    return encodeHead(MAJOR_NINT, Number(-1n - value))
  }
  if (typeof value === 'string') return encodeString(value)
  if (value instanceof Uint8Array) return encodeBytes(value)
  if (value instanceof CborRaw) return value.bytes
  if (Array.isArray(value)) {
    if (value.length > MAX_ITEMS) throw new CborError('CBOR 数组元素数超过上限')
    const items = value.map((item) => encodeValue(item, useFieldIds, depth + 1))
    return concat([encodeHead(MAJOR_ARRAY, items.length), ...items])
  }
  if (typeof value === 'object') {
    return encodeMap(value as Record<string, unknown>, useFieldIds, depth)
  }
  throw new CborError(`CBOR 不支持的类型：${typeof value}`)
}

/** 业务对象编码：键走字段字典，`x` 内部保持字符串键。 */
export function encodeCbor(value: unknown): Uint8Array {
  return encodeValue(value, true, 0)
}

/** 纯字符串键 map（扩展数据/调试用）。 */
export function encodeCborStrings(value: unknown): Uint8Array {
  return encodeValue(value, false, 0)
}

/* ------------------------------- 解码 ------------------------------- */

interface Scan {
  major: number
  value: number
  next: number
}

function readHead(data: Uint8Array, offset: number): Scan {
  if (offset >= data.byteLength) throw new CborError('CBOR 数据截断')
  const first = data[offset] as number
  const major = first >>> 5
  const info = first & 0x1f
  if (info < 24) return { major, value: info, next: offset + 1 }
  if (info === 24) {
    if (offset + 2 > data.byteLength) throw new CborError('CBOR 数据截断')
    return { major, value: data[offset + 1] as number, next: offset + 2 }
  }
  if (info === 25) {
    if (offset + 3 > data.byteLength) throw new CborError('CBOR 数据截断')
    const view = new DataView(data.buffer, data.byteOffset + offset + 1, 2)
    return { major, value: view.getUint16(0, false), next: offset + 3 }
  }
  if (info === 26) {
    if (offset + 5 > data.byteLength) throw new CborError('CBOR 数据截断')
    const view = new DataView(data.buffer, data.byteOffset + offset + 1, 4)
    return { major, value: view.getUint32(0, false), next: offset + 5 }
  }
  if (info === 27) {
    if (offset + 9 > data.byteLength) throw new CborError('CBOR 数据截断')
    // major 7（浮点/简单值）的 8 字节是 IEEE 754 位模式而不是整数，交给 decodeItem 解释
    if (major === MAJOR_SIMPLE) return { major, value: 0, next: offset + 9 }
    const view = new DataView(data.buffer, data.byteOffset + offset + 1, 8)
    const big = view.getBigUint64(0, false)
    if (big > BigInt(Number.MAX_SAFE_INTEGER)) throw new CborError('CBOR 整数超出安全范围')
    return { major, value: Number(big), next: offset + 9 }
  }
  if (info === 31) throw new CborError('不支持不定长 CBOR')
  throw new CborError(`非法 CBOR 头：0x${first.toString(16)}`)
}

interface Decoded {
  value: unknown
  next: number
}

function decodeItem(data: Uint8Array, offset: number, depth: number): Decoded {
  if (depth > MAX_DEPTH) throw new CborError('CBOR 嵌套超过上限')
  const head = readHead(data, offset)
  const { major } = head
  if (major === MAJOR_UINT) return { value: head.value, next: head.next }
  if (major === MAJOR_NINT) return { value: -1 - head.value, next: head.next }
  if (major === MAJOR_BYTES) {
    if (head.value > MAX_STRING_BYTES) throw new CborError('CBOR 字节串超过长度上限')
    const end = head.next + head.value
    if (end > data.byteLength) throw new CborError('CBOR 字节串截断')
    return { value: data.subarray(head.next, end), next: end }
  }
  if (major === MAJOR_TEXT) {
    if (head.value > MAX_STRING_BYTES) throw new CborError('CBOR 文本超过长度上限')
    const end = head.next + head.value
    if (end > data.byteLength) throw new CborError('CBOR 文本截断')
    return { value: new TextDecoder().decode(data.subarray(head.next, end)), next: end }
  }
  if (major === MAJOR_ARRAY) {
    if (head.value > MAX_ITEMS) throw new CborError('CBOR 数组元素数超过上限')
    const items: unknown[] = []
    let cursor = head.next
    for (let index = 0; index < head.value; index += 1) {
      const decoded = decodeItem(data, cursor, depth + 1)
      items.push(decoded.value)
      cursor = decoded.next
    }
    return { value: items, next: cursor }
  }
  if (major === MAJOR_MAP) {
    return decodeMap(data, head.next, head.value, depth)
  }
  if (major === MAJOR_TAG) {
    return decodeItem(data, head.next, depth + 1)
  }
  // MAJOR_SIMPLE
  const first = data[offset] as number
  if (first === 0xf4) return { value: false, next: offset + 1 }
  if (first === 0xf5) return { value: true, next: offset + 1 }
  if (first === 0xf6) return { value: null, next: offset + 1 }
  if (first === 0xf7) return { value: undefined, next: offset + 1 }
  if (first === 0xfa) {
    if (offset + 5 > data.byteLength) throw new CborError('CBOR 浮点截断')
    const view = new DataView(data.buffer, data.byteOffset + offset + 1, 4)
    return { value: view.getFloat32(0, false), next: offset + 5 }
  }
  if (first === 0xfb) {
    if (offset + 9 > data.byteLength) throw new CborError('CBOR 浮点截断')
    const view = new DataView(data.buffer, data.byteOffset + offset + 1, 8)
    return { value: view.getFloat64(0, false), next: offset + 9 }
  }
  if (first === 0xf9) {
    if (offset + 3 > data.byteLength) throw new CborError('CBOR 半精度浮点截断')
    const view = new DataView(data.buffer, data.byteOffset + offset + 1, 2)
    return { value: decodeHalf(view.getUint16(0, false)), next: offset + 3 }
  }
  throw new CborError(`不支持的 CBOR simple 值：0x${first.toString(16)}`)
}

function decodeHalf(bits: number): number {
  const sign = bits & 0x8000 ? -1 : 1
  const exponent = (bits >>> 10) & 0x1f
  const fraction = bits & 0x3ff
  if (exponent === 0) return sign * Math.pow(2, -14) * (fraction / 1024)
  if (exponent === 0x1f) return fraction === 0 ? sign * Infinity : Number.NaN
  return sign * Math.pow(2, exponent - 15) * (1 + fraction / 1024)
}

function decodeMap(data: Uint8Array, start: number, count: number, depth: number): Decoded {
  if (count > MAX_ITEMS) throw new CborError('CBOR 映射元素数超过上限')
  const entries: Array<{ key: unknown; value: unknown; raw: Uint8Array; intKey: number | null }> = []
  let cursor = start
  for (let index = 0; index < count; index += 1) {
    const keyDecoded = decodeItem(data, cursor, depth + 1)
    const valueStart = keyDecoded.next
    const valueDecoded = decodeItem(data, valueStart, depth + 1)
    const raw = data.slice(valueStart, valueDecoded.next)
    entries.push({
      key: keyDecoded.value,
      value: valueDecoded.value,
      raw,
      intKey: typeof keyDecoded.value === 'number' ? (keyDecoded.value as number) : null
    })
    cursor = valueDecoded.next
  }

  const hasStringKey = entries.some((entry) => typeof entry.key === 'string')
  const hasIntKey = entries.some((entry) => entry.intKey !== null)

  if (!hasIntKey && hasStringKey) {
    const result: Record<string, unknown> = {}
    for (const entry of entries) setOwn(result, String(entry.key), entry.value)
    return { value: result, next: cursor }
  }

  const object: Record<string, unknown> = {}
  const unknown: UnknownEntry[] = []
  for (const entry of entries) {
    if (entry.intKey === null) {
      setOwn(object, String(entry.key), entry.value)
      continue
    }
    if (entry.intKey === EXTENSION_FIELD_ID) {
      setOwn(object, 'x', entry.value)
      continue
    }
    const name = FIELD_NAMES[entry.intKey]
    if (name === undefined) {
      unknown.push({ key: entry.intKey, raw: entry.raw })
      continue
    }
    setOwn(object, name, entry.value)
  }
  if (unknown.length > 0) {
    Object.defineProperty(object, UNKNOWN_FIELDS, {
      value: unknown,
      enumerable: false,
      configurable: true
    })
  }
  return { value: object, next: cursor }
}

export function decodeCbor(data: Uint8Array): unknown {
  const decoded = decodeItem(data, 0, 0)
  if (decoded.next !== data.byteLength) {
    throw new CborError(`CBOR 尾部有多余字节：${data.byteLength - decoded.next}`)
  }
  return decoded.value
}

/** 供向量/调试输出：把不可枚举的未知字段也暴露出来。 */
export function unknownFieldsOf(value: unknown): UnknownEntry[] {
  if (!value || typeof value !== 'object') return []
  const entries = (value as Record<PropertyKey, unknown>)[UNKNOWN_FIELDS]
  return Array.isArray(entries) ? (entries as UnknownEntry[]) : []
}
