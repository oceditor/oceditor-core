/** ULEB128 变长无符号整数（协议 v2 全部数值字段使用）。 */

export class VarintError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'VarintError'
  }
}

export function ulebSize(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new VarintError(`ULEB128 只接受非负安全整数：${String(value)}`)
  }
  if (value < 0x80) return 1
  if (value < 0x4000) return 2
  if (value < 0x200000) return 3
  if (value < 0x10000000) return 4
  if (value < 0x800000000) return 5
  if (value < 0x40000000000) return 6
  if (value < 0x2000000000000) return 7
  if (value < 0x100000000000000) return 8
  return 9
}

export function writeUleb128(target: Uint8Array, offset: number, value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new VarintError(`ULEB128 只接受非负安全整数：${String(value)}`)
  }
  let current = value
  let cursor = offset
  do {
    const byte = current % 0x80
    current = Math.floor(current / 0x80)
    target[cursor++] = current > 0 ? byte | 0x80 : byte
  } while (current > 0)
  return cursor - offset
}

export function encodeUleb128(value: number): Uint8Array {
  const out = new Uint8Array(ulebSize(value))
  writeUleb128(out, 0, value)
  return out
}

export function decodeUleb128(data: Uint8Array, offset: number): { value: number; next: number } {
  let result = 0
  let scale = 1
  let cursor = offset
  for (let index = 0; index < 9; index += 1) {
    if (cursor >= data.byteLength) throw new VarintError('ULEB128 数据截断')
    const byte = data[cursor++] as number
    result += (byte & 0x7f) * scale
    if ((byte & 0x80) === 0) {
      if (!Number.isSafeInteger(result)) throw new VarintError('ULEB128 溢出安全整数范围')
      return { value: result, next: cursor }
    }
    scale *= 0x80
  }
  throw new VarintError('ULEB128 超过 9 字节')
}
