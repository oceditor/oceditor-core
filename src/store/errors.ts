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

/** 内容提交的实体级乐观锁冲突；details 带冲突实体与版本。 */
export class ContentRevisionConflictError extends Error {
  readonly kind: string
  readonly id: string
  readonly expected: number
  readonly actual: number
  readonly details: {
    kind: string
    id: string
    expected: number
    actual: number
  }

  constructor(kind: string, id: string, expected: number, actual: number) {
    super(`实体 ${kind}/${id} 已在别处更新（期望版本 ${expected}，实际版本 ${actual}）`)
    this.name = 'ContentRevisionConflictError'
    this.kind = kind
    this.id = id
    this.expected = expected
    this.actual = actual
    this.details = { kind, id, expected, actual }
  }
}

export interface ContentValidationIssue {
  code: string
  message: string
  path?: string
}

export class ContentValidationError extends Error {
  readonly issues: ContentValidationIssue[]

  constructor(issues: ContentValidationIssue[]) {
    super(issues[0]?.message ?? '内容校验失败')
    this.name = 'ContentValidationError'
    this.issues = issues
  }
}

export class InvalidCursorError extends Error {
  constructor(cursor: string) {
    super(`非法游标：${cursor}`)
    this.name = 'InvalidCursorError'
  }
}
