import { API_IDS, MOD_ABI_MAJOR } from '../protocol/v2/generated/modAbi'
import { isApiAllowed } from './capabilities'
import type { CapabilityName } from './manifest'

/** 单次 oc_call 的宿主结果。 */
export interface ModCallResult {
  /** 写入 guest outPtr 的字节；空数组表示成功且无返回。 */
  body: Uint8Array
}

export type ModApiHandler = (request: Uint8Array) => ModCallResult | Promise<ModCallResult>

export interface ModHostOptions {
  /** 已授予的能力名。默认拒绝：未授予的能力一律返回 -1。 */
  granted: readonly CapabilityName[]
  /** 按 apiId 分发的处理函数；缺省时已授权 apiId 返回空成功。 */
  handlers?: Readonly<Record<number, ModApiHandler>>
  onLog?: (level: number, message: Uint8Array) => void
  onEmit?: (topic: Uint8Array, payload: Uint8Array) => void
  nowMs?: () => bigint
  randomBytes?: (length: number) => Uint8Array
  /** 单次事件墙钟上限（毫秒），超限即抛错并终止实例。 */
  wallClockMs?: number
}

export interface ModCallRecord {
  apiId: number
  bodyHex: string
  ret: number
}

// 不依赖 DOM lib 的最小 WebAssembly 结构类型（服务端 typecheck 也可能经过本文件）。
interface WasmMemoryLike {
  buffer: ArrayBuffer
}

interface WasmInstanceLike {
  exports: Record<string, unknown>
}

interface WasmApi {
  instantiate(
    bytes: Uint8Array,
    imports: Record<string, unknown>
  ): Promise<WasmInstanceLike | { instance: WasmInstanceLike }>
}

const wasm = (globalThis as unknown as { WebAssembly: WasmApi }).WebAssembly

const KNOWN_API_IDS = new Set<number>(Object.values(API_IDS))

function toHex(bytes: Uint8Array): string {
  let out = ''
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0')
  return out
}

function decodeResult(value: bigint): { ptr: number; len: number } {
  return { ptr: Number(value >> 32n), len: Number(value & 0xffffffffn) }
}

/**
 * 基于 WebAssembly API 的模组宿主（浏览器 / Node / WebView 共用）。
 * 与 C# Wasmtime 宿主、Android Chicory 宿主遵守同一份 mod-abi.yaml。
 */
export class WasmModHost {
  readonly logs: { level: number; message: Uint8Array }[] = []
  readonly calls: ModCallRecord[] = []
  readonly emits: { topic: Uint8Array; payload: Uint8Array }[] = []

  private pending: Uint8Array | null = null
  private stopped = false
  private nextToken = 1

  private constructor(
    private readonly instance: WasmInstanceLike,
    private readonly options: ModHostOptions
  ) {}

  static async load(source: Uint8Array | ArrayBuffer, options: ModHostOptions): Promise<WasmModHost> {
    const bytes = source instanceof Uint8Array ? source : new Uint8Array(source)
    const ref: { host: WasmModHost | null } = { host: null }
    const imports = WasmModHost.buildImports(ref, options)
    const instantiated = await wasm.instantiate(bytes, imports)
    // 浏览器对 bufferSource 返回 Instance；Node 返回 { module, instance }，两种都要支持。
    const instance = 'instance' in instantiated ? instantiated.instance : instantiated
    const host = new WasmModHost(instance, options)
    ref.host = host
    host.assertExports()
    return host
  }

  get abiVersion(): number {
    return (this.fn('oc_abi_version') as () => number)()
  }

  private fn(name: string): unknown {
    const value = this.instance.exports[name]
    if (typeof value !== 'function') throw new Error(`模组缺少导出：${name}`)
    return value
  }

  private assertExports(): void {
    for (const name of [
      'memory',
      'oc_abi_version',
      'oc_alloc',
      'oc_free',
      'oc_start',
      'oc_on_event',
      'oc_take_result',
      'oc_on_resume',
      'oc_stop'
    ]) {
      if (this.instance.exports[name] === undefined) throw new Error(`模组缺少导出：${name}`)
    }
    const version = (this.instance.exports.oc_abi_version as () => number)()
    if (version !== MOD_ABI_MAJOR) throw new Error(`ABI 主版本不匹配：guest=${version} host=${MOD_ABI_MAJOR}`)
  }

  private memory(): WasmMemoryLike {
    return this.instance.exports.memory as WasmMemoryLike
  }

  private view(): DataView {
    return new DataView(this.memory().buffer)
  }


  private checkRange(ptr: number, len: number): void {
    if (ptr < 0 || len < 0 || ptr + len > this.memory().buffer.byteLength) {
      throw new Error(`guest 内存越界：ptr=${ptr} len=${len}`)
    }
  }

  read(ptr: number, len: number): Uint8Array {
    this.checkRange(ptr, len)
    return new Uint8Array(this.memory().buffer, ptr, len).slice()
  }

  write(ptr: number, bytes: Uint8Array): void {
    this.checkRange(ptr, bytes.length)
    new Uint8Array(this.memory().buffer, ptr, bytes.length).set(bytes)
  }

  alloc(size: number): number {
    return (this.instance.exports.oc_alloc as (size: number) => number)(size)
  }

  free(ptr: number, size: number): void {
    ;(this.instance.exports.oc_free as (ptr: number, size: number) => void)(ptr, size)
  }

  private withDeadline<T>(label: string, action: () => T): T {
    const started = Date.now()
    const result = action()
    const elapsed = Date.now() - started
    const limit = this.options.wallClockMs ?? 2000
    if (elapsed > limit) throw new Error(`模组 ${label} 超过墙钟上限：${elapsed}ms > ${limit}ms`)
    return result
  }

  private static buildImports(
    ref: { host: WasmModHost | null },
    options: ModHostOptions
  ): Record<string, unknown> {
    const host = (): WasmModHost => {
      if (!ref.host) throw new Error('宿主尚未初始化')
      return ref.host
    }
    return {
      oceditor: {
        oc_call(apiId: number, reqPtr: number, reqLen: number, outPtr: number, outCap: number): number {
          return host().handleCall(apiId, reqPtr, reqLen, outPtr, outCap)
        },
        oc_log(level: number, ptr: number, len: number): number {
          const instance = host()
          const message = instance.read(ptr, len)
          instance.logs.push({ level, message })
          options.onLog?.(level, message)
          return 0
        },
        oc_now_ms(): bigint {
          return options.nowMs ? options.nowMs() : BigInt(Date.now())
        },
        oc_emit(topicPtr: number, topicLen: number, payloadPtr: number, payloadLen: number): number {
          const instance = host()
          const topic = instance.read(topicPtr, topicLen)
          const payload = instance.read(payloadPtr, payloadLen)
          instance.emits.push({ topic, payload })
          options.onEmit?.(topic, payload)
          return 0
        },
        oc_rand(ptr: number, len: number): number {
          const bytes = options.randomBytes ? options.randomBytes(len) : new Uint8Array(len)
          host().write(ptr, bytes)
          return len
        }
      }
    }
  }

  private handleCall(apiId: number, reqPtr: number, reqLen: number, outPtr: number, outCap: number): number {
    if (apiId >>> 0 !== apiId) return -2
    const request = this.read(reqPtr, reqLen)
    if (!KNOWN_API_IDS.has(apiId) || !isApiAllowed(this.options.granted, apiId)) {
      this.calls.push({ apiId, bodyHex: toHex(request), ret: -1 })
      return -1
    }
    const handler = this.options.handlers?.[apiId]
    const result = handler ? handler(request) : { body: new Uint8Array(0) }
    if (result instanceof Promise) {
      // 同步 ABI + 异步宿主：先回 PENDING，完成后再走 oc_on_resume 续体。
      const token = this.nextToken++
      this.calls.push({ apiId, bodyHex: toHex(request), ret: -3 })
      void result.then((settled) => this.resumeFromHost(token, apiId, toHex(request), settled.body))
      return -3
    }
    if (result.body.length > outCap) {
      this.pending = result.body
      this.calls.push({ apiId, bodyHex: toHex(request), ret: -4 })
      return -4
    }
    if (result.body.length > 0) this.write(outPtr, result.body)
    this.calls.push({ apiId, bodyHex: toHex(request), ret: result.body.length })
    return result.body.length
  }

  private resumeFromHost(token: number, apiId: number, bodyHex: string, body: Uint8Array): void {
    if (this.stopped) return
    const ptr = this.alloc(Math.max(body.length, 1))
    if (body.length > 0) this.write(ptr, body)
    const ret = (this.instance.exports.oc_on_resume as (token: number, ptr: number, len: number) => number)(
      token,
      ptr,
      body.length
    )
    this.calls.push({ apiId, bodyHex, ret })
    this.free(ptr, Math.max(body.length, 1))
  }

  start(cfg: Uint8Array = new Uint8Array(0)): number {
    const ptr = this.alloc(Math.max(cfg.length, 1))
    if (cfg.length > 0) this.write(ptr, cfg)
    return this.withDeadline('oc_start', () =>
      (this.instance.exports.oc_start as (ptr: number, len: number) => number)(ptr, cfg.length)
    )
  }

  /** 按 mod-abi.yaml 编码事件帧：u8 kind | u32 LE bodyLen | body。 */
  event(kind: number, body: Uint8Array = new Uint8Array(0)): { ret: number; result: Uint8Array } {
    const frame = new Uint8Array(5 + body.length)
    frame[0] = kind
    new DataView(frame.buffer).setUint32(1, body.length, true)
    frame.set(body, 5)
    const ptr = this.alloc(frame.length)
    this.write(ptr, frame)
    const ret = this.withDeadline('oc_on_event', () =>
      (this.instance.exports.oc_on_event as (ptr: number, len: number) => number)(ptr, frame.length)
    )
    const result = this.takeResult()
    this.free(ptr, frame.length)
    return { ret, result }
  }

  resume(token: number, body: Uint8Array = new Uint8Array(0)): { ret: number; result: Uint8Array } {
    const ptr = this.alloc(Math.max(body.length, 1))
    if (body.length > 0) this.write(ptr, body)
    const ret = this.withDeadline('oc_on_resume', () =>
      (this.instance.exports.oc_on_resume as (token: number, ptr: number, len: number) => number)(
        token,
        ptr,
        body.length
      )
    )
    const result = this.takeResult()
    this.free(ptr, Math.max(body.length, 1))
    return { ret, result }
  }

  takeResult(): Uint8Array {
    if (this.pending) {
      const buffered = this.pending
      this.pending = null
      return buffered
    }
    const packed = BigInt((this.instance.exports.oc_take_result as () => bigint)())
    if (packed === 0n) return new Uint8Array(0)
    const { ptr, len } = decodeResult(packed)
    if (len === 0) return new Uint8Array(0)
    return this.read(ptr, len)
  }

  stop(): void {
    if (this.stopped) return
    this.stopped = true
    this.withDeadline('oc_stop', () => {
      ;(this.instance.exports.oc_stop as () => void)()
    })
  }
}

export { toHex as bytesToHex }
