import { zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import {
  CommitHookPatchSchema,
  ModTrustError,
  applyCommitHookPatch,
  assessModTrust,
  buildCommitHookBody,
  buildModSigningPayload,
  canonicalJson,
  createInstalledModRecord,
  openModPackage,
  parseCommitHookPatch,
  sha256Hex,
  toBufferSource,
  type CommitBatch
} from '../src'

const encoder = new TextEncoder()
const wasmStub = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00])

function hex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

async function generateEd25519(): Promise<{ publicKey: string; privateKey: CryptoKey }> {
  const pair = (await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify'])) as CryptoKeyPair
  const raw = await crypto.subtle.exportKey('raw', pair.publicKey)
  return { publicKey: hex(new Uint8Array(raw)), privateKey: pair.privateKey }
}

function manifest(entryHash: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    id: 'example.notes',
    name: '笔记扩展示例',
    version: '1.0.0',
    publisher: 'demo',
    minHost: '0.3.0',
    abiMajor: 1,
    capabilities: ['repoRead', 'ui'],
    entry: { wasm: 'main.wasm', sha256: entryHash },
    ...extra
  }
}

function packageBytes(manifestValue: Record<string, unknown>): Uint8Array {
  return zipSync({
    'manifest.json': encoder.encode(JSON.stringify(manifestValue)),
    'main.wasm': wasmStub
  })
}

async function signedPackage(): Promise<{
  bytes: Uint8Array
  publicKey: string
  publisher: string
}> {
  const { publicKey, privateKey } = await generateEd25519()
  const unsigned = manifest(await sha256Hex(wasmStub))
  const draft = await openModPackage(packageBytes(unsigned))
  const payload = await buildModSigningPayload(draft)
  const signatureBytes = new Uint8Array(
    await crypto.subtle.sign('Ed25519', privateKey, toBufferSource(payload))
  )
  const bytes = packageBytes({
    ...unsigned,
    signature: `ed25519:${hex(signatureBytes)}`
  })
  return { bytes, publicKey, publisher: 'demo' }
}

describe('签名载荷', () => {
  it('规范化 JSON 对键序稳定', () => {
    expect(canonicalJson({ b: 1, a: [{ d: 2, c: 3 }] })).toBe('{"a":[{"c":3,"d":2}],"b":1}')
  })

  it('签名载荷排除 manifest.json 与 signature 字段', async () => {
    const unsigned = manifest(await sha256Hex(wasmStub), { signature: 'ed25519:deadbeef' })
    const pkg = await openModPackage(packageBytes(unsigned))
    const payload = new TextDecoder().decode(await buildModSigningPayload(pkg))
    expect(payload).not.toContain('manifest.json')
    expect(payload).not.toContain('deadbeef')
    expect(payload).toContain(await sha256Hex(wasmStub))
  })
})

describe('安装信任策略', () => {
  it('可信发布者的有效签名判定为 verified', async () => {
    const { bytes, publicKey, publisher } = await signedPackage()
    const pkg = await openModPackage(bytes)
    const trust = await assessModTrust(pkg, { publishers: { [publisher]: publicKey } })
    expect(trust).toBe('verified')
    const record = createInstalledModRecord(pkg, trust, '2026-01-01T00:00:00.000Z')
    expect(record.enabled).toBe(true)
    expect(record.sha256).toBe(pkg.sha256)
    expect(record.trust).toBe('verified')
  })

  it('篡改条目导致签名无效', async () => {
    const { bytes, publicKey, publisher } = await signedPackage()
    const pkg = await openModPackage(bytes)
    const tampered = { ...pkg, files: { ...pkg.files, 'extra.txt': encoder.encode('x') } }
    await expect(assessModTrust(tampered, { publishers: { [publisher]: publicKey } })).rejects.toThrow(
      /签名校验未通过/
    )
  })

  it('公钥未知时需开发者模式', async () => {
    const { bytes } = await signedPackage()
    const pkg = await openModPackage(bytes)
    await expect(assessModTrust(pkg, {})).rejects.toBeInstanceOf(ModTrustError)
    await expect(assessModTrust(pkg, { developerMode: true })).resolves.toBe('developer')
  })

  it('未签名模组仅开发者模式可装', async () => {
    const pkg = await openModPackage(packageBytes(manifest(await sha256Hex(wasmStub))))
    await expect(assessModTrust(pkg, {})).rejects.toThrow(/未签名/)
    await expect(assessModTrust(pkg, { developerMode: true })).resolves.toBe('developer')
  })

  it('吊销的发布者即使签名有效也拒绝', async () => {
    const { bytes, publicKey, publisher } = await signedPackage()
    const pkg = await openModPackage(bytes)
    await expect(
      assessModTrust(pkg, {
        publishers: { [publisher]: publicKey },
        revokedPublishers: [publisher],
        developerMode: true
      })
    ).rejects.toThrow(/吊销/)
  })

  it('声明未登记能力的模组在打开阶段即拒绝', async () => {
    const bytes = packageBytes(
      manifest(await sha256Hex(wasmStub), { capabilities: ['filesystem.write'] })
    )
    await expect(openModPackage(bytes)).rejects.toThrow(/清单校验失败/)
  })
})

describe('commit.before 钩子', () => {
  const batch: CommitBatch = {
    baseRevision: 7,
    puts: [],
    deletes: [],
    settings: { locale: 'zh-CN' }
  }

  it('空结果表示不改写', () => {
    expect(parseCommitHookPatch(new Uint8Array(0))).toBeNull()
    expect(applyCommitHookPatch(batch, null)).toMatchObject({ aborted: false })
  })

  it('补丁可追加实体、合并设置并覆盖同名 put', () => {
    const body = buildCommitHookBody(batch, 'p1')
    expect(JSON.parse(new TextDecoder().decode(body))).toMatchObject({
      v: 1,
      event: 'commit.before',
      projectId: 'p1',
      baseRevision: 7
    })

    const patch = CommitHookPatchSchema.parse({
      v: 1,
      settings: { autoPurgeTrash: true },
      puts: [
        {
          kind: 'character',
          entity: {
            id: 'chr_abc123',
            name: '示例',
            aliases: [],
            tagline: '',
            summary: '',
            fields: {},
            bio: { type: 'doc', content: [] },
            bioText: '',
            gallery: [],
            tags: [],
            status: 'draft',
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
            revision: 0
          }
        }
      ]
    })
    const outcome = applyCommitHookPatch(batch, patch)
    expect(outcome.batch.puts).toHaveLength(1)
    expect(outcome.batch.settings).toMatchObject({ autoPurgeTrash: true })
  })

  it('非法实体被丢弃，abort 可中止提交', () => {
    const patch = CommitHookPatchSchema.parse({
      v: 1,
      puts: [{ kind: 'character', entity: { id: 'broken' } }]
    })
    expect(applyCommitHookPatch(batch, patch).batch.puts).toHaveLength(0)

    const aborted = applyCommitHookPatch(batch, { v: 1, abort: true, reason: '规范检查未通过' })
    expect(aborted.aborted).toBe(true)
    expect(aborted.reason).toBe('规范检查未通过')
  })

  it('删除项会从 puts 中移除同名实体', () => {
    const patch = CommitHookPatchSchema.parse({
      v: 1,
      deletes: [{ kind: 'character', id: 'chr_abc123' }]
    })
    const withPut: CommitBatch = {
      ...batch,
      puts: [{ kind: 'character', entity: { id: 'chr_abc123' } as never }]
    }
    const outcome = applyCommitHookPatch(withPut, patch)
    expect(outcome.batch.puts).toHaveLength(0)
    expect(outcome.batch.deletes).toHaveLength(1)
  })
})
