import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  Compression,
  CborError,
  Encoding,
  ERROR_IDS,
  FrameError,
  FrameType,
  OP_IDS,
  PROTOCOL_MAJOR,
  WS_PATH_V2,
  WS_SUBPROTOCOL_V2,
  crc32c,
  decodeCbor,
  decodeFrame,
  decodeUleb128,
  encodeCbor,
  encodeFrame,
  encodeUleb128,
  errorFrame,
  inflateFrame,
  isModOp,
  maybeCompress,
  requestFrame,
  unknownFieldsOf,
  type ErrorCode,
  type Frame
} from '../src/protocol/v2'

const vectorsUrl = new URL('../../../protocol/vectors/cases.json', import.meta.url)
const vectorsPath = fileURLToPath(vectorsUrl)
const writeMode = process.env.OCEDITOR_WRITE_VECTORS === '1'

interface RawFrame {
  type: number
  connEpoch: number
  opId?: number
  reqId?: number
  corrId?: number
  streamId?: number
  seq?: number
  statusCode?: number
  flags?: Frame['flags']
  payload?: unknown
  payloadRawHex?: string
  extHex?: string
}

interface VectorCase {
  name: string
  frame: RawFrame
  compress?: { algorithm: number; threshold: number; minRatio: number; level?: number }
  expectedHex?: string
}

function hexOf(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function bytesOf(hex: string): Uint8Array {
  const clean = hex.replace(/\s+/g, '')
  if (clean.length % 2 !== 0) throw new Error('hex 长度必须是偶数')
  const out = new Uint8Array(clean.length / 2)
  for (let index = 0; index < out.length; index += 1) {
    out[index] = Number.parseInt(clean.slice(index * 2, index * 2 + 2), 16)
  }
  return out
}

function buildFrame(entry: RawFrame): Frame {
  const payload =
    entry.payloadRawHex !== undefined
      ? bytesOf(entry.payloadRawHex)
      : entry.payload === undefined
        ? undefined
        : encodeCbor(entry.payload)
  return {
    type: entry.type as Frame['type'],
    connEpoch: entry.connEpoch,
    opId: entry.opId,
    reqId: entry.reqId,
    corrId: entry.corrId,
    streamId: entry.streamId,
    seq: entry.seq,
    statusCode: entry.statusCode,
    flags: entry.flags,
    payload,
    ext: entry.extHex === undefined ? undefined : bytesOf(entry.extHex)
  }
}

describe('协议 v2 常量', () => {
  it('路径、子协议与版本与 IDL 一致', () => {
    expect(PROTOCOL_MAJOR).toBe(2)
    expect(WS_PATH_V2).toBe('/ws/v2')
    expect(WS_SUBPROTOCOL_V2).toBe('oceditor-v2')
    expect(OP_IDS['commit.create']).toBe(8)
    expect(ERROR_IDS.revision_conflict).toBe(22)
  })
})

describe('ULEB128', () => {
  it('边界值往返', () => {
    for (const value of [0, 1, 127, 128, 300, 16383, 16384, 2097151, 268435455, 2147549191, 4294967295]) {
      const encoded = encodeUleb128(value)
      const decoded = decodeUleb128(encoded, 0)
      expect(decoded.value).toBe(value)
      expect(decoded.next).toBe(encoded.byteLength)
    }
  })

  it('拒绝负数与非整数', () => {
    expect(() => encodeUleb128(-1)).toThrow()
    expect(() => encodeUleb128(1.5)).toThrow()
  })
})

describe('CBOR 字段字典', () => {
  it('业务对象的键是整数而不是字段名', () => {
    const bytes = encodeCbor({ id: 'prj_01', name: '示例', revision: 2 })
    const asText = new TextDecoder().decode(bytes)
    expect(asText).not.toContain('revision')
    expect(asText).not.toContain('name')
    const decoded = decodeCbor(bytes) as Record<string, unknown>
    expect(decoded).toEqual({ id: 'prj_01', name: '示例', revision: 2 })
  })

  it('确定性：键顺序无关，编码字节一致', () => {
    const left = encodeCbor({ name: 'A', id: 'B', revision: 1 })
    const right = encodeCbor({ revision: 1, id: 'B', name: 'A' })
    expect(hexOf(left)).toBe(hexOf(right))
  })

  it('未知整数字段原样透传', () => {
    const raw = bytesOf('a2030219138801')
    const decoded = decodeCbor(raw) as Record<string, unknown>
    expect(decoded.name).toBe(2)
    const unknown = unknownFieldsOf(decoded)
    expect(unknown).toHaveLength(1)
    expect(unknown[0]?.key).toBe(5000)
    expect(hexOf(encodeCbor(decoded))).toBe(hexOf(raw))
  })

  it('x 扩展使用字符串键，不被字段字典改写', () => {
    const value = { id: 'p1', x: { 'my.ns': { mediaType: 'application/cbor', data: { a: 1 } } } }
    const decoded = decodeCbor(encodeCbor(value)) as Record<string, unknown>
    expect(decoded.x).toEqual(value.x)
  })

  it('拒绝不定长 CBOR 与截断数据', () => {
    expect(() => decodeCbor(bytesOf('9f01'))).toThrow(CborError)
    expect(() => decodeCbor(bytesOf('a1'))).toThrow(CborError)
  })
})

describe('帧编解码', () => {
  it('REQ 往返并保留字段', () => {
    const frame = requestFrame('projects.list', 7, { trash: true }, 99)
    const bytes = encodeFrame(frame)
    const decoded = decodeFrame(bytes)
    expect(decoded.type).toBe(FrameType.REQ)
    expect(decoded.opId).toBe(OP_IDS['projects.list'])
    expect(decoded.reqId).toBe(7)
    expect(decoded.connEpoch).toBe(99)
    expect(hexOf(encodeFrame(decoded))).toBe(hexOf(bytes))
  })

  it('错误响应携带固定状态码', () => {
    const bytes = encodeFrame(errorFrame(11, 'revision_conflict', undefined, { expectedRevision: 1, currentRevision: 2 }))
    const decoded = decodeFrame(bytes)
    expect(decoded.flags?.hasStatus).toBe(true)
    expect(decoded.statusCode).toBe(ERROR_IDS.revision_conflict)
  })

  it('25 个错误码全部可往返', () => {
    for (const [name, id] of Object.entries(ERROR_IDS)) {
      const frame = errorFrame(1, name as ErrorCode)
      const decoded = decodeFrame(encodeFrame(frame))
      expect(decoded.statusCode).toBe(id)
    }
  })

  it('全部内置 op 都能编码为 REQ', () => {
    for (const op of Object.keys(OP_IDS) as Array<keyof typeof OP_IDS>) {
      const bytes = encodeFrame(requestFrame(op, 1, { id: 'p1' }))
      expect(decodeFrame(bytes).opId).toBe(OP_IDS[op])
    }
  })

  it('拒绝 magic / 版本 / 保留位错误', () => {
    const good = encodeFrame(requestFrame('projects.list', 1, {}))
    const badMagic = good.slice()
    badMagic[0] = 0
    expect(() => decodeFrame(badMagic)).toThrow(FrameError)

    const badVersion = good.slice()
    badVersion[2] = 9
    expect(() => decodeFrame(badVersion)).toThrow(FrameError)

    const badFlags = good.slice()
    badFlags[4] = (badFlags[4] as number) | 0b01000000
    expect(() => decodeFrame(badFlags)).toThrow(FrameError)
  })

  it('拒绝长度不一致的帧', () => {
    const bytes = encodeFrame(requestFrame('projects.list', 1, { trash: false }))
    expect(() => decodeFrame(bytes.subarray(0, bytes.byteLength - 1))).toThrow(FrameError)
  })

  it('CRC32C 校验位可检出损坏', () => {
    expect(crc32c(new TextEncoder().encode('123456789'))).toBe(0xe3069283)
    const frame: Frame = {
      type: FrameType.RES,
      connEpoch: 1,
      reqId: 2,
      flags: { hasCrc32c: true },
      payload: encodeCbor({ ok: true })
    }
    const bytes = encodeFrame(frame)
    expect(() => decodeFrame(bytes)).not.toThrow()
    const corrupted = bytes.slice()
    corrupted[bytes.byteLength - 5] = (corrupted[bytes.byteLength - 5] as number) ^ 0xff
    expect(() => decodeFrame(corrupted)).toThrow(FrameError)
  })

  it('压缩帧按阈值与比率决策，并可无损还原', () => {
    const payload = { id: 'p1', text: '重复内容'.repeat(400) }
    const frame = requestFrame('commit.create', 3, payload)
    const compressed = maybeCompress(frame, { algorithm: Compression.DEFLATE, threshold: 1, minRatio: 115 })
    expect(compressed.flags?.compressed).toBe(true)
    expect(compressed.uncompressedLen).toBeGreaterThan(0)
    const bytes = encodeFrame(compressed)
    const decoded = decodeFrame(bytes)
    expect(decoded.flags?.compressed).toBe(true)
    expect(hexOf(encodeFrame(decoded))).toBe(hexOf(bytes))
    const restored = inflateFrame(decoded)
    expect(decodeCbor(restored.payload as Uint8Array)).toEqual(payload)
  })

  it('小载荷不压缩', () => {
    const frame = requestFrame('projects.list', 3, { trash: false })
    const result = maybeCompress(frame, { algorithm: Compression.DEFLATE, threshold: 1024, minRatio: 115 })
    expect(result.flags?.compressed ?? false).toBe(false)
  })

  it('模组 op 使用高位置位编址', () => {
    const modOpId = (0x80000000 | (1 << 16) | 7) >>> 0
    expect(isModOp(modOpId)).toBe(true)
    const frame = requestFrame('projects.list', 1, {})
    const decoded = decodeFrame(encodeFrame({ ...frame, opId: modOpId }))
    expect(decoded.opId).toBe(modOpId)
  })

  it('STREAM 帧保留 streamId 与 seq', () => {
    const frame: Frame = {
      type: FrameType.STREAM,
      connEpoch: 5,
      opId: OP_IDS['assets.upload'],
      reqId: 4,
      streamId: 2,
      seq: 9,
      flags: { more: true, encoding: Encoding.RAW },
      payload: bytesOf('00112233')
    }
    const decoded = decodeFrame(encodeFrame(frame))
    expect(decoded.streamId).toBe(2)
    expect(decoded.seq).toBe(9)
    expect(decoded.flags?.more).toBe(true)
    expect(decoded.flags?.encoding).toBe(Encoding.RAW)
    expect(hexOf(decoded.payload as Uint8Array)).toBe('00112233')
  })
})

describe('一致性向量', () => {
  it('所有用例编码/解码/重编码一致', () => {
    const file = JSON.parse(readFileSync(vectorsPath, 'utf8')) as { cases: VectorCase[] }
    let changed = false

    for (const entry of file.cases) {
      let frame = buildFrame(entry.frame)
      if (entry.compress) {
        frame = maybeCompress(frame, {
          algorithm: entry.compress.algorithm as Compression,
          threshold: entry.compress.threshold,
          minRatio: entry.compress.minRatio,
          level: entry.compress.level
        })
      }
      const bytes = encodeFrame(frame)
      const hex = hexOf(bytes)

      if (writeMode) {
        if (entry.expectedHex !== hex) {
          entry.expectedHex = hex
          changed = true
        }
        continue
      }

      expect(entry.expectedHex, `${entry.name} 缺少 expectedHex，请以 OCEDITOR_WRITE_VECTORS=1 运行`).toBeTruthy()
      expect(hex, `${entry.name} 编码结果与向量不一致`).toBe(entry.expectedHex)

      const decoded = decodeFrame(bytes)
      expect(hexOf(encodeFrame(decoded)), `${entry.name} 重编码不一致`).toBe(hex)

      if (!decoded.flags?.compressed && entry.frame.payload !== undefined) {
        expect(decodeCbor(decoded.payload as Uint8Array), `${entry.name} 载荷解码不一致`).toEqual(entry.frame.payload)
      }
      if (entry.frame.payloadRawHex !== undefined) {
        expect(hexOf(decoded.payload as Uint8Array), `${entry.name} 原始载荷不一致`).toBe(entry.frame.payloadRawHex)
      }
      if (entry.frame.extHex !== undefined) {
        expect(hexOf(decoded.ext as Uint8Array), `${entry.name} 扩展段不一致`).toBe(entry.frame.extHex)
      }
    }

    if (writeMode && changed) {
      writeFileSync(vectorsPath, `${JSON.stringify(file, null, 2)}\n`, 'utf8')
    }
  })
})
