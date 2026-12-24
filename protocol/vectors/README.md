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

- `hello` / `hello-ack`（握手与编码协商；`hello` 保留含历史 `token` 字段的编码样例）
- `req-projects-list` / `res-ok` / `res-error`（请求、成功响应与固定状态码错误响应）
- `stream-upload-first` / `stream-upload-last`（多分片、`MORE` 标志）
- `compressed-deflate`（阈值与比率判定）
- `unknown-field`（未知整数键透传）
- `ext-data`（`x` 扩展命名空间）
- `mod-op`（模组 opId 编址）
- `crc32c`（校验位）
- `ping` / `pong` / `bye`

全部 31 个错误码的帧往返由 `tests/protocol-v2.test.ts` 遍历 `errors.yaml` 校验；如新增用例请同步本清单。
