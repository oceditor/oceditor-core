import { unzipSync } from 'fflate'
import { sha256Hex } from '../utils/hash'
import { MOD_ABI_MAJOR, THEME_TOKENS } from '../protocol/v2/generated/modAbi'
import { ModManifestSchema, ModThemeSchema, ModUiSchema, type ModManifest, type ModTheme, type ModUi } from './manifest'

export const MOD_PACKAGE_LIMITS = {
  maxCompressedBytes: 16 * 1024 * 1024,
  maxTotalBytes: 32 * 1024 * 1024,
  maxRatio: 100,
  maxFiles: 256
} as const

const WASM_MAGIC = [0x00, 0x61, 0x73, 0x6d]
const decoder = new TextDecoder()

export class ModPackageError extends Error {
  readonly code = 'invalid_package'

  constructor(message: string) {
    super(message)
    this.name = 'ModPackageError'
  }
}

export interface ModPackage {
  manifest: ModManifest
  ui: ModUi
  theme: ModTheme
  files: Record<string, Uint8Array>
  wasm: Uint8Array
  /** 整个 .ocmod 的 sha256，用于锁文件与审计。 */
  sha256: string
  totalBytes: number
}

function assertSafePath(path: string): void {
  if (path.length === 0 || path.length > 200) throw new ModPackageError('模组包包含非法路径')
  if (path.startsWith('/') || path.startsWith('\\')) throw new ModPackageError('模组包包含绝对路径')
  if (path.includes('\\') || path.includes(':')) throw new ModPackageError('模组包路径包含非法字符')
  const segments = path.split('/')
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    throw new ModPackageError('模组包路径包含越界片段')
  }
}

function parseJsonFile<T>(files: Record<string, Uint8Array>, path: string, label: string): T {
  const bytes = files[path]
  if (!bytes) throw new ModPackageError(`缺少 ${path}`)
  try {
    return JSON.parse(decoder.decode(bytes)) as T
  } catch {
    throw new ModPackageError(`${label} 不是合法 JSON`)
  }
}

/**
 * 打开并校验 .ocmod：解压上限、路径穿越、清单、ABI、入口哈希与声明式 UI。
 * 只做纯内存校验，不写盘；安装器负责落盘与锁文件。
 */
export async function openModPackage(bytes: Uint8Array): Promise<ModPackage> {
  if (bytes.byteLength === 0) throw new ModPackageError('模组包为空')
  if (bytes.byteLength > MOD_PACKAGE_LIMITS.maxCompressedBytes) {
    throw new ModPackageError('模组包超过压缩体积上限')
  }

  let files: Record<string, Uint8Array>
  try {
    files = unzipSync(bytes)
  } catch {
    throw new ModPackageError('.ocmod 不是合法的 ZIP 包')
  }

  const entries = Object.entries(files)
  if (entries.length === 0) throw new ModPackageError('模组包没有文件')
  if (entries.length > MOD_PACKAGE_LIMITS.maxFiles) throw new ModPackageError('模组包文件数超过上限')

  let totalBytes = 0
  for (const [path, content] of entries) {
    assertSafePath(path)
    totalBytes += content.byteLength
  }
  if (totalBytes > MOD_PACKAGE_LIMITS.maxTotalBytes) throw new ModPackageError('模组包解压体积超过上限')
  if (totalBytes / bytes.byteLength > MOD_PACKAGE_LIMITS.maxRatio) {
    throw new ModPackageError('模组包压缩比异常（疑似 zip bomb）')
  }

  const manifestResult = ModManifestSchema.safeParse(parseJsonFile(files, 'manifest.json', 'manifest.json'))
  if (!manifestResult.success) {
    throw new ModPackageError(`清单校验失败：${manifestResult.error.issues[0]?.message ?? '未知错误'}`)
  }
  const manifest = manifestResult.data
  if (manifest.abiMajor !== MOD_ABI_MAJOR) {
    throw new ModPackageError(`模组 ABI 版本不匹配：需要 ${MOD_ABI_MAJOR}，实际 ${manifest.abiMajor}`)
  }
  if (manifest.capabilities.includes('modData') && !manifest.data?.sql) {
    throw new ModPackageError('声明 modData 能力时必须同时声明 data.sql.mode')
  }

  const wasm = files[manifest.entry.wasm]
  if (!wasm) throw new ModPackageError(`缺少入口文件 ${manifest.entry.wasm}`)
  if (wasm.byteLength < WASM_MAGIC.length || WASM_MAGIC.some((byte, index) => wasm[index] !== byte)) {
    throw new ModPackageError('入口文件不是合法的 WebAssembly 模块')
  }
  const actualHash = await sha256Hex(wasm)
  if (actualHash !== manifest.entry.sha256) {
    throw new ModPackageError('入口文件 sha256 与清单不一致')
  }

  const ui = files['ui/tabs.json']
    ? ModUiSchema.parse(parseJsonFile(files, 'ui/tabs.json', 'ui/tabs.json'))
    : { tabs: [], commands: [] }

  const themeResult = files['theme/tokens.json']
    ? ModThemeSchema.safeParse(parseJsonFile(files, 'theme/tokens.json', 'theme/tokens.json'))
    : { success: true as const, data: {} as ModTheme }
  if (!themeResult.success) throw new ModPackageError('theme/tokens.json 校验失败')
  for (const key of Object.keys(themeResult.data)) {
    if (!(THEME_TOKENS as readonly string[]).includes(key)) {
      throw new ModPackageError(`不允许覆盖主题 token：${key}`)
    }
  }

  return {
    manifest,
    ui,
    theme: themeResult.data,
    files,
    wasm,
    sha256: await sha256Hex(bytes),
    totalBytes
  }
}
