/**
 * 模组自有 SQL 的沙箱策略。
 *
 * 目标：让模组拥有"自己的命名空间表"，同时不触碰 OCEditor 的核心数据。
 * - 表/索引名必须形如 `mod_<modId>_...`（modId 中的 . 与 - 归一化为 _）。
 * - 只允许单条语句；禁止注释、ATTACH/PRAGMA/VACUUM 等库级操作、核心表名、其他模组前缀。
 * - mode=commit：宿主把写操作并入 commit 事务，模组不得自行 BEGIN/COMMIT。
 * - mode=self：模组自行管理事务，数据不进入版本历史。
 */

export type ModSqlMode = 'commit' | 'self'

export type ModSqlErrorCode =
  | 'sql_denied'
  | 'sql_too_large'
  | 'sql_multi_statement'
  | 'sql_cross_namespace'
  | 'sql_transaction_managed'
  | 'sql_invalid'

export class ModSqlError extends Error {
  readonly code: ModSqlErrorCode

  constructor(code: ModSqlErrorCode, message: string) {
    super(message)
    this.name = 'ModSqlError'
    this.code = code
  }
}

export const MOD_SQL_LIMITS = {
  /** 单条语句最大字节数 */
  maxStatementBytes: 4096,
  /** 一轮 batch 最多语句数 */
  maxBatchStatements: 32,
  /** 默认配额 5 MiB（宿主按 dbstat/页数计） */
  defaultQuotaBytes: 5 * 1024 * 1024
} as const

export interface ModSqlPolicy {
  modId: string
  mode: ModSqlMode
  quotaBytes?: number
  maxStatementBytes?: number
}

/** 核心表名：模组永远不可引用。 */
const CORE_TABLES = [
  'projects',
  'entities',
  'assets',
  'snapshots',
  'commits',
  'branches',
  'search_caches',
  'meta'
] as const

const DENIED_KEYWORDS = [
  'attach',
  'detach',
  'pragma',
  'vacuum',
  'reindex',
  'load_extension',
  'readfile',
  'writefile',
  'sqlite_master',
  'sqlite_schema',
  'sqlite_temp_master',
  'sqlite_sequence'
] as const

const TRANSACTION_VERBS = ['begin', 'commit', 'rollback', 'savepoint', 'release', 'end'] as const

const ALLOWED_VERBS = [
  'create',
  'drop',
  'alter',
  'select',
  'insert',
  'update',
  'delete',
  'replace'
] as const

/** 允许对象类型：只放行表和索引，视图/触发器一律拒绝。 */
const ALLOWED_CREATE_TARGETS = ['table', 'index', 'unique'] as const

const REFERENCE_PATTERN =
  /\b(?:from|join|into|update|table|index)\b\s+(?:if\s+(?:not\s+)?exists\s+)?([A-Za-z_][A-Za-z0-9_]*)/gi

export function modSqlPrefix(modId: string): string {
  return `mod_${modId.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_`
}

function assertNoCoreTable(text: string): void {
  for (const table of CORE_TABLES) {
    if (new RegExp(`\\b${table}\\b`, 'i').test(text)) {
      throw new ModSqlError('sql_cross_namespace', `不允许访问核心表：${table}`)
    }
  }
}

function assertNoDeniedKeywords(text: string): void {
  for (const keyword of DENIED_KEYWORDS) {
    if (new RegExp(`\\b${keyword}\\b`, 'i').test(text)) {
      throw new ModSqlError('sql_denied', `语句包含被禁止的关键字：${keyword}`)
    }
  }
  if (/\b(main|temp|sqlite)\s*\./i.test(text)) {
    throw new ModSqlError('sql_denied', '不允许使用库限定名（main./temp./sqlite.）')
  }
}

function assertSingleStatement(text: string): string {
  if (text.includes('--') || text.includes('/*') || text.includes('*/')) {
    throw new ModSqlError('sql_denied', '不允许 SQL 注释')
  }
  const trimmed = text.trim()
  const withoutTrailing = trimmed.endsWith(';') ? trimmed.slice(0, -1).trim() : trimmed
  if (withoutTrailing.includes(';')) {
    throw new ModSqlError('sql_multi_statement', '一次只允许执行一条语句')
  }
  if (withoutTrailing.length === 0) throw new ModSqlError('sql_invalid', '语句为空')
  return withoutTrailing
}

function assertAllowedVerb(text: string, policy: ModSqlPolicy): void {
  const verb = (/^([A-Za-z]+)/.exec(text)?.[1] ?? '').toLowerCase()
  if (!verb) throw new ModSqlError('sql_invalid', '无法识别语句类型')

  if (TRANSACTION_VERBS.includes(verb as (typeof TRANSACTION_VERBS)[number])) {
    if (policy.mode === 'commit') {
      throw new ModSqlError('sql_transaction_managed', 'commit 模式下事务由宿主管理，模组不得自行开启/提交')
    }
    return
  }

  if (!ALLOWED_VERBS.includes(verb as (typeof ALLOWED_VERBS)[number])) {
    if (verb === 'with') throw new ModSqlError('sql_denied', '不支持 WITH/CTE，请改用子查询')
    throw new ModSqlError('sql_denied', `不允许的语句类型：${verb}`)
  }

  if (verb === 'create' || verb === 'drop') {
    const target = (/^(?:create|drop)\s+(?:unique\s+)?([A-Za-z]+)/i.exec(text)?.[1] ?? '').toLowerCase()
    if (!ALLOWED_CREATE_TARGETS.includes(target as (typeof ALLOWED_CREATE_TARGETS)[number])) {
      throw new ModSqlError('sql_denied', `不允许创建/删除该对象：${target || '未知'}`)
    }
  }
  if (verb === 'alter') {
    const target = (/^alter\s+([A-Za-z]+)/i.exec(text)?.[1] ?? '').toLowerCase()
    if (target !== 'table') throw new ModSqlError('sql_denied', 'ALTER 只允许用于表')
  }
}

function assertOwnNamespace(text: string, policy: ModSqlPolicy): void {
  const prefix = modSqlPrefix(policy.modId)
  for (const match of text.matchAll(REFERENCE_PATTERN)) {
    const identifier = match[1]
    if (!identifier) continue
    if (!identifier.toLowerCase().startsWith(prefix)) {
      throw new ModSqlError(
        'sql_cross_namespace',
        `表/索引必须使用本模组前缀 ${prefix}：${identifier}`
      )
    }
  }
}

/** 校验并归一化单条语句；不通过时抛出 ModSqlError。 */
export function validateModSql(policy: ModSqlPolicy, statement: string): string {
  const maxBytes = policy.maxStatementBytes ?? MOD_SQL_LIMITS.maxStatementBytes
  if (new TextEncoder().encode(statement).byteLength > maxBytes) {
    throw new ModSqlError('sql_too_large', `语句超过 ${maxBytes} 字节上限`)
  }
  const normalized = assertSingleStatement(statement)
  assertNoDeniedKeywords(normalized)
  assertAllowedVerb(normalized, policy)
  assertNoCoreTable(normalized)
  assertOwnNamespace(normalized, policy)
  return normalized
}

/** 批量校验：任一失败整批拒绝（避免部分生效）。 */
export function validateModSqlBatch(policy: ModSqlPolicy, statements: readonly string[]): string[] {
  if (statements.length === 0) throw new ModSqlError('sql_invalid', '语句列表为空')
  if (statements.length > MOD_SQL_LIMITS.maxBatchStatements) {
    throw new ModSqlError('sql_too_large', `批处理语句数超过 ${MOD_SQL_LIMITS.maxBatchStatements}`)
  }
  const normalized = statements.map((statement) => validateModSql(policy, statement))
  // commit 模式下不允许在同一批里出现事务控制，防止绕过宿主事务。
  if (policy.mode === 'commit') {
    for (const statement of normalized) {
      const verb = (/^([A-Za-z]+)/.exec(statement)?.[1] ?? '').toLowerCase()
      if (TRANSACTION_VERBS.includes(verb as (typeof TRANSACTION_VERBS)[number])) {
        throw new ModSqlError('sql_transaction_managed', 'commit 模式下事务由宿主管理')
      }
    }
  }
  return normalized
}

/** 批量校验：任一失败整批拒绝（避免部分生效）。 */
