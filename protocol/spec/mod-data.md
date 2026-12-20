# 模组自有数据（SQL）规范

> 能力域：`modData`（apiId 12.x）。负白名单仍然禁止 `db.rawSql`、`db.coreTables`、`db.otherModTables`。
> 本文只定义"模组能碰什么"；核心表结构见 `db/schema.ts`（schema v3，不随模组变化）。

## 1. 归属与命名

- 每个模组只能拥有前缀为 `mod_<modId>_` 的表与索引；`modId` 中的 `.`、`-` 归一化为 `_`。
- 例：`example.notes` → `mod_example_notes_*`。前缀之外的表/索引一律拒绝。
- 索引名同样必须带前缀（SQLite 索引名是库级唯一）。

## 2. 允许的语句

| 类别 | 允许 |
| --- | --- |
| 建表 | `CREATE TABLE [IF NOT EXISTS] mod_…` |
| 建索引 | `CREATE [UNIQUE] INDEX mod_… ON mod_…(…)` |
| 改表 | `ALTER TABLE mod_…` |
| 删表/索引 | `DROP TABLE|INDEX mod_…` |
| 读写 | `SELECT` / `INSERT` / `UPDATE` / `DELETE` / `REPLACE`（仅本前缀） |
| 事务 | 仅 `mode=self`：`BEGIN` / `COMMIT` / `ROLLBACK` / `SAVEPOINT` / `RELEASE` |

**一律拒绝**：`ATTACH`、`DETACH`、`PRAGMA`、`VACUUM`、`REINDEX`、`LOAD_EXTENSION`、`readfile/writefile`、`sqlite_master`/`sqlite_schema`、`main./temp./sqlite.` 限定名、`WITH`（CTE）、`VIEW`、`TRIGGER`、多语句、SQL 注释、核心八张表名。

实现：`src/mod/sql.ts` 的 `validateModSql()` / `validateModSqlBatch()`，三端宿主共用同一套规则（C#/Kotlin 按本文重写，测试用例对齐）。

## 3. 两种事务模式

| 模式 | 语义 | 要求 |
| --- | --- | --- |
| `commit` | 模组的写操作加入宿主 commit 事务：随 `commit.create` 一起提交，冲突/失败一起回滚 | 模组不得自行 `BEGIN/COMMIT`；宿主在同一事务内执行实体写入与模组 SQL |
| `self` | 模组自行管理事务，数据独立于工程版本历史 | 模组可自行 `BEGIN/COMMIT`；宿主不得把其写入并入实体事务 |

清单声明：

```json
{
  "capabilities": ["modData"],
  "data": { "sql": { "mode": "commit", "tables": ["items", "tags"], "quotaBytes": 5242880 } }
}
```

- 声明 `modData` 却缺少 `data.sql` 的包直接拒绝安装。
- `tables` 只是安装时的透明化展示，不作为安全边界；边界始终是前缀 + 语句白名单。

## 4. 配额与生命周期

- 默认配额 5 MiB / 模组（`quotaBytes` 可降低，不可超过 64 MiB）。宿主用 `dbstat` 或页数差分统计，超限拒绝写入。
- 卸载模组：`DROP` 该前缀下全部表；禁用模组：保留数据但拒绝执行。
- `commit` 模式的历史/快照**不包含**模组数据；模组需自行决定是否写审计表。
- `self` 模式的数据不参与工程导出（`.oce` 不含模组表）。

## 5. 错误码

| 码 | 含义 |
| --- | --- |
| `sql_denied` | 命中禁止关键字/对象/库限定名 |
| `sql_too_large` | 语句或批处理超限 |
| `sql_multi_statement` | 一次多条语句 |
| `sql_cross_namespace` | 核心表或其他模组前缀 |
| `sql_transaction_managed` | `commit` 模式下自行控制事务 |
| `sql_invalid` | 空语句或无法识别 |

## 6. 宿主实现要点

- 一律使用**参数绑定**，禁止拼接用户输入；宿主只校验语句形状。
- 连接级 `PRAGMA` 由宿主设置，模组无权修改。
- 每条语句执行前校验；`commit` 模式在 `BEGIN IMMEDIATE` 之后执行，`self` 模式复用模组专属连接。
- 失败时回滚该模组本次全部语句，并记录审计（modId、语句哈希、耗时）。
