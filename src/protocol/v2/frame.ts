/** 协议 v2 帧编解码：固定 12 字节头 + 条件 varint 段 + payload/ext。 */
import { Inflate, deflateSync } from 'fflate'
import {
  COMPRESSION_DEFAULT_MIN_RATIO,
  COMPRESSION_DEFAULT_THRESHOLD,
  Compression,
  Encoding,
  ERROR_IDS,
  ERROR_MESSAGES,
  FLAG_A,
  FRAME_MAGIC,
  FrameType,
  MOD_OP_FLAG,
  OP_FORMS,
  OP_IDS,
  PROTOCOL_LIMITS,
  PROTOCOL_MAJOR,
  type ErrorCode,
  type OpName
} from './generated/opcodes'
import { crc32c } from './crc32c'
import { decodeCbor, encodeCbor } from './cbor'
import { decodeUleb128, ulebSize, writeUleb128 } from './varint'

export class FrameError extends Error {
  readonly code: ErrorCode

  constructor(message: string, code: ErrorCode = 'invalid_frame') {
    super(message)
    this.name = 'FrameError'
    this.code = code
  }
}

export class UnsupportedCompressionError extends Error {
  constructor(algorithm: number) {
    super(`未实现的压缩算法：${algorithm}`)
    this.name = 'UnsupportedCompressionError'
  }
}

export interface FrameFlags {
  more?: boolean
  compressed?: boolean
  hasExt?: boolean
  hasCrc32c?: boolean
  hasStatus?: boolean
  encoding?: Encoding
  compression?: Compression
  idempotent?: boolean
}

export interface Frame {
  type: FrameType
  connEpoch: number
  opId?: number
  reqId?: number
  corrId?: number
  streamId?: number
  seq?: number
  statusCode?: number
  uncompressedLen?: number
  /** 压缩帧里 ext 被压进 payload，需要用这个长度把它切出来。 */
  extLen?: number
  flags?: FrameFlags
  payload?: Uint8Array
  ext?: Uint8Array
}

const HEADER_BYTES = 12

function flagsOf(frame: Frame): Required<Omit<FrameFlags, 'encoding' | 'compression'>> & {
  encoding: Encoding
  compression: Compression
} {
  const flags = frame.flags ?? {}
  return {
    more: flags.more ?? false,
    compressed: flags.compressed ?? false,
    hasExt: flags.hasExt ?? Boolean((frame.ext && frame.ext.byteLength > 0) || (frame.extLen ?? 0) > 0),
    hasCrc32c: flags.hasCrc32c ?? false,
    hasStatus: flags.hasStatus ?? false,
    encoding: flags.encoding ?? Encoding.CBOR,
    compression: flags.compression ?? Compression.NONE,
    idempotent: flags.idempotent ?? false
  }
}

export function encodeFrame(frame: Frame): Uint8Array {
  const flags = flagsOf(frame)
  const type = frame.type
  if (!Object.values(FrameType).includes(type)) throw new FrameError(`未知帧类型：${String(type)}`)
  if (flags.compressed && (flags.compression === Compression.NONE || frame.uncompressedLen === undefined)) {
    throw new FrameError('压缩帧必须携带压缩算法与解压后长度')
  }
  if (!flags.compressed && frame.uncompressedLen !== undefined) {
    throw new FrameError('非压缩帧不得携带解压后长度')
  }
  const payload = frame.payload ?? new Uint8Array(0)
  const ext = frame.ext ?? new Uint8Array(0)
  const extLen = ext.byteLength > 0 ? ext.byteLength : (frame.extLen ?? 0)
  const isStream = type === FrameType.STREAM
  const payloadLimit = isStream ? PROTOCOL_LIMITS.chunkSize : PROTOCOL_LIMITS.payloadMaxBytes
  if (payload.byteLength > payloadLimit) {
    throw new FrameError(`载荷超过上限：${payload.byteLength} > ${payloadLimit}`, 'payload_too_large')
  }
  if (extLen > PROTOCOL_LIMITS.maxExtBytes) {
    throw new FrameError('扩展段超过上限', 'payload_too_large')
  }
  if (!flags.compressed && extLen > 0 && ext.byteLength !== extLen) {
    throw new FrameError('extLen 与实际扩展段长度不一致')
  }
  if (isStream && (frame.streamId === undefined || frame.seq === undefined)) {
    throw new FrameError('STREAM 帧必须携带 streamId 与 seq')
  }
  if (flags.hasStatus && frame.statusCode === undefined) {
    throw new FrameError('HAS_STATUS 置位但缺少状态码')
  }

  let flagsA = 0
  if (flags.more) flagsA |= FLAG_A.MORE
  if (flags.compressed) flagsA |= FLAG_A.COMPRESSED
  if (flags.hasExt) flagsA |= FLAG_A.HAS_EXT
  if (flags.hasCrc32c) flagsA |= FLAG_A.HAS_CRC32C
  if (flags.hasStatus) flagsA |= FLAG_A.HAS_STATUS

  if (flags.encoding !== Encoding.CBOR && flags.encoding !== Encoding.JSON && flags.encoding !== Encoding.RAW) {
    throw new FrameError(`未知载荷编码：${String(flags.encoding)}`)
  }
  if (flags.compression !== Compression.NONE && flags.compression !== Compression.DEFLATE) {
    throw new FrameError(`未知压缩算法：${String(flags.compression)}`)
  }
  const flagsB = (flags.encoding & 0b11) | ((flags.compression & 0b11) << 2) | (flags.idempotent ? 0b10000 : 0)

  const varints: number[] = [frame.opId ?? 0, frame.reqId ?? 0, frame.corrId ?? 0]
  if (isStream) varints.push(frame.streamId as number, frame.seq as number)
  if (flags.hasStatus) varints.push(frame.statusCode as number)
  varints.push(payload.byteLength)
  if (flags.hasExt) varints.push(extLen)
  if (flags.compressed) varints.push(frame.uncompressedLen as number)

  const varintSize = varints.reduce((sum, value) => sum + ulebSize(value), 0)
  const crcSize = flags.hasCrc32c ? 4 : 0
  const total = HEADER_BYTES + varintSize + payload.byteLength + ext.byteLength + crcSize
  const out = new Uint8Array(total)
  out[0] = FRAME_MAGIC[0]
  out[1] = FRAME_MAGIC[1]
  out[2] = PROTOCOL_MAJOR
  out[3] = type
  out[4] = flagsA
  out[5] = flagsB
  out[6] = 0
  out[7] = 0
  new DataView(out.buffer, out.byteOffset, out.byteLength).setUint32(8, frame.connEpoch >>> 0, true)

  let cursor = HEADER_BYTES
  for (const value of varints) cursor += writeUleb128(out, cursor, value)
  out.set(payload, cursor)
  cursor += payload.byteLength
  out.set(ext, cursor)
  cursor += ext.byteLength
  if (flags.hasCrc32c) {
    const checksum = crc32c(out.subarray(HEADER_BYTES + varintSize, HEADER_BYTES + varintSize + payload.byteLength + ext.byteLength))
    new DataView(out.buffer, out.byteOffset, out.byteLength).setUint32(cursor, checksum, true)
  }
  return out
}

export interface DecodeFrameLimits {
  /** 单帧载荷上限；未传时按帧类型取协议默认（STREAM 为 chunkSize，其余 payloadMaxBytes）。 */
  payloadMaxBytes?: number
  /** 扩展段上限；未传取协议默认 maxExtBytes。 */
  extMaxBytes?: number
  /** 解压后上限；未传取协议默认 maxInflateBytes。认证前应传 preAuthInflateMaxBytes。 */
  maxInflateBytes?: number
  /** 是否允许 JSON 调试编码；默认 false（生产拒绝）。 */
  allowJson?: boolean
  /** 是否允许压缩帧；服务端未协商压缩时应传 false。 */
  allowCompressed?: boolean
}

export function decodeFrame(data: Uint8Array, limits: DecodeFrameLimits = {}): Frame {
  if (data.byteLength < HEADER_BYTES) throw new FrameError('帧长度不足 12 字节')
  if (data[0] !== FRAME_MAGIC[0] || data[1] !== FRAME_MAGIC[1]) throw new FrameError('magic 不匹配')
  if (data[2] !== PROTOCOL_MAJOR) throw new FrameError(`不支持的协议版本：${data[2]}`)
  const type = data[3] as FrameType
  if (!Object.values(FrameType).includes(type)) throw new FrameError(`未知帧类型：${type}`)
  const flagsA = data[4] as number
  const flagsB = data[5] as number
  // flagsA bit5 为已废弃的 ACK_REQ，按保留位处理必须为 0
  if ((flagsA & 0b11100000) !== 0) throw new FrameError('flagsA 保留位非 0')
  if ((flagsB & 0b11100000) !== 0) throw new FrameError('flagsB 保留位非 0')
  if (data[6] !== 0 || data[7] !== 0) throw new FrameError('保留字节非 0')

  const encoding = (flagsB & 0b11) as Encoding
  const compression = ((flagsB >> 2) & 0b11) as Compression
  if (encoding !== Encoding.CBOR && encoding !== Encoding.JSON && encoding !== Encoding.RAW) {
    throw new FrameError(`未知载荷编码：${String(encoding)}`)
  }
  if (encoding === Encoding.JSON && !limits.allowJson) throw new FrameError('JSON 编码仅限调试模式使用')
  if (encoding === Encoding.RAW && type !== FrameType.STREAM && type !== FrameType.EXT) {
    throw new FrameError('RAW 编码只能用于 STREAM/EXT 帧')
  }
  if (compression !== Compression.NONE && compression !== Compression.DEFLATE) {
    throw new FrameError(`未知压缩算法：${String(compression)}`)
  }
  const connEpoch = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(8, true)

  const hasMore = (flagsA & FLAG_A.MORE) !== 0
  const compressed = (flagsA & FLAG_A.COMPRESSED) !== 0
  const hasExt = (flagsA & FLAG_A.HAS_EXT) !== 0
  const hasCrc32c = (flagsA & FLAG_A.HAS_CRC32C) !== 0
  const hasStatus = (flagsA & FLAG_A.HAS_STATUS) !== 0
  const idempotent = (flagsB & 0b10000) !== 0
  const isStream = type === FrameType.STREAM

  if (compressed && limits.allowCompressed === false) throw new FrameError('未协商压缩算法')
  if (isStream && compressed) throw new FrameError('分片帧不得压缩')
  if (type === FrameType.REQ && (hasMore || hasStatus)) throw new FrameError('REQ 帧不得置 MORE/HAS_STATUS')
  if (type === FrameType.RES && hasMore) throw new FrameError('RES 帧不得置 MORE')
  if (isStream && hasStatus) throw new FrameError('STREAM 帧不得置 HAS_STATUS')
  if (
    (type === FrameType.HELLO ||
      type === FrameType.HELLO_ACK ||
      type === FrameType.PING ||
      type === FrameType.PONG ||
      type === FrameType.BYE) &&
    (compressed || hasStatus || hasMore)
  ) {
    throw new FrameError('握手/心跳/关闭帧不得置 COMPRESSED/HAS_STATUS/MORE')
  }

  let cursor = HEADER_BYTES
  const readVarint = () => {
    try {
      const decoded = decodeUleb128(data, cursor)
      cursor = decoded.next
      return decoded.value
    } catch (error) {
      throw new FrameError(error instanceof Error ? error.message : 'ULEB128 解析失败')
    }
  }

  const opId = readVarint()
  const reqId = readVarint()
  const corrId = readVarint()
  const streamId = isStream ? readVarint() : undefined
  const seq = isStream ? readVarint() : undefined
  const statusCode = hasStatus ? readVarint() : undefined
  const payloadLen = readVarint()
  const extLen = hasExt ? readVarint() : 0
  const uncompressedLen = compressed ? readVarint() : undefined

  if (compressed && compression === Compression.NONE) throw new FrameError('压缩帧缺少压缩算法')
  if (compressed && uncompressedLen === undefined) throw new FrameError('压缩帧缺少解压后长度')
  const maxInflate = limits.maxInflateBytes ?? PROTOCOL_LIMITS.maxInflateBytes
  if ((uncompressedLen ?? 0) > maxInflate) throw new FrameError('解压后长度超过上限', 'payload_too_large')
  const defaultPayloadLimit = isStream ? PROTOCOL_LIMITS.chunkSize : PROTOCOL_LIMITS.payloadMaxBytes
  const payloadLimit = Math.min(defaultPayloadLimit, limits.payloadMaxBytes ?? defaultPayloadLimit)
  if (payloadLen > payloadLimit) throw new FrameError('载荷超过上限', 'payload_too_large')
  const extLimit = Math.min(PROTOCOL_LIMITS.maxExtBytes, limits.extMaxBytes ?? PROTOCOL_LIMITS.maxExtBytes)
  if (extLen > extLimit) throw new FrameError('扩展段超过上限', 'payload_too_large')
  if ((limits.payloadMaxBytes ?? Number.POSITIVE_INFINITY) < PROTOCOL_LIMITS.payloadMaxBytes) {
    // 认证前收紧：payload + ext 合计受同一个总上限约束
    if (payloadLen + extLen > limits.payloadMaxBytes!) throw new FrameError('载荷超过上限', 'payload_too_large')
  }

  const payloadStart = cursor
  const payloadEnd = payloadStart + payloadLen
  const extEnd = payloadEnd + extLen
  const crcEnd = extEnd + (hasCrc32c ? 4 : 0)
  if (crcEnd !== data.byteLength) {
    throw new FrameError(`帧长度不一致：期望 ${crcEnd}，实际 ${data.byteLength}`)
  }

  if (hasCrc32c) {
    const expected = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(extEnd, true)
    const actual = crc32c(data.subarray(payloadStart, extEnd))
    if (expected !== actual) throw new FrameError('CRC32C 校验失败')
  }

  return {
    type,
    connEpoch,
    opId: opId === 0 ? undefined : opId,
    reqId: reqId === 0 ? undefined : reqId,
    corrId: corrId === 0 ? undefined : corrId,
    streamId,
    seq,
    statusCode,
    uncompressedLen,
    extLen: hasExt ? extLen : undefined,
    flags: {
      more: hasMore,
      compressed,
      hasExt,
      hasCrc32c,
      hasStatus,
      encoding,
      compression,
      idempotent
    },
    payload: payloadLen > 0 ? data.subarray(payloadStart, payloadEnd) : new Uint8Array(0),
    ext: extLen > 0 ? data.subarray(payloadEnd, extEnd) : undefined
  }
}

/* ----------------------------- 压缩 ----------------------------- */

export function compressData(algorithm: Compression, data: Uint8Array, level = 6): Uint8Array {
  if (algorithm === Compression.DEFLATE) {
    return deflateSync(data, { level: Math.max(0, Math.min(9, level)) as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 })
  }
  throw new UnsupportedCompressionError(algorithm)
}

export function decompressData(
  algorithm: Compression,
  data: Uint8Array,
  expectedLength: number,
  maxBytes: number = PROTOCOL_LIMITS.maxInflateBytes
): Uint8Array {
  if (algorithm !== Compression.DEFLATE) throw new UnsupportedCompressionError(algorithm)
  if (!Number.isSafeInteger(expectedLength) || expectedLength < 0 || expectedLength > maxBytes) {
    throw new FrameError('解压后长度超过上限', 'payload_too_large')
  }
  // 有界流式解压：累计输出超过声明长度立即中止，避免解压炸弹先全量展开再校验
  const chunks: Uint8Array[] = []
  let total = 0
  let failure: FrameError | null = null
  const inflater = new Inflate()
  inflater.ondata = (chunk: Uint8Array): void => {
    if (failure) return
    total += chunk.byteLength
    if (total > expectedLength) {
      failure = new FrameError(`解压后长度超过声明：> ${expectedLength}`)
      return
    }
    if (chunk.byteLength > 0) chunks.push(chunk)
  }
  try {
    inflater.push(data, true)
  } catch {
    if (!failure) failure = new FrameError('DEFLATE 解压失败')
  }
  if (failure) throw failure
  if (total !== expectedLength) {
    throw new FrameError(`解压后长度不符：期望 ${expectedLength}，实际 ${total}`)
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

export interface CompressOptions {
  algorithm?: Compression
  threshold?: number
  minRatio?: number
  level?: number
}

/**
 * 按协商阈值尝试压缩。压缩不划算时原样返回（帧标志保持不压缩）。
 * 是否压缩由调用方决定：这里只回答"值不值得"。
 */
export function maybeCompress(frame: Frame, options: CompressOptions = {}): Frame {
  const algorithm = options.algorithm ?? Compression.DEFLATE
  const threshold = options.threshold ?? COMPRESSION_DEFAULT_THRESHOLD
  const minRatio = options.minRatio ?? COMPRESSION_DEFAULT_MIN_RATIO
  const payload = frame.payload ?? new Uint8Array(0)
  const ext = frame.ext ?? new Uint8Array(0)
  const raw = new Uint8Array(payload.byteLength + ext.byteLength)
  raw.set(payload, 0)
  raw.set(ext, payload.byteLength)
  if (raw.byteLength < threshold) return frame
  // compMinRatio 语义：压缩后长度相对原文的最大百分比；服务端/客户端统一夹到 [10,100]，不再接受“压胀”帧
  const effectiveMinRatio = Math.max(10, Math.min(100, minRatio))
  const compressed = compressData(algorithm, raw, options.level)
  if (compressed.byteLength * 100 > raw.byteLength * effectiveMinRatio) return frame
  const extLen = ext.byteLength
  return {
    ...frame,
    payload: compressed,
    ext: undefined,
    extLen: extLen > 0 ? extLen : frame.extLen,
    uncompressedLen: raw.byteLength,
    flags: {
      ...(frame.flags ?? {}),
      compressed: true,
      hasExt: extLen > 0,
      compression: algorithm
    }
  }
}

/** 解压并还原为逻辑帧（payload 与 ext 已分离）。 */
export function inflateFrame(frame: Frame): Frame {
  if (!frame.flags?.compressed) return frame
  const algorithm = frame.flags.compression ?? Compression.NONE
  const raw = decompressData(algorithm, frame.payload ?? new Uint8Array(0), frame.uncompressedLen ?? 0)
  const extLength = frame.extLen ?? 0
  const payloadLength = raw.byteLength - extLength
  if (payloadLength < 0) throw new FrameError('解压后长度小于扩展段长度')
  return {
    ...frame,
    payload: raw.subarray(0, payloadLength),
    ext: extLength > 0 ? raw.subarray(payloadLength) : undefined,
    uncompressedLen: undefined,
    extLen: extLength || undefined,
    flags: { ...frame.flags, compressed: false, hasExt: extLength > 0 }
  }
}

/* -------------------------- 高层便捷构造 -------------------------- */

export function requestFrame(op: OpName, reqId: number, payload?: unknown, connEpoch = 0): Frame {
  return {
    type: FrameType.REQ,
    connEpoch,
    opId: OP_IDS[op],
    reqId,
    payload: payload === undefined ? new Uint8Array(0) : encodeCbor(payload),
    flags: { idempotent: false }
  }
}

export function responseFrame(reqId: number, payload: unknown, connEpoch = 0): Frame {
  return {
    type: FrameType.RES,
    connEpoch,
    reqId,
    payload: encodeCbor(payload)
  }
}

export function errorFrame(
  reqId: number,
  error: ErrorCode | number,
  message?: string,
  details?: unknown,
  connEpoch = 0
): Frame {
  const statusCode = typeof error === 'number' ? error : ERROR_IDS[error]
  const text = message ?? (typeof error === 'string' ? ERROR_MESSAGES[error] : '服务器内部错误')
  return {
    type: FrameType.RES,
    connEpoch,
    reqId,
    statusCode,
    flags: { hasStatus: true },
    payload: encodeCbor({ code: typeof error === 'string' ? error : 'internal_error', message: text, ...(details === undefined ? {} : { details }) })
  }
}

export function decodePayload(frame: Frame): unknown {
  if (!frame.payload || frame.payload.byteLength === 0) return null
  if (frame.flags?.encoding === Encoding.RAW) return frame.payload
  if (frame.flags?.encoding === Encoding.JSON) {
    return JSON.parse(new TextDecoder().decode(frame.payload))
  }
  return decodeCbor(frame.payload)
}

export function isModOp(opId: number): boolean {
  return (opId & MOD_OP_FLAG) !== 0
}

export function isStreamOp(op: OpName): boolean {
  return OP_FORMS[op] !== undefined
}
