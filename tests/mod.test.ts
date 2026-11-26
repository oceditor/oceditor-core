import { zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import {
  API_IDS,
  ModPackageError,
  capBitsOf,
  isApiAllowed,
  isDeniedApi,
  openModPackage,
  protocolV2,
  sha256Hex
} from '../src'

const encoder = new TextEncoder()

const wasmStub = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00])

function baseManifest(entryHash: string) {
  return {
    schemaVersion: 1,
    id: 'example.notes',
    name: '笔记扩展示例',
    version: '1.0.0',
    publisher: 'demo',
    minHost: '0.3.0',
    abiMajor: 1,
    capabilities: ['repoRead', 'ui', 'theme'],
    entry: { wasm: 'main.wasm', sha256: entryHash },
    locales: ['zh-CN']
  }
}

async function buildPackage(
  options: {
    manifest?: Record<string, unknown>
    extra?: Record<string, Uint8Array>
    wasm?: Uint8Array
    ui?: unknown
    theme?: unknown
  } = {}
): Promise<Uint8Array> {
  const wasm = options.wasm ?? wasmStub
  const manifest = options.manifest ?? baseManifest(await sha256Hex(wasm))
  const files: Record<string, Uint8Array> = {
    'manifest.json': encoder.encode(JSON.stringify(manifest)),
    'main.wasm': wasm,
    ...(options.extra ?? {})
  }
  if (options.ui !== undefined) files['ui/tabs.json'] = encoder.encode(JSON.stringify(options.ui))
  if (options.theme !== undefined) files['theme/tokens.json'] = encoder.encode(JSON.stringify(options.theme))
  return zipSync(files)
}

describe('模组包校验', () => {
  it('合法包可以打开并读出清单、UI 与主题', async () => {
    const ui = {
      tabs: [
        {
          id: 'notes.panel',
          titleKey: 'tabs.notes',
          icon: 'notebook',
          placement: 'project',
          view: { type: 'list', source: { kind: 'entity', entityKind: 'character' }, fields: ['name'] }
        }
      ],
      commands: [{ id: 'notes.export', titleKey: 'commands.export', action: { type: 'call', name: 'exportNotes' } }]
    }
    const bytes = await buildPackage({ ui, theme: { accent: '#ff5500' } })
    const mod = await openModPackage(bytes)
    expect(mod.manifest.id).toBe('example.notes')
    expect(mod.ui.tabs[0]?.id).toBe('notes.panel')
    expect(mod.theme.accent).toBe('#ff5500')
    expect(mod.sha256).toMatch(/^[a-f0-9]{64}$/)
    expect(mod.wasm.byteLength).toBe(wasmStub.byteLength)
  })

  it('拒绝路径穿越', async () => {
    const bytes = await buildPackage({ extra: { '../evil.js': encoder.encode('x') } })
    await expect(openModPackage(bytes)).rejects.toBeInstanceOf(ModPackageError)
  })

  it('拒绝入口哈希不匹配', async () => {
    const bytes = await buildPackage({
      manifest: baseManifest('0'.repeat(64))
    })
    await expect(openModPackage(bytes)).rejects.toThrow(/sha256/)
  })

  it('拒绝非 wasm 入口', async () => {
    const fake = encoder.encode('not wasm at all')
    const bytes = await buildPackage({ wasm: fake })
    await expect(openModPackage(bytes)).rejects.toThrow(/WebAssembly/)
  })

  it('拒绝压缩比异常（zip bomb）', async () => {
    const huge = new Uint8Array(2 * 1024 * 1024)
    huge.set([0x00, 0x61, 0x73, 0x6d])
    const bytes = await buildPackage({ wasm: huge })
    await expect(openModPackage(bytes)).rejects.toThrow(/zip bomb/)
  })

  it('拒绝非法清单 ID', async () => {
    const wasm = wasmStub
    const manifest = { ...baseManifest(await sha256Hex(wasm)), id: 'Bad Id' }
    const bytes = await buildPackage({ manifest, wasm })
    await expect(openModPackage(bytes)).rejects.toThrow(/清单校验失败/)
  })

  it('拒绝覆盖未授权主题 token', async () => {
    const bytes = await buildPackage({ theme: { 'shadow-root': 'x' } })
    await expect(openModPackage(bytes)).rejects.toThrow(/主题 token/)
  })

  it('拒绝不支持的 ABI 版本', async () => {
    const wasm = wasmStub
    const manifest = { ...baseManifest(await sha256Hex(wasm)), abiMajor: 2 }
    const bytes = await buildPackage({ manifest, wasm })
    await expect(openModPackage(bytes)).rejects.toThrow(/清单校验失败|ABI/)
  })
})

describe('能力白名单', () => {
  const readApi = API_IDS['repo.getProject'] ?? -1
  const writeApi = API_IDS['repo.commit'] ?? -1

  it('默认拒绝未授予的能力', () => {
    expect(isApiAllowed(['repoRead'], readApi)).toBe(true)
    expect(isApiAllowed(['repoRead'], writeApi)).toBe(false)
    expect(isApiAllowed([], writeApi)).toBe(false)
  })

  it('能力位可汇总为握手用的 capBits', () => {
    const bits = capBitsOf(['repoRead', 'ui'])
    expect(bits & 1).toBe(1)
    expect(bits & 128).toBe(128)
  })

  it('系统级能力在负白名单里', () => {
    expect(isDeniedApi('filesystem.write')).toBe(true)
    expect(isDeniedApi('process.spawn')).toBe(true)
    expect(isDeniedApi('repo.commit')).toBe(false)
  })

  it('协议错误码与帧常量可用', () => {
    expect(protocolV2.ERROR_IDS.asset_in_use).toBe(23)
    expect(protocolV2.PROTOCOL_LIMITS.chunkSize).toBe(262144)
  })
})
