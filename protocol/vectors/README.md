# 一致性向量（protocol/vectors）

本目录是协议 v2 的唯一验收基线。每个用例由一对文件组成：

- `<name>.bin`：真实线上字节；
- `<name>.json`：`decode(bin)` 的规范化结果（含 `hex` 便于人工比对）。

规则：

1. 任意实现（TS / C# / Kotlin）解码 `.bin` 后，序列化结果必须与 `.json` 深度相等；
2. 把解码结果重新编码，必须与 `.bin` 逐字节相同；
3. 新增向量：在 `cases.json` 增加用例（不填 `expectedHex`），执行
   `OCEDITOR_WRITE_VECTORS=1 pnpm test` 生成字节，再正常跑一次确认；
   禁止手工编辑 `.bin`/`hex`；
4. 修改协议后先改 IDL，再在仓库根执行 `pnpm codegen` 重生成常量与向量；CI 会执行
   `pnpm codegen:check`，生成物有差异即失败。

覆盖清单：

- `hello` / `hello-ack`（含压缩协商与 degraded）
- `req` / `res-ok` / `res-error`（25 个错误码各一条）
- `stream-upload` / `stream-download`（多分片、`MORE` 标志）
- `compressed-deflate`（阈值与比率判定）
- `unknown-field`（未知整数键透传）
- `ext-data`（`x` 扩展命名空间）
- `mod-op`（模组 opId 编址）
- `crc32c`（校验位）
- `ping` / `pong` / `bye`
