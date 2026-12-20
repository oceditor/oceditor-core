# OCEditor 模组 ABI（三端一致）

> 权威来源：`protocol/idl/mod-abi.yaml`。本文解释语义；一致性由 `protocol/vectors/mod-abi/` 门禁。
> 宿主实现：Windows/服务端 `shared/OcEditor.ModHost`（Wasmtime）、Android `packages/oceditor-android/app/src/main/java/dev/oceditor/android/mod/WasmModHost.kt`（Chicory）、Web/Node `src/mod/host.ts`（WebAssembly API）；webui 运行时与超时隔离见 `packages/oceditor-workspace/src/mod/runtime.ts`（Web Worker）。

## 1. 目标

- 同一份 `.wasm` 在 Wasmtime / Chicory / 浏览器三端加载，**输出逐字节一致**。
- 不引入 WASI；所有 I/O 经 `oceditor.oc_*` 五个导入复用。
- 能力默认拒绝：`apiId` 高 8 位是能力域，宿主查 `capabilities.yaml` 与安装时授权的能力位。
- 不向模组下发任何系统级能力（文件、进程、网络、窗口、剪贴板、注册表、原始 SQL 等）。

## 2. guest 导入（宿主提供）

```wat
(import "oceditor" "oc_call"   (func (param i32 i32 i32 i32 i32) (result i32)))
(import "oceditor" "oc_log"    (func (param i32 i32 i32) (result i32)))
(import "oceditor" "oc_now_ms" (func (result i64)))
(import "oceditor" "oc_emit"   (func (param i32 i32 i32 i32) (result i32)))
(import "oceditor" "oc_rand"   (func (param i32 i32) (result i32)))
```

`oc_call(apiId, reqPtr, reqLen, outPtr, outCap)` 的 `reqPtr/reqLen` 是**请求体本身**（`apiId` 已由参数给出，不再重复 9 字节头）；返回值：

| 返回 | 含义 |
| --- | --- |
| `> 0` | 写入 `outPtr` 的字节数 |
| `0` | 成功且无返回 |
| `-1` | 能力未授权 / apiId 未登记 |
| `-2` | 参数非法 |
| `-3` | PENDING：宿主异步中，完成后调 `oc_on_resume(token, ptr, len)` |
| `-4` | NEED_MORE：`outCap` 不足，所需长度由 `oc_take_result` 读取 |

`oc_log(level, ptr, len)` 的 level：0 debug / 1 info / 2 warn / 3 error。

`oc_now_ms()`、`oc_rand(ptr, len)` 需要对应的注入能力；默认返回确定性值（0 填充）以免破坏一致性向量。

## 3. guest 导出

```wat
(memory (export "memory"))
(func (export "oc_abi_version") (result i32))
(func (export "oc_alloc")  (param i32) (result i32))
(func (export "oc_free")   (param i32 i32))
(func (export "oc_start")  (param i32 i32) (result i32))
(func (export "oc_on_event")(param i32 i32) (result i32))
(func (export "oc_take_result") (result i64)  ; ptr << 32 | len
(func (export "oc_on_resume")(param i32 i32 i32) (result i32))
(func (export "oc_stop"))
```

- `oc_abi_version` 必须等于 `mod-abi.yaml` 的 `abiMajor`，否则宿主拒绝加载。
- `oc_take_result` 返回 `0` 表示无结果；宿主读取后 guest 可复用缓冲。
- 宿主以 bump allocator 语义使用 `oc_alloc/oc_free`；`oc_free` 允许空实现。

## 4. 事件编码

宿主 → `oc_on_event` 的载荷固定为：

```
u8 kind | u32 LE bodyLen | body
```

`kind` 对应 `mod-abi.yaml` 的 `events.kinds`（command=5、tabLoad=6 …）。长度不一致或不足 5 字节由 guest 判为 `-2`。

异步续体：宿主对 `oc_call` 返回 `-3` 后，I/O 完成时把结果写入 guest 内存并调用 `oc_on_resume(token, ptr, len)`。同一实例串行执行，resume 期间禁止重入；三端分别用 Wasmtime 同步调用 + 任务续体、JVM 虚拟线程、Web Worker 实现。

### 4.1 commit.before 钩子载荷（kind = 2）

事件 `body` 是 UTF-8 JSON（不是 CBOR），字段固定：

```json
{
  "v": 1,
  "event": "commit.before",
  "projectId": "prj_xxx",
  "baseRevision": 12,
  "puts": [{ "kind": "character", "entity": { "id": "chr_xxx", "...": "..." } }],
  "deletes": [{ "kind": "character", "id": "chr_yyy" }],
  "settings": { "autoPurgeTrash": true },
  "project": { "name": "工程名" }
}
```

guest 通过 `oc_take_result` 返回的 `body` 是补丁，同样为 UTF-8 JSON；返回 0 字节或 `ret < 0` 表示不改写：

```json
{
  "v": 1,
  "puts": [],
  "deletes": [],
  "settings": { "autoPurgeTrash": true },
  "project": { "name": "新名称" },
  "abort": false,
  "reason": "可选的中止原因"
}
```

- 宿主按 `kind` 用实体 schema 重新校验 `puts`，非法实体整条丢弃；`deletes` 优先于 `puts`。
- `abort: true` 会中止本次提交，宿主保留用户待提交内容并提示 `reason`。
- 多个模组按安装顺序串行执行，前一个补丁作为后一个的输入；任一钩子超时即销毁实例并自动禁用该模组，其余钩子继续执行。
- 规范实现：`src/mod/hooks.ts`（载荷编码、补丁校验与合并）。

## 5. 限额

内存 64 MiB｜单次事件墙钟 2 s｜指令预算 50,000,000（Wasmtime fuel / 构建期计数器）｜单次输出 1 MiB｜无线程。超限销毁实例并自动禁用模组。

## 6. 一致性向量

`protocol/vectors/mod-abi/smoke.json` 描述步骤、授权能力、期望输出与摘要：

- `mods/abi/abi_smoke.wat` → `mods/abi/abi_smoke.wasm`（`node mods/abi/build.mjs`，wabt 编译，字节确定性）。
- 三端实现都必须：校验 `wasmSha256`；按 `steps` 顺序执行；把步骤返回值、日志、`oc_call` 记录、`oc_emit` 记录编码成**规范 JSON**（紧凑、无空格、字段顺序固定、二进制一律小写 hex）；与 `expected` 逐字节相等；对规范 JSON 求 SHA-256 并与 `sha256` 相等。

当前向量摘要：`8cef7dac514de8e928d552e86a48ee7043479e064f6f92f67bfe9bbf08d084c8`。

验证命令：

```powershell
node mods/abi/build.mjs
node node_modules/tsx/dist/cli.mjs tools/smoke/mod-abi-web.ts
dotnet run --project tools/ModConformance -c Release
cd packages/oceditor-android; ..\..\.tools\gradle-8.10.2\bin\gradle.bat testDebugUnitTest --tests "dev.oceditor.android.mod.AbiSmokeTest"
```

## 7. 安装、签名与禁用

`.ocmod` 的打开与校验在 `src/mod/package.ts`（路径穿越、zip bomb、清单、ABI、入口 sha256、主题 token 白名单、声明式 UI）。安装策略在 `install.ts`，签名规则在 `signature.ts`。

### 7.1 签名载荷

`manifest.signature` 形如 `ed25519:<128 位 hex>`，覆盖**规范化 JSON**（对象键递归排序、无空白）的以下结构：

```json
{
  "v": 1,
  "manifest": { "...": "去掉 signature 字段的完整清单" },
  "files": { "<除 manifest.json 外的每个条目>": "<该条目 sha256 hex>" }
}
```

`manifest.json` 自身不进入 `files`；公钥为 32 字节 Ed25519 raw key，按 `publisher` 从可信公钥表查找。

### 7.2 信任判定与拒绝

| 情况 | 未开启开发者模式 | 开启开发者模式 |
| --- | --- | --- |
| publisher 在吊销列表 | 拒绝 `publisher_revoked` | 拒绝 `publisher_revoked` |
| 已签名 + 公钥已登记 + 校验通过 | 通过（`verified`） | 通过（`verified`） |
| 已签名 + 公钥未登记 | 拒绝 `publisher_untrusted` | 通过（`developer`） |
| 已签名但校验失败 | 拒绝 `signature_invalid` | 拒绝 `signature_invalid` |
| 未签名 | 拒绝 `unsigned_mod` | 通过（`developer`） |

### 7.3 安装记录（锁文件）

每条记录（`InstalledModRecord`）写入：`id / name / version / publisher / abiMajor / capabilities / data / trust / sha256 / wasmSha256 / sizeBytes / installedAt / enabled / tabs / commands / theme`，禁用或超限时追加 `disabledReason`。webui 把它存在独立的 IndexedDB 数据库 `oceditor-mods`（`mods` 记录 + `blobs` 原始字节），卸载时两者一并删除。

### 7.4 运行期限额与自动禁用

`wallClockMs = 2000` 由宿主执行：浏览器在专用 Web Worker 中运行同一实例，超时由主线程 `terminate()` 强制终止并写回 `enabled=false` + `disabledReason`，同时在审计日志记录 `timeout`。越权 `oc_call` 返回 `-1`；模组无法通过导入获得文件、进程、网络、窗口、剪贴板或原始 SQL。

### 7.5 示例与验证

`mods/examples/` 提供两个示例（`example.theme-sakura` 换肤、`example.notes-plus` 标签页 + 命令 + commit.before 钩子），构建与冒烟：

```powershell
node mods/examples/build.mjs
node node_modules/tsx/dist/cli.mjs tools/smoke/mod-examples.ts
```
