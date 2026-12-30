# 贡献指南 · Subagent Director

感谢你愿意为本项目做出贡献！

> 为 DeepSeek Harness 的 subagent 指定 LLM 供应商与模型，并用「角色模板」规划主代理与子代理的分工。

---

## 开始之前

- 本地开发需要 Node.js **>= 22.19.0**；PR CI 的依赖级门禁使用 Node.js 22。
- 真实宿主兼容性验证使用 Node.js **26.13.1**（DSH `0.4.0-rc.2`、`0.4.0-alpha.1` 与 `0.3.0-rc.4` 支持的版本）；脚本在私有临时目录安装固定版本宿主与 pnpm，不修改本机安装。
- **包管理器**：**npm**（仓库带 `package-lock.json`） —— 请勿混用其它包管理器（会产生不同的依赖解析与锁文件）。
- **克隆与安装**：

  ```bash
  git clone https://github.com/SeverusZh/dsh-plugin-subagent-director.git
  cd dsh-plugin-subagent-director
  npm ci
  ```

## 本地开发

### 常用命令

| 命令 | 作用 |
| --- | --- |
| `npm run typecheck` | 类型检查（`tsc --noEmit`） |
| `npm test` | 运行 Vitest 测试 |
| `npm run build` | 构建 host + client 产物到 `lib/` |
| `node scripts/verify-dsh-host.mjs --tgz <绝对路径> --expect <宿主版本>` | 在隔离临时根内真实安装宿主与候选 tgz，验证加载/注册与卸载清理 |

### 目录结构

- `src/` — 插件源码（host 半 + `client/` 客户端半）
- `src/delegation-tool.ts` — 委派工具（前台 / 后台 / continuable 三条路径）
- `src/close-tool.ts`、`src/remote.ts`、`src/settings.ts` — 关闭工具、数据面、设置
- `test/` — vitest 测试
- `scripts/build-client.mjs` — 客户端半打包脚本
- `scripts/verify-dsh-host.mjs` — 真实宿主兼容性验证脚本
- `docs/` — 设计与契约文档
- `.github/workflows/ci.yml` — CI（Node 22 依赖门禁；Node 26.13.1 三宿主真实门禁）

## 测试要求

行为改动（`src/`）必须附带测试；修 bug 请加**回归测试**，并说明它能复现旧行为。

- 提交 PR 前请**本地跑通全部命令**，并在描述里贴真实输出。
- 改动 `engines.dsh`、`peerDependencies` 或 `dsh.compatibility.dshReleases` 时，必须按「真实宿主兼容验证」对三个宿主版本各跑一次。
- 本仓库有 CI（`.github/workflows/ci.yml`）。GitHub 上的 CI 状态以 PR 检查的实际运行结果为准，本地通过不能代替未运行的 CI。

## 注意事项

- **必须用 npm。** 不要用 pnpm —— 它的嵌套 `node_modules` 布局会让 `tsc` 触发 `TS2883`（无法在不引用 `.pnpm/...` 路径的前提下命名推断类型），typecheck/build 会假性失败。
- 改动执行路径（前台 / 后台 / continuable）时，**三条路径都要覆盖**：它们走的是不同的内核接口。
- 委派工具必须拿到调用时的活动父代理：`exec.agent` 就是父 `Agent` 对象本身，缺失时直接报错。插件把该对象原样放入 `buildSubagentRequest({ parent: exec.agent })`，并以扁平的 `startActivation` 约定提交（`provider` / `label` / `parent` / `prompt` / `delivery` 等字段在顶层，适用 0.2.2+ 宿主）。不要传父 session id 字符串、不要重新构造父对象，也不要再包旧的 `request` 包装层。角色卡绑定记录里的 `parentSessionId: String(parent.id)` 只作来源记录，不代替宿主接口的 `parent` 对象。

---

## DSH 版本兼容

本插件跑在 DeepSeek Harness（DSH）之上，**兼容性由 `package.json` 里的 `engines.dsh`（首选）与 peer 声明决定**，
不是靠文档承诺。

### 兼容门禁的机制

DSH 在安装和启动插件时优先读取插件清单自己的 `engines.dsh`：

- 存在 `engines.dsh` 时，它**单独决定**兼容性，`peerDependencies` 在该门禁中被忽略；范围按 `includePrerelease: true` 匹配当前宿主版本，空范围、无效范围与 `workspace:` 都算不满足。
- 只有清单**没有** `engines.dsh` 时，才逐个检查 `peerDependencies` 中名称等于 `@deepseek-ai/dsh` 或带 `@deepseek-ai/dsh-*` 前缀的条目（同样使用 `includePrerelease: true`；`workspace:^`、`workspace:~`、`workspace:*` 按当前宿主版本处理）。任一不满足，DSH 会拒绝安装或跳过整个插件，并提示可用 `dsh plugin allow-version` 按精确的 `name@version` 与宿主版本授予豁免。

当前 `package.json` 同时声明 `engines.dsh: ">=0.3.0-rc.1 || >=0.4.0-alpha.1 || >=0.4.0-rc.2"`，全部 `@deepseek-ai/dsh-*` peer 保持同一范围（用于没有 `engines.dsh` 支持的宿主/工具回退与一致性核对）。因为当前宿主优先看 `engines.dsh`，新增宿主支持时必须先改 `engines.dsh`，再同步 peer 声明。

> 注意：`@deepseek-ai/cordis` **不参与**任一判定（名称不匹配），所以不要靠它表达 DSH 兼容性。

### 范围写法

采用**无上限的 `>=<最低实测版本>` 并显式列出预发布线**，当前为 `>=0.3.0-rc.1 || >=0.4.0-alpha.1 || >=0.4.0-rc.2`。显式写出预发布段是因为默认 semver 规则不会用 `>=0.3.0-rc.1` 匹配 `0.4.0-alpha.1`；DSH 宿主门禁使用 `includePrerelease: true`，`engines.dsh` 与 npm/pnpm 能识别的 peer 声明都要与之对齐。

- `^0.3.0-rc.1` 在 semver 里只覆盖 `0.3.x`，宿主每次跨 minor 都会重新触发门禁；
- `>=0.3.0-rc.1` 在**实测兼容**的前提下覆盖后续版本，避免每个宿主小版本都要改一次；跨到新的预发布线（如 `0.4.0-alpha.1`）仍需显式声明并实测。

改这个范围属于**对外承诺**，必须有实测支撑（见下）。

### `dsh.compatibility.dshReleases` 兼容矩阵

`package.json` 里的 `dsh.compatibility.dshReleases` 用于声明**逐版本**的兼容状态
（DSH 市场/收录方会读它）。填写纪律：

- **只填你真正实测过的版本**，标 `compatible`；
- 未实测的**不要填**，也不要标 `compatible`——宁可留空，不可虚标；
- 升级宿主后，先按「真实宿主兼容验证」的命令实测，再补矩阵条目。

### 真实宿主兼容验证

前置：Node.js **26.13.1**、npm、可访问 npm registry。无需全局安装 DSH 或 pnpm：脚本在私有临时目录安装固定版本的 `@deepseek-ai/dsh` 与 pnpm，隔离 `HOME`、`DSH_HOME`、`DSH_AGENTS_HOME`、XDG、缓存与临时目录，结束后清理。

完整示例（在仓库根目录执行；先构建再打包当前候选，对三个宿主各跑一次）：

```bash
npm ci
npm run build
TGZ_DIR="$(mktemp -d)"
TGZ_PATH="$TGZ_DIR/$(npm pack --pack-destination "$TGZ_DIR" --silent | tail -n 1)"
node scripts/verify-dsh-host.mjs --tgz "$TGZ_PATH" --expect 0.3.0-rc.4
node scripts/verify-dsh-host.mjs --tgz "$TGZ_PATH" --expect 0.4.0-alpha.1
node scripts/verify-dsh-host.mjs --tgz "$TGZ_PATH" --expect 0.4.0-rc.2
```

`--tgz` 必须是归档的绝对路径，`--expect` 只能是当前支持的三个精确宿主版本（`0.3.0-rc.4`、`0.4.0-alpha.1`、`0.4.0-rc.2`）。脚本安装 `@deepseek-ai/dsh@<expect>` 并核对安装版本与 `dsh --version`，用真实 `dsh plugin --profile verify add <tgz>` 安装候选，核对 profile 内插件版本与归档一致、宿主兼容门禁接受清单、`--dump-config` 包含两个插件条目，启动真实宿主并通过临时探针确认 `subagentDirectorCards` 就绪及关键工具注册，最后用 `dsh plugin ... remove` 卸载并确认依赖、文件、配置与卸载后探针均无残留。失败时输出失败命令与原始输出并清理临时根。

### PR CI 与发布边界

`.github/workflows/ci.yml` 包含两类 PR 检查：

- Node.js 22：`npm ci`、生产依赖 critical 审计、类型检查、测试、构建（既有依赖级门禁，保持不变）。
- Node.js 26.13.1 矩阵：对 `0.3.0-rc.4`、`0.4.0-alpha.1` 与 `0.4.0-rc.2` 分别构建并打包当前本地 tgz，调用 `scripts/verify-dsh-host.mjs` 跑真实宿主门禁；`0.4.0-rc.2` 额外验证 fork 继承事件与 preset 锁定、provider 注册/卸载生命周期。

PR CI 权限仅为 `contents: read`，只安装与验证本地候选归档，不发布、不读取发布凭据、不修改 dist-tag 或 release 工作流；CI 是否通过以 GitHub 上实际运行结果为准。`0.4.0-alpha.1` 等 alpha/next 宿主适配只按「发布流程」发 **npm beta**（`npm publish --tag beta`，绝不动 `latest`），等对应 DSH 进入 rc 后再走正式版流程。

## 提交与分支约定

- **commit 信息用中文**，说清「改了什么、为什么」；一个提交做一件事。
- **分支**：迁移/开发用 `dev-<DSH 版本>`（例如 `dev-0.2.1.alpha.2`）；**发版走 `main`**。
- 不要把 `main` 与 `dev-*` 互相强行同步——两者承担不同职责，落后/领先是正常状态。

## 发布流程

1. **先在 `dev-<DSH 版本>` 分支验证**，通过后发 **npm beta**：
   ```bash
   npm publish --tag beta   # 绝不动 latest
   ```
2. **`latest` 只跟随 DSH 的 rc 版**：
   - 面向 DSH **alpha / next 线**的适配**只发 beta**，不进 `latest`；
   - 等对应 DSH 走到 **rc** 阶段，再正式发布。
   > 原因：alpha/next 线接口仍在变，把 `latest` 绑上去会让普通用户被兼容门禁拦在门外。
3. **正式版**（进 `latest`）需要：bump `package.json` 版本 + 写 `CHANGELOG.md` 对应段落
   + 打 git tag + 建 GitHub Release + `npm publish`（默认 latest）。
4. **beta 提交只 bump `package.json`，不写 CHANGELOG 段落**（正式版才写）。
5. 推送 `v*` tag 后由既有 `.github/workflows/release.yml` 统一发布：先校验 tag 与 `package.json` 版本完全一致；`X.Y.Z` 发布 npm `latest` 并创建正式 GitHub Release，`X.Y.Z-beta.N` 发布 `--tag beta` 并创建 `--prerelease` Release，其他格式直接拒绝；npm 版本或 GitHub Release 已存在时幂等跳过对应步骤。不再另建独立 beta 工作流。

## 提 PR

- 一个 PR 只做一件事，范围尽量小。
- 在描述里讲**为什么**（动机 / 现象 / 根因），实现细节让 diff 自己说话。
- **附可复核的证据**：跑了什么命令、实际输出是什么。不要只写「已测试通过」。
- 改到 `peerDependencies` / 兼容矩阵的 PR，请附上对应宿主的实测结果。
- CI 必须全绿（有 CI 的仓库）。

## 许可证

本项目基于 **MIT** 许可证。提交贡献即表示你同意以相同许可证发布你的改动。
