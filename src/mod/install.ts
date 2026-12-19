import type { CapabilityName, ModData, ModManifest, ModTheme, ModTab, ModCommand } from './manifest'
import type { ModPackage } from './package'
import { buildModSigningPayload, normalizePublicKey, parseModSignature, verifyEd25519 } from './signature'

/** 安装记录（等价于锁文件的一行）：写 id/version/哈希/授权能力，支持禁用与卸载。 */
export const MOD_RECORD_SCHEMA_VERSION = 1

export type ModTrustLevel = 'verified' | 'developer'

export type ModTrustErrorCode =
  | 'publisher_revoked'
  | 'publisher_untrusted'
  | 'signature_invalid'
  | 'signature_malformed'
  | 'unsigned_mod'

export class ModTrustError extends Error {
  readonly code: ModTrustErrorCode

  constructor(code: ModTrustErrorCode, message: string) {
    super(message)
    this.name = 'ModTrustError'
    this.code = code
  }
}

export interface ModTrustPolicy {
  /** publisher → Ed25519 公钥（hex 或 `ed25519:<hex>`）。 */
  publishers?: Readonly<Record<string, string>>
  revokedPublishers?: readonly string[]
  /** 允许未签名 / 公钥未知的模组以开发者模式安装。 */
  developerMode?: boolean
}

export interface InstalledModRecord {
  schemaVersion: typeof MOD_RECORD_SCHEMA_VERSION
  id: string
  name: string
  version: string
  publisher: string
  abiMajor: number
  capabilities: CapabilityName[]
  data?: ModData
  trust: ModTrustLevel
  /** 整个 .ocmod 的 sha256，用于审计与去重。 */
  sha256: string
  wasmSha256: string
  entryWasm: string
  sizeBytes: number
  installedAt: string
  enabled: boolean
  tabs: ModTab[]
  commands: ModCommand[]
  theme: ModTheme
  /** 超限或加载失败时的原因；有值时 enabled 必为 false。 */
  disabledReason?: string
}

/**
 * 安装前的信任判定：
 * - 吊销列表中的 publisher 永远拒绝；
 * - 已签名：必须命中可信公钥并通过校验；公钥未知时仅开发者模式放行；
 * - 未签名：仅开发者模式放行。
 */
export async function assessModTrust(
  pkg: Pick<ModPackage, 'manifest' | 'files'>,
  policy: ModTrustPolicy = {}
): Promise<ModTrustLevel> {
  const { manifest } = pkg
  const revoked = policy.revokedPublishers ?? []
  if (revoked.includes(manifest.publisher)) {
    throw new ModTrustError('publisher_revoked', `发布者 ${manifest.publisher} 已被吊销`)
  }

  if (!manifest.signature) {
    if (policy.developerMode) return 'developer'
    throw new ModTrustError('unsigned_mod', '模组未签名；请开启开发者模式或使用已签名发行包')
  }

  const publicKey = policy.publishers?.[manifest.publisher]
  if (!publicKey) {
    if (policy.developerMode) return 'developer'
    throw new ModTrustError(
      'publisher_untrusted',
      `发布者 ${manifest.publisher} 不在可信名单中（公钥未知）`
    )
  }

  let signatureHex: string
  try {
    signatureHex = parseModSignature(manifest.signature)
    normalizePublicKey(publicKey)
  } catch (error) {
    throw new ModTrustError(
      'signature_malformed',
      error instanceof Error ? error.message : '签名字段格式错误'
    )
  }

  const payload = await buildModSigningPayload(pkg)
  const valid = await verifyEd25519(publicKey, signatureHex, payload)
  if (!valid) throw new ModTrustError('signature_invalid', '模组签名校验未通过')
  return 'verified'
}

export function createInstalledModRecord(
  pkg: ModPackage,
  trust: ModTrustLevel,
  installedAt: string = new Date().toISOString()
): InstalledModRecord {
  return {
    schemaVersion: MOD_RECORD_SCHEMA_VERSION,
    id: pkg.manifest.id,
    name: pkg.manifest.name,
    version: pkg.manifest.version,
    publisher: pkg.manifest.publisher,
    abiMajor: pkg.manifest.abiMajor,
    capabilities: [...pkg.manifest.capabilities],
    ...(pkg.manifest.data ? { data: pkg.manifest.data } : {}),
    trust,
    sha256: pkg.sha256,
    wasmSha256: pkg.manifest.entry.sha256,
    entryWasm: pkg.manifest.entry.wasm,
    sizeBytes: pkg.totalBytes,
    installedAt,
    enabled: true,
    tabs: [...pkg.ui.tabs],
    commands: [...pkg.ui.commands],
    theme: { ...pkg.theme }
  }
}

/** 增量安装：同 id 覆盖旧版本，保留原安装记录里的启用状态。 */
export function mergeInstalledModRecord(
  previous: InstalledModRecord | null,
  next: InstalledModRecord
): InstalledModRecord {
  if (!previous) return next
  return { ...next, enabled: previous.enabled }
}

export type { ModManifest, ModTab, ModCommand, ModTheme }
