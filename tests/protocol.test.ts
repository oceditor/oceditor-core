import { describe, expect, it } from 'vitest'
import {
  CHUNK_FRAME_TYPE,
  MAX_WS_FRAME_BYTES,
  decodeChunkFrame,
  encodeChunkFrame
} from '../src/protocol'

describe('protocol chunk frame', () => {
  it('编码后可原样解码', () => {
    const payload = new Uint8Array([1, 2, 3, 4, 5])
    const frame = encodeChunkFrame({ id: 'req_abc', seq: 3 }, payload)
    expect(frame[0]).toBe(CHUNK_FRAME_TYPE)
    const decoded = decodeChunkFrame(frame)
    expect(decoded?.header).toEqual({ id: 'req_abc', seq: 3 })
    expect(Array.from(decoded?.payload ?? [])).toEqual([1, 2, 3, 4, 5])
  })

  it('支持长 id 与空载荷', () => {
    const id = `req_${'x'.repeat(60)}`
    const decoded = decodeChunkFrame(encodeChunkFrame({ id, seq: 0 }, new Uint8Array()))
    expect(decoded?.header.id).toBe(id)
    expect(decoded?.payload.byteLength).toBe(0)
  })

  it('拒绝非法帧', () => {
    expect(decodeChunkFrame(new Uint8Array())).toBeNull()
    expect(decodeChunkFrame(new Uint8Array([CHUNK_FRAME_TYPE, 0, 0, 0, 2, 123]))).toBeNull()
    expect(decodeChunkFrame(new Uint8Array([0x02, 0, 0, 0, 0]))).toBeNull()

    const badHeader = new TextEncoder().encode('{"id":1,"seq":0}')
    const frame = new Uint8Array(5 + badHeader.byteLength)
    frame[0] = CHUNK_FRAME_TYPE
    new DataView(frame.buffer).setUint32(1, badHeader.byteLength)
    frame.set(badHeader, 5)
    expect(decodeChunkFrame(frame)).toBeNull()
  })

  it('单帧上限常量大于分片大小', () => {
    expect(MAX_WS_FRAME_BYTES).toBeGreaterThan(256 * 1024)
  })
})
