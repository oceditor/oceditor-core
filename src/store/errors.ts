import type { AssetReference } from './types'

export class RevisionConflictError extends Error {
  readonly expected: number
  readonly actual: number

  constructor(expected: number, actual: number) {
    super(`数据已在别处更新（期望版本 ${expected}，实际版本 ${actual}）`)
    this.name = 'RevisionConflictError'
    this.expected = expected
    this.actual = actual
  }
}

export class AssetInUseError extends Error {
  readonly references: AssetReference[]

  constructor(references: AssetReference[]) {
    super(`资产仍被 ${references.length} 处引用，无法删除`)
    this.name = 'AssetInUseError'
    this.references = references
  }
}

export class StoreNotFoundError extends Error {
  constructor(what: string, id: string) {
    super(`${what} 不存在：${id}`)
    this.name = 'StoreNotFoundError'
  }
}
