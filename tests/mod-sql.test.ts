import { describe, expect, it } from 'vitest'
import { ModSqlError, modSqlPrefix, validateModSql, validateModSqlBatch, type ModSqlPolicy } from '../src'

const commitPolicy: ModSqlPolicy = { modId: 'example.notes', mode: 'commit' }
const selfPolicy: ModSqlPolicy = { modId: 'example.notes', mode: 'self' }

describe('模组 SQL 命名空间', () => {
  it('前缀归一化点号与连字符', () => {
    expect(modSqlPrefix('example.notes')).toBe('mod_example_notes_')
    expect(modSqlPrefix('a-b.c')).toBe('mod_a_b_c_')
  })

  it('允许在自己的表上建表/写入/查询', () => {
    expect(validateModSql(commitPolicy, 'CREATE TABLE mod_example_notes_items (id TEXT PRIMARY KEY)')).toContain(
      'mod_example_notes_items'
    )
    expect(
      validateModSql(commitPolicy, "INSERT INTO mod_example_notes_items (id) VALUES ('a')")
    ).toContain('INSERT')
    expect(validateModSql(commitPolicy, 'SELECT * FROM mod_example_notes_items;')).toBe(
      'SELECT * FROM mod_example_notes_items'
    )
    expect(
      validateModSql(commitPolicy, 'CREATE INDEX mod_example_notes_idx ON mod_example_notes_items (id)')
    ).toContain('mod_example_notes_idx')
  })

  it('拒绝读写核心表', () => {
    expect(() => validateModSql(commitPolicy, 'SELECT * FROM projects')).toThrow(ModSqlError)
    expect(() => validateModSql(commitPolicy, "DELETE FROM entities WHERE kind = 'character'")).toThrow(/核心表|前缀/)
  })

  it('拒绝其他模组的命名空间', () => {
    expect(() => validateModSql(commitPolicy, 'SELECT * FROM mod_other_mod_table')).toThrow(/前缀/)
  })

  it('拒绝 ATTACH / PRAGMA / 多语句 / 注释', () => {
    expect(() => validateModSql(commitPolicy, "ATTACH DATABASE 'x' AS y")).toThrow(ModSqlError)
    expect(() => validateModSql(commitPolicy, 'PRAGMA journal_mode')).toThrow(/关键字|库限定名/)
    expect(() => validateModSql(commitPolicy, 'SELECT 1; DROP TABLE mod_example_notes_items')).toThrow(/一条语句/)
    expect(() => validateModSql(commitPolicy, 'SELECT * FROM mod_example_notes_items -- comment')).toThrow(/注释/)
  })

  it('commit 模式禁止模组自管事务', () => {
    expect(() => validateModSql(commitPolicy, 'BEGIN')).toThrow(/事务由宿主管理/)
    expect(() => validateModSql(commitPolicy, 'COMMIT')).toThrow(/事务由宿主管理/)
  })

  it('self 模式允许自管事务', () => {
    expect(validateModSql(selfPolicy, 'BEGIN')).toBe('BEGIN')
    expect(validateModSql(selfPolicy, 'COMMIT')).toBe('COMMIT')
  })

  it('拒绝视图、触发器与 CTE', () => {
    expect(() =>
      validateModSql(commitPolicy, 'CREATE VIEW mod_example_notes_v AS SELECT 1')
    ).toThrow(/该对象/)
    expect(() =>
      validateModSql(commitPolicy, 'CREATE TRIGGER mod_example_notes_t AFTER INSERT ON mod_example_notes_items BEGIN SELECT 1; END')
    ).toThrow(ModSqlError)
    expect(() =>
      validateModSql(commitPolicy, 'WITH c AS (SELECT 1) SELECT * FROM c')
    ).toThrow(/WITH/)
  })

  it('超长语句被拒绝', () => {
    const long = `SELECT '${'x'.repeat(5000)}'`
    expect(() => validateModSql(commitPolicy, long)).toThrow(/上限/)
  })

  it('批量校验整批拒绝', () => {
    expect(
      validateModSqlBatch(commitPolicy, [
        'CREATE TABLE mod_example_notes_a (id TEXT)',
        'SELECT * FROM mod_example_notes_a'
      ])
    ).toHaveLength(2)
    expect(() =>
      validateModSqlBatch(commitPolicy, [
        'SELECT * FROM mod_example_notes_a',
        'SELECT * FROM projects'
      ])
    ).toThrow(ModSqlError)
    expect(() => validateModSqlBatch(commitPolicy, [])).toThrow(/为空/)
  })
})
