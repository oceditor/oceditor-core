import { sha256Hex } from '../utils/hash'
import type { ModPackage } from './package'

export const MOD_SIGNATURE_ALG = 'ed25519'
/** 签名载荷的版本号，参与规范化 JSON，避免不同语义的载荷互相验证通过。 */
export const MOD_SIGNATURE_PAYLOAD_VERSION = 1

export type ModSignatureErrorCode = 'signature_malformed' | 'crypto_unavailable'

export class ModSignatureError extends Error {
  readonly code: ModSignatureErrorCode

  constructor(code: ModSignatureErrorCode, message: string) {
    super(message)
    this.name = 'ModSignatureError'
    this.code = code
  }
}

const HEX_PATTERN = /^[0-9a-f]+$/i

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 规范化 JSON：对象键递归排序、无空白，数组保持顺序。
 * 签名双方的字节必须完全一致，因此不使用 JSON.stringify 的默认键序。
 */
export function canonicalJson(value: unknown): string {
  if (value === null) return 'null'
  if (typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new ModSignatureError('signature_malformed', '数字必须是有限值')
    return JSON.stringify(value)
  }
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`
  if (isPlainObject(value)) {
    const keys = Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort()
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`
  }
  throw new ModSignatureError('signature_malformed', `无法规范化的值类型：${typeof value}`)
}

function hexToBytes(hex: string): Uint8Array {
  if (hex.length === 0 || hex.length % 2 !== 0 || !HEX_PATTERN.test(hex)) {
    throw new ModSignatureError('signature_malformed', '签名或公钥不是合法的十六进制')
  }
  const bytes = new Uint8Array(hex.length / 2)
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16)
  }
  return bytes
}

/** 解析 `ed25519:<hex>`（兼容裸 hex）；格式错误时抛出 ModSignatureError。 */
export function parseModSignature(value: string): string {
  const trimmed = value.trim()
  const separator = trimmed.indexOf(':')
  if (separator > 0) {
    const alg = trimmed.slice(0, separator).toLowerCase()
    if (alg !== MOD_SIGNATURE_ALG) {
      throw new ModSignatureError('signature_malformed', `不支持的签名算法：${alg}`)
    }
    return trimmed.slice(separator + 1)
  }
  return trimmed
}

/** 规范化公钥：`ed25519:<hex>` 或裸 hex。 */
export function normalizePublicKey(value: string): string {
  return parseModSignature(value).toLowerCase()
}

/**
 * 签名载荷 = 规范化 JSON：
 * `{ v: 1, manifest: <去掉 signature 的清单>, files: { <路径>: <sha256> } }`
 * `manifest.json` 自身不进入 files（清单已随载荷签名），其余条目全部计入。
 */
export async function buildModSigningPayload(
  pkg: Pick<ModPackage, 'manifest' | 'files'>
): Promise<Uint8Array> {
  const hashes: Record<string, string> = {}
  for (const [path, bytes] of Object.entries(pkg.files)) {
    if (path === 'manifest.json') continue
    hashes[path] = await sha256Hex(bytes)
  }
  const { signature: _signature, ...unsignedManifest } = pkg.manifest
  return new TextEncoder().encode(
    canonicalJson({
      v: MOD_SIGNATURE_PAYLOAD_VERSION,
      manifest: unsignedManifest,
      files: hashes
    })
  )
}

/** 把任意字节视图复制到独占 ArrayBuffer，满足 WebCrypto 的 BufferSource 类型。 */
export function toBufferSource(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}

/** 用 Ed25519 公钥校验签名；缺少 WebCrypto 时抛出 crypto_unavailable。 */
export async function verifyEd25519(
  publicKeyHex: string,
  signatureHex: string,
  payload: Uint8Array
): Promise<boolean> {
  const subtle = globalThis.crypto?.subtle
  if (!subtle) throw new ModSignatureError('crypto_unavailable', '当前运行环境不支持 WebCrypto')
  const keyBytes = hexToBytes(normalizePublicKey(publicKeyHex))
  const signatureBytes = hexToBytes(parseModSignature(signatureHex))
  if (keyBytes.length !== 32) throw new ModSignatureError('signature_malformed', 'Ed25519 公钥必须是 32 字节')
  if (signatureBytes.length !== 64) {
    throw new ModSignatureError('signature_malformed', 'Ed25519 签名必须是 64 字节')
  }
  try {
    const key = await subtle.importKey('raw', toBufferSource(keyBytes), { name: 'Ed25519' }, false, [
      'verify'
    ])
    return await subtle.verify(
      { name: 'Ed25519' },
      key,
      toBufferSource(signatureBytes),
      toBufferSource(payload)
    )
  } catch {
    return false
  }
}
