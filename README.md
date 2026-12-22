# OCEditor Core

OCEditor 的共享核心层：集中定义工程数据模型、编辑与存储服务、导入导出、模组运行时协议和 OCEditor v2 二进制协议，供服务端、客户端与 WebUI 等 TypeScript 和 C# 宿主共用。

相关仓库：[oceditor-server](https://github.com/oceditor/oceditor-server)（服务端实现） · [oceditor-client](https://github.com/oceditor/oceditor-client)（Windows / Android / 共享工作台客户端） · [oceditor-webui](https://github.com/oceditor/oceditor-webui)（浏览器端工作台）

## 安装与接入

### 环境与构建

需要 Node.js `22.12` 或更高版本，以及 `pnpm 9.15.4`。仓库已提交锁文件，推荐使用冻结锁文件安装：

```powershell
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm build
```

构建产物输出到 `dist/`，包含主入口与 `browser` 子入口的 ESM 文件、类型声明和 source map；持续构建可执行 `pnpm dev`。

### 在 TypeScript 项目中使用

`package.json` 当前标记为 `private: true`，尚未作为公共 npm 包发布。宿主应把本仓库作为 workspace 或本地源码依赖使用，并让所有使用方解析到同一实例。典型的 workspace 依赖为：

```json
{
  "dependencies": {
    "@oceditor/core": "workspace:*"
  }
}
```

主入口提供模型与通用宿主能力：

```ts
import { MemoryStore, createProject } from '@oceditor/core'

const store = new MemoryStore()
const project = createProject({ name: '我的世界' })
```

需要浏览器持久化能力时使用 `@oceditor/core/browser`：

```ts
import { IndexedDbStore } from '@oceditor/core/browser'

const store = new IndexedDbStore()
```

浏览器适配依赖 IndexedDB；在非浏览器测试环境中可使用 `MemoryStore` 或 `fake-indexeddb`。

### C# 共享库

`shared/` 中的两个项目目标框架为 `net8.0`，可以单独验证：

```powershell
dotnet build .\shared\OcEditor.Protocol\OcEditor.Protocol.csproj -c Release
dotnet build .\shared\OcEditor.ModHost\OcEditor.ModHost.csproj -c Release
```

客户端或服务端通常以项目引用方式使用它们；修改协议时不要手工只改一侧生成物。

## 你可能关心的问题

### 可以直接执行 `npm install @oceditor/core` 吗？

不能。当前包是 `private` 的 workspace 源码，不发布到 npm。请检出本仓库并在父级 workspace 中使用 `workspace:*`，或按宿主自己的构建系统把本目录作为本地依赖。仓库的导出映射目前指向 TypeScript 源码，`pnpm build` 生成的 `dist/` 主要供常规构建、发布打包和离线检查使用。

### 应该使用 `MemoryStore` 还是 `IndexedDbStore`？

`MemoryStore` 无持久化，适合单元测试、临时编辑和 Node 环境；`IndexedDbStore` 通过 `@oceditor/core/browser` 导出，适合浏览器或支持 IndexedDB 的 WebView 宿主，并实现同一份存储契约。服务端使用自己的 SQLite 存储实现，不依赖浏览器入口。

### 为什么服务端是 C#，而核心还有 TypeScript？

协议规范与 IDL 是唯一权威来源。生成器同时产出 TypeScript 和 C# 常量，`shared/` 提供 C# 编解码与模组宿主，`src/` 提供 TypeScript 模型、服务与浏览器适配。跨语言行为由契约测试和 JSON 测试向量共同约束，因此协议变更必须同步更新 IDL、生成物、向量及规范。

### 为什么运行 `pnpm codegen:check` 会报“生成物不一致”？

这表示 YAML IDL 与已提交的 TypeScript / C# 生成物存在差异。先运行 `pnpm codegen`，检查生成文件的 diff，再运行 `pnpm typecheck`、`pnpm test` 和 `pnpm codegen:check`。不要直接忽略该错误；操作码或字段编号漂移会导致客户端、服务端和测试向量使用不同协议。

### 修改模型后，测试应该怎么跑？

先执行 `pnpm typecheck`，再运行完整的 `pnpm test`。测试覆盖协议帧、v2 编解码、存储契约、IndexedDB、地形、链接、图与时间线、导出和模组安装等模块。只运行某一文件时可使用 `pnpm vitest run tests/<文件名>`；提交前仍建议运行完整测试与类型检查。

### 浏览器项目提示缺少 Node 内置模块或 IndexedDB 未定义怎么办？

确认业务入口从 `@oceditor/core` 或 `@oceditor/core/browser` 导入，不要把 Node 测试工具放进浏览器包。只有使用 `IndexedDbStore` 或草稿持久化时才需要 IndexedDB；测试环境可注入 `fake-indexeddb`，或改用 `MemoryStore`。

### 有 AI 功能吗？

产品本身不提供、也不会加入 AI 功能；仓库的 `check:no-ai` 约束产品代码不得引入 AI 依赖、端点或入口。开发与贡献时可以使用 AI 工具辅助写代码。

## OCEditor 能做什么

OCEditor 是本地优先的 OC（原创角色）与世界观创作工作台，由本仓库提供领域模型与业务能力，经 WebUI 和客户端呈现给最终用户：

- **六类实体**：角色、世界观条目、关系、时间线事件、地图（图片底图或程序化地形）、正文文档；均支持软删除（回收站）与修订审计。
- **工程设置**：世界观分类树、角色/条目自定义字段、关系类型与有向性、多纪元纪年。
- **保存与版本**：自动保存、本机草稿、推送历史（字段级 diff）、历史分支、快照与恢复。
- **检索与关联**：全文搜索（前缀与模糊匹配）、`[[标题]]` / `@名字` 双向链接解析与反链、关系图谱计算与多种布局、时间线排序分组。
- **素材与导出**：资产元信息与引用检查、资源二进制不进工程 JSON（由宿主存储）；`.oce` 工程包、JSON、Markdown（可作为 Obsidian / Git 资料库）与自包含 HTML 阅读站导出。
- **协议与扩展**：OCEditor v2 的 CBOR、varint、CRC32C、帧编解码与测试向量；模组清单、签名、存储、SQL 能力、安装与宿主挂钩，以及 C# 侧共享的 `OcEditor.Protocol` 与 `OcEditor.ModHost`。

## 参与贡献

本项目是开源项目，欢迎提交 Issue 和 PR：

- 问题反馈：<https://github.com/oceditor/oceditor-core/issues>
- 代码贡献：<https://github.com/oceditor/oceditor-core/pulls>

提交 Issue 时请附上版本、运行环境与复现步骤；协议或模型变更请说明影响的宿主。提交 PR 前请先阅读仓库内的 `AGENTS.md`，并按仓库要求运行 `pnpm typecheck`、`pnpm test` 与 `pnpm codegen:check`。

## 进阶参考

### 主要内容

- 工程、文档、角色、世界观实体、地图、时间线、关系、资源、历史和分支的 Zod 模型；
- `ProjectStore` 契约、`MemoryStore`，以及浏览器子路径中的 `IndexedDbStore`、草稿和模组存储；
- 工程创建、变更、历史、分支、回收站、批量操作、搜索、校验、统计、快照与修复服务；
- 地形参数与噪声生成，Markdown、HTML 和 `.oce` 包导出；
- OCEditor v2 的 CBOR、varint、CRC32C、帧编解码、操作定义与向后兼容测试向量；
- 模组清单、包、签名、存储、SQL 能力、安装与宿主挂钩；
- C# 侧共享的 `OcEditor.Protocol` 与 `OcEditor.ModHost` 项目。

### 协议生成与目录

协议生成物校验与重新生成：

```powershell
pnpm codegen:check
pnpm codegen
```

IDL、规范、测试向量和生成器的权威说明位于 `protocol/`：

- `protocol/idl/`：操作、字段、错误、能力与模组 ABI 的 YAML IDL；
- `protocol/spec/`：v2 协议、模组数据与模组 ABI 规范；
- `protocol/vectors/`：跨语言测试向量；
- `protocol/codegen/`：TypeScript 与 C# 生成器。
