# Agent 协作规则

本目录（`packages/oceditor-core`）是一个独立的 Git 仓库。完成代码任务后，按本规则自行提交，不需要人工确认。

## 1. 提交时机

- 任务要求的改动全部完成，并已验证（改动模块可运行的构建 / 类型检查 / 测试）之后，立即提交。
- 一个任务提交一次；任务包含多个互不相关的逻辑单元时，拆成多次提交。
- 验证未通过不要提交：先修复，或明确报告未完成的原因。
- 提交前先跑 `git status --porcelain` 看清工作区；上一次任务遗留的改动不要卷进本次提交。

## 2. 提交信息格式

```
type(scope): 摘要
```

- type：`feat` / `fix` / `refactor` / `perf` / `test` / `docs` / `chore` / `build`
- scope：本仓库的功能模块，常用取值见文末
- 摘要：中文，动词开头，不超过 50 字，结尾不加句号
- 需要说明动机或影响时，空一行写正文，每条以 `- ` 开头
- 破坏性变更在正文加 `BREAKING CHANGE: <说明>`

示例：

```
feat(mod): 支持模组签名校验与安装流程

- 新增 signature 校验与 install 流程
- 安装失败时回滚已写入的存储项
```

## 3. 只提交本次改动涉及的文件

- 必须按精确路径暂存：`git add src/mod/install.ts src/mod/signature.ts`
- 禁止 `git add -A`、`git add .`、`git add -u`、`git commit -a`
- 不属于本次任务的未提交改动和未跟踪文件，保持原样
- 临时文件（`*.tmp`、`*.bak`、调试脚本、日志）提交前删掉

## 4. 明确禁止

- 推送仅在用户明确要求时执行：只允许 `git push origin main`，禁止 `--force`，禁止推送到其他远端
- 禁止 `--no-verify` / `-n`，不得绕过 hook
- 禁止 `git reset --hard`、`git checkout -- .`、`git clean -fd`、`git stash drop` 等丢弃他人改动的命令
- 禁止 `git commit --amend` 修改历史提交
- 禁止提交构建产物与依赖：`dist/`、`dist-*`、`dist-electron/`、`release/`、`stage/`、`build/`、`node_modules/`、`.pnpm-store/`、`coverage/`、`.vite/`、`*.log`、`.env*`、`*.tsbuildinfo`、WASM 构建中间产物
- 禁止修改 `.git/` 下的任何文件

## 5. 提交后

- 报告：commit hash、提交信息、涉及文件清单
- 默认不推送、不打 tag、不改远端配置；用户明确要求推送时推送到 `origin` 的 `main` 并报告结果

## 6. 本仓库现状需注意

- 仓库已提交 `.gitignore`，覆盖 `node_modules/`、`dist/`、`coverage/`、`bin/`、`obj/` 等产物；构建后提交前仍须确认暂存区里没有产物。
- `protocol/`（IDL、规范、向量、codegen）与 `shared/`（C# `OcEditor.Protocol`、`OcEditor.ModHost`）已在本仓库内，协议相关改动应同时更新 IDL、生成物与向量，并让 `pnpm codegen:check` 与 `pnpm test` 通过。

## 7. 同一工作树只允许一个会话改动

- 同一仓库同一时间只允许一个会话改动；需要并行改动时，用 `git worktree` 给每个任务分配独立工作目录。
- 禁止多个 agent 共用同一工作树同时修改同一批文件；并行任务必须先拆到各自的 worktree。
- worktree 中的改动同样按本规则提交，结束后自行移除该工作目录，默认不推送、不改远端。

## 本仓库常用 scope

`codec` / `mod` / `host` / `wasm` / `browser` / `protocol`
