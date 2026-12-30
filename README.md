<div align="center">

# 🎬 Subagent Director 子代理导演

**为 DeepSeek Harness 的 subagent 指定 LLM 供应商与模型，并用「角色卡」打包固定提示词与委派分工**

[![npm version](https://img.shields.io/npm/v/dsh-plugin-subagent-director?style=flat-square&logo=npm)](https://www.npmjs.com/package/dsh-plugin-subagent-director)
[![npm downloads](https://img.shields.io/npm/dm/dsh-plugin-subagent-director?style=flat-square&logo=npm)](https://www.npmjs.com/package/dsh-plugin-subagent-director)
[![license](https://img.shields.io/npm/l/dsh-plugin-subagent-director?style=flat-square)](LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D22.19.0-brightgreen?style=flat-square&logo=node.js)](package.json)
[![GitHub release](https://img.shields.io/github/v/release/SeverusZh/dsh-plugin-subagent-director?style=flat-square&logo=github)](https://github.com/SeverusZh/dsh-plugin-subagent-director/releases)
[![GitHub stars](https://img.shields.io/github/stars/SeverusZh/dsh-plugin-subagent-director?style=flat-square&logo=github)](https://github.com/SeverusZh/dsh-plugin-subagent-director)
[![DSH](https://img.shields.io/badge/DSH-0.3.0--rc.1%20%7C%200.4.0--rc.2-blue?style=flat-square)](https://github.com/deepseek-ai/deepseek-harness)
[![Awesome DSH Plugin](https://awesome-dsh-plugin.com/badge.svg)](https://awesome-dsh-plugin.com)

</div>

**Subagent Director** 是一个 out-of-tree 的 DeepSeek Harness 插件，用于为 subagent 指定 LLM 供应商与模型，并通过「角色卡」打包固定系统提示词、persona 与委派分工。

> **0.12.2-beta.0** · [更新说明](CHANGELOG.md) · [npm](https://www.npmjs.com/package/dsh-plugin-subagent-director) · [GitHub Releases](https://github.com/SeverusZh/dsh-plugin-subagent-director/releases)

---

## ✨ 功能特性 / Features

- **供应商与模型选择** —— 为 subagent 配置默认 LLM 供应商（route）与模型；每次委派也可以由模型显式指定 `provider` / `model`；
- **受控的模型选择** —— provider/model 只从官方 `subagent-model-selection` 授权列表
  （`allowedModels`）中选择：显式传入未授权路由为硬错误，角色/默认层未授权路由被
  丢弃并回退继承（不与官方 dsh-tool-subagent 双重写模型路由）；
- **配置热更新** —— settings.yaml / 插件配置页的改动即时生效，无需重启；
- **角色卡** —— 每张卡打包名称、模型绑定、固定系统提示词、persona、推荐/不推荐委派指引、标签与可选 Agent Preset；一张卡一个 JSON 文件，独立于插件公共配置；
- **固定角色提示词** —— 委派时为该子会话注入固定系统提示词与 persona；运行中的子代理保持启动时的提示词快照，编辑卡片不会改写它；
- **提示词分层** —— 卡池按受众与可见工具面注入：Director 根与 Director 子代理读取 compact 索引，普通子代理默认零卡池，非 Director 根仅在可见卡片消费面时读取 full 索引；规则段与状态段分离，索引按卡片 id 稳定排序；
- **角色事实常驻** —— 卡片快照写入子会话日志，续轮、压缩重建与冷恢复按“回执 → 绑定 → 最近已提交文本”解析同一段文本，不再触发撤回通知；
- **导入导出与批量操作** —— 单卡或批量 JSON 导入导出、跳过/覆盖/保留两者冲突策略，批量启用、停用、删除与导出；
- **旧角色迁移** —— 一键把旧版 `roles` 转为角色卡，保留默认角色、persona 与模型绑定，旧工具集信息转为备注；
- **权重与关闭池** —— 卡片按成功委派次数与空闲时间计算权重；闲置过久或仅用过一次再闲置 30 天的卡片进入关闭池，不再占用主代理提示词，但显式按 id 委派仍然可用；默认卡、导入/迁移卡与 `neverClose` 卡豁免；
- **卡片检索** —— Director 模式提供 `subagent_card_search` 与 `subagent_card_get`，主代理先检索、复用或恢复已有卡片，没有匹配时才建卡；
- **四级回退链** —— 单次调用参数 > 角色卡绑定 > 插件默认 > 继承主代理（未配置时零侵入）；
- **主代理指引** —— 系统提示自动注入角色卡清单，分别说明每张卡的推荐委派与不推荐委派场景；
- **Director 模式** —— 主代理专注规划、委派与验收。角色卡负责持续协作，已启用的官方 Codex 和 Claude Code 工具可接手独立的一次性任务。默认开启 Agent Teams。
- **配置界面** —— 插件详情页内现代卡片库（插件列表 → dsh-plugin-subagent-director）：搜索、按状态筛选、按权重/最近使用/名称排序、批量、卡片编辑器、导入导出与迁移；每张卡显示使用中/关闭池/已停用、使用次数与最近使用时间，并提供「永不入池」开关；亮暗主题通用，设置面板不再承载本插件配置；
- **continuable 后台** —— 返回可续聊子代理 id，配合 send_message 持续委派；
- **释放可持续子代理** —— 模型可见工具 `close_subagent(subagent_id)` 与子代理会话
  页的「终止可持续状态」按钮，释放本插件启动并保留 activation 凭证的 continuable
  子代理；只覆盖当前进程与当前 activation，send_message 冷恢复后的新 activation 不再跟踪；
  同 child 身份未决冲突时安全拒绝，仅在捕获 run 或公共 `agents.get` 的精确 Agent 与凭证
  匹配时关闭当前激活，不处置歧义目标、不误报已关闭或清除绑定；
  DSH 0.2.2 起宿主不再提供按 id 关闭任意子代理的公开 API；
- **可观测性** —— 打开子代理会话时，composer 下方显示其实际运行的供应商/模型
  （从会话 `request/header` 记录读取真实路由；读不到时优雅降级）；

## 📦 安装 / Install

### 安装

```bash
dsh plugin --profile <name> add dsh-plugin-subagent-director
```

或本地开发时以 `dsh plugin --profile <name> add link:<绝对路径>` 挂载本地 checkout
（配置示例见下）。

### 安装注意事项

- 推荐直接 `dsh plugin --profile <name> add dsh-plugin-subagent-director`（npm
  发布版已包含构建产物，peer 依赖由 DSH 的 `$DSH_HOME/profiles/node_modules`
  fallback 提供，开箱即用）。
- 本地 `link:` 开发时：git 仓库不包含 `lib/`（已被 .gitignore），挂载前需先
  `npm install && npm run build`；且 checkout 需位于 `$DSH_HOME/profiles/` 下
  （或仓库自带 node_modules），否则 `@deepseek-ai/*` peer 依赖会报
  `ERR_MODULE_NOT_FOUND`。

## 🚀 快速开始 / Quick Start

先在插件页创建角色卡（例如 `code-reviewer`），再在对话中委派：

```text
subagent_role({ role: "code-reviewer", prompt: "审查这次改动" })
subagent_role({ role: "translator", prompt: "把 README.md 翻译成英文" })
```

`role` 参数是角色卡 id；未命中 id 时会按卡片名称精确匹配（多个同名卡取定义顺序
第一个并提示）。建议始终用 id，见系统提示中的 Delegate 行。

> **`subagent_role` 与内置 `subagent` 是两个不同的工具。** 本插件注册的是
> `subagent_role`（工具名由 `toolName` 配置，默认 `subagent_role`）；DSH 基础
> bundle 另有内置的 `subagent` / `subagent_fork`，两者在同一次请求的工具清单里
> **并存**。只有走 `subagent_role` 才会应用角色卡的固定系统提示词、persona、模型绑定与可选
> `agentPreset`；模型改用内置 `subagent` 时这些都不生效（模型选择由官方
> dsh-tool-subagent 的 `modelSelectionSettings` 负责）。
> 因此需要角色语义时，请在提示里明确要求调用 `subagent_role`。

## 🖼️ 界面预览 / Screenshots

以下截图来自本地一次性预览实例，示例数据仅用于演示：

![角色卡库](docs/assets/screenshots/character-cards.png)

![角色卡编辑器](docs/assets/screenshots/character-card-editor.png)

## ⚙️ 配置 / Configuration

`dsh plugin add` 会通过插件包自带的 `cordis.patch.yml` 自动挂载主条目与桥接条目
（`subagent-director` / `subagent-director-bridge`，桥接条目用于把设置命名空间
暴露给 Web UI），**不需要**手动 `insert`。需要覆盖默认配置时按 id 覆盖主条目：

```yaml
- id: subagent-director
  name: dsh-plugin-subagent-director
  config:
    subagentProvider: spawn      # 传输：spawn（无父上下文）/ fork（继承父历史）
    toolName: subagent_role      # 本插件注册的模型可见工具名（不是内置 subagent）
    enableRunInBackground: true
    backgroundMode: one-shot     # one-shot 或 continuable
    maxDepth: 3
    directorProvider: spawn      # Director 模式的传输；需支持独立 Agent Preset
    directorWorkerPreset: standard # 卡片未绑定工作预设时的默认值
    directorTeamDefault: true    # 新 Director 会话默认开启 Agent Teams
    promptLayering: layered      # layered（默认）或 legacy（回退全量卡池与前台释放）
    cardPoolAudience: main-and-director # 或 all-delegators（普通子代理也注入卡池）
    cardPoolDetail: compact      # Director 受众索引详细度；或 full
```

> 注意：不要再用 `- insert:` 添加这两个条目，否则启动会报
> `duplicate loader entry id`。

提示词分层在 `layered`（默认）下按“卡片消费面”而非“是否子代理”注入：Director 根与
Director 子代理得到 compact 索引（字段 160/96，段上限 2600 字符），普通子代理默认零卡池，
非 Director 根只有在工具目录可见 `subagent_role` 或 `subagent_card_*` 时才得到 full 索引
（字段 480/480，段上限 6000 字符）；工具目录不可读时，Director 根与 Director 子代理仍保留
compact 索引且不告警，非 Director 根与普通子代理按无消费面处理并告警。规则段
`subagent-director:cards-policy` 与状态索引段 `subagent-director:cards` 分离，索引按
卡片 id 升序，排名变化不再导致整段重排。配置 `promptLayering: legacy` 可恢复旧的全量
卡池与前台结束释放绑定的行为，重启生效。

角色卡数据**不在**上述配置中：它由 DSH 存储域 `subagent_director` 持久化，每张卡
一个 JSON 文档（默认位于 `<storage-root>/subagent_director/cards/<id>.json`）。
配置中的 `roles` / `defaultRole` 仅作为旧数据迁移来源保留。

## 🎭 角色卡 / Character Cards

角色卡是独立的委派单元，包含主代理可见的委派指引，以及子代理运行时的固定角色
提示词。核心字段：

- `id` / `name` / `emoji` / `accent` / `tags`：身份与展示；
- `model`：可选的 `{ provider, model, reasoningEffort }` 路由，留空继承插件默认或父代理；
- `systemPrompt`：注入子代理会话的固定系统提示词；
- `persona`：追加在系统提示词之后的身份与风格文本；
- `delegationGuidance`：给主代理看的推荐委派场景；
- `avoidGuidance`：给主代理看的不推荐委派场景；
- `agentPreset`：可选的 DSH Agent Preset，用于工具组合；
- `neverClose`：设为永不进入关闭池；
- `mainAgentEditable`：缺省开启；关闭后主代理不能用 `subagent_card_update` 改动该卡，设置页仍可编辑；
- `enabled` / `notes` / `createdAt` / `updatedAt`：状态与人读信息。

卡片以 per-record JSON 保存，可单张或批量导入导出。导出集合示例：

```json
{
  "kind": "subagent-director/character-card-collection",
  "version": 2,
  "exportedAt": "2026-11-27T00:00:00.000Z",
  "cards": [
    {
      "id": "code-reviewer",
      "name": "Code Reviewer",
      "delegationGuidance": "Review diffs for correctness and regressions.",
      "avoidGuidance": "Do not use for writing new features or for questions that need no review.",
      "systemPrompt": "You are a rigorous code reviewer.",
      "model": { "provider": "ollama-pro", "model": "deepseek-v4.1-flash:1017" },
      "tags": ["code", "review"]
    }
  ]
}
```

导入支持单卡、集合、数组或裸卡片对象；冲突时可跳过、覆盖或保留两者。旧版
`roles` 可从同一页面一键迁移，迁移后建议勾选清除旧配置字段。字段与存储格式见
[docs/character-cards.md](docs/character-cards.md)。

卡片权重为 `1.6 * ln(1 + 使用次数) + 0.5 ^ (空闲天数 / 30)`。默认卡、导入/迁移卡与
`neverClose` 卡豁免关闭池；其他卡片空闲 90 天，或使用不超过 1 次且空闲 30 天，即进入
关闭池。关闭池不会删除卡片：显式按 id 委派一次即刷新使用并自动恢复，也可以在卡片上打开
「永不入池」开关。关闭池只影响提示词与检索的默认可见性，不影响显式按 id 委派。

设置页显示每张卡的状态、使用次数与最近使用时间，可按状态筛选并按权重、最近使用或名称
排序；「关闭池」筛选只显示进入关闭池且仍启用的卡片，已停用卡片统一归入「已停用」。页面
重新获得焦点或恢复可见时会刷新卡库快照，常开页面每分钟重算一次关闭池边界；「永不入池」
开关只写入 `neverClose`，不刷新更新时间。

升级到 0.9.0 时，旧 `local` 卡没有使用记录，按创建时间计算空闲：创建超过 30 天且使用
不超过 1 次、或超过 90 天的卡片会进入关闭池；内置导演卡、默认卡、`neverClose` 卡片与
非 `local` 来源的卡片不受影响。按上述方式即可恢复，卡片不会被删除。

## 🎬 Director 模式 / Director Mode

Director Mode 是 0.8.5 引入的 **Agent Preset**，不再是命令或工具。在会话预设中选择
「导演模式」即可进入。DSH 不会对第三方预设的 `name` / `description` 做运行时翻译，
因此菜单统一显示插件声明的中文名称。

- 主代理只做编排。工具目录和执行守卫都限制其直接使用 bash、文件读写、搜索、技能、工作流、
  MCP、`subagent` 与 `subagent_fork`。角色卡管理、`close_subagent`、`list_agents`、
  `send_message`、`wait_agent`、`ask_user_question`、`session_send_message` 与任务板继续可用。
- 在 DSH 中启用官方 Codex 或 Claude Code 子代理后，根导演可用 `subagent_codex` 或
  `subagent_claude_code` 委派一次性工作。工具返回名称，结果由完成通知送达。外部执行使用
  自己的模型和权限，无法续聊。`directorNativeTools: []` 可恢复纯角色卡委派。
  支持按次选择思考等级的 Codex 工具会显示 `reasoning_effort`，省略时沿用 Codex 默认值。原版 DSH 0.3.0-rc.2 需另行启用[宿主兼容补丁](compat/README.md)。
  [导演模式指南](docs/director-mode.md) 包含多实例配置和混合编排示例。
- 角色卡委派使用 `subagent_role`，Director 会话要求填写 `role`。主代理先调用 `subagent_card_search` 检索（需要全文时用
  `subagent_card_get`），优先复用已有卡片或通过一次成功委派恢复关闭池卡片；没有匹配
  卡片时才调用 `subagent_card_create` 建卡，再用返回的 id 委派；指引或固定提示词需要
  修正时用 `subagent_card_update` 打补丁，被用户锁定主代理编辑的卡片会拒绝该调用。
  旧 `roles` 在
  Director 下不参与委派，需先迁移为角色卡。
- 委派默认后台执行：`subagent_role` 返回可持续子代理 id 后主代理继续工作，结果由运行时的
  结算通知送达；需要让子代理推进时用 `send_message`，需要让出等待时用 `wait_agent`，
  不轮询、不阻塞。传输不保留子会话、或实例关闭后台执行时，调用降级为前台等待，结果直接在
  工具返回中给出。
- 启用官方时间线插件后，导演主代理被允许并被要求维护共享任务树：先保存任务再委派，
  委派提示词带 `Timeline: tree=<id>; tasks=<ids>`，子代理的进展与阻塞由主代理落库，
  `wait_agent` 之前保存进度，最终答复前调用 `timeline_pull`。
- 内置导演卡 `director` 只出现在 Director 会话的指引与 role 解析中；设置面板不展示、
  导出不包含，也不能被同 id 卡片覆盖。它用于需要拆解和协调的任务，默认绑定
  `director` 预设，作为可继续向下委派的导演层；普通卡片未绑定预设时才回退
  `standard`。
- 新 Director 根会话默认开启 Agent Teams；多子代理任务使用共享任务板、write scope 与
  owner，任务板变更不会唤醒 `wait_agent`，需要推进时用 `send_message`；未开启 Agent Teams
  时退化为后台委派 + 结算通知，不引用任务板工具。
- 子代理失败时主代理不得接手其任务：重写卡片或提示词重试、通过团队重新分派，或带证据
  向用户报告阻塞。
- 角色卡子代理默认在 `standard` 预设上运行；卡片可以用 `agentPreset` 指定其他工作预设。
  Director 传输默认使用 `spawn`（支持独立 Agent Preset），可用 `directorProvider`
  覆盖；`fork` 会继承父上下文，不能用于 Director 的工作子代理。

> Director Mode 需要宿主提供 `agentPresets` 服务；缺失时插件其余功能照常，只是没有
> Director 预设。配置细节见 [docs/director-mode.md](docs/director-mode.md)。

## 🧭 与官方子代理选择器的适配 / Official Subagent Selector Adaptation

DSH alpha.4 起，官方内置 subagent 的模型选择收敛到 `subagent-model-selection` 设置段（`allowedModels` 授权列表）。本插件 v0.5.0 完全适配该机制：

- **只从授权列表选择** —— `route-resolver` 把 provider/model 约束在官方
  `subagent-model-selection.allowedModels` 内：显式传入未授权路由为**硬错误**；
  插件默认层 / 角色卡绑定层的未授权路由被**丢弃并回退继承主代理**；
- **不再双重写模型路由** —— 移除 rc 时代的 `applyDefaultRoute` 补丁缝，插件与
  官方选择器不会各自覆盖同一条路由（设置面板可选的 provider/model 即官方
  「插件-插件配置-Subagent池」里的选项）；
- **客户端半同步移植** —— 移除 rc 时代对 `@deepseek-ai/dsh-client-runtime/client`
  （`dsh-client-runtime` 包）的全部引用（alpha.4/alpha.5 宿主均不携带该包），dock 读数改读 alpha.4 会话
  `request/header` 记录，配置页在 alpha.4/alpha.5 宿主均可正常加载。

## 📖 术语 / Glossary

- **角色卡**：可导入导出的委派单元，独立于插件公共配置；
- **subagentProvider（传输）**：`spawn` / `fork` / `acp`——子代理跑在哪条传输链路上；
- **provider（LLM route）**：`deepseek-official`、pi-ai route——模型请求实际发给哪个供应商；
- **存储域**：DSH 的 `storageDomain` 设施；本插件使用 `subagent_director` 域，按记录保存卡片。

前两者是**两套命名空间**，配置时不要混淆。

## 🧩 兼容性 / Compatibility

DSH 0.2.1 起兼容门禁优先读取 `engines.dsh`。本插件声明 **`engines.dsh: ">=0.3.0-rc.1 || >=0.4.0-alpha.1 || >=0.4.0-rc.2"`**，全部 `@deepseek-ai/dsh-*` peer 同步声明同一范围；`@deepseek-ai/cordis` 与 `@deepseek-ai/schemastery` 的 peer 同时覆盖 `~4.3.0` 与 `~3.21.0`（`0.4.0-rc.2` 宿主）。本轮目标是已发布的 `0.4.0-rc.2`，回归基线为 `0.3.0-rc.4`：

| DSH 版本 | 状态 |
| --- | --- |
| 0.3.0-rc.1 | ✅ 历史版本：使用锁定依赖验证类型、测试、构建和模块加载 |
| 0.3.0-rc.2 | ✅ 历史版本：隔离宿主加载官方 Codex 和 Claude Code 提供方，验证工具可见性、提示词及委派路由 |
| 0.3.0-rc.4 | ✅ 隔离安装本候选包，验证真实宿主加载、投影与关闭语义、工具/设置/桥接及卸载清理（离线替身，无模型调用） |
| 0.4.0-alpha.1 | ✅ 历史版本：隔离安装本候选包，验证真实宿主加载、投影与客户端快照、工具/设置/桥接、关闭语义及卸载清理（离线替身，无模型调用） |
| 0.4.0-rc.2 | ✅ 隔离安装本候选包，验证真实 Loader 加载、fork 继承事件与 preset 锁定、provider 生命周期、投影与客户端快照、工具/设置/桥接、关闭与代际状态机及卸载清理（离线替身，无模型调用） |

> 只列出**实际跑过**的版本；未实测的不列。`0.4.0-rc.2` 为预发布版，不能视为正式 `0.4.0` 的验证结论。

DSH `0.4.0-rc.2` 与 `0.4.0-alpha.1` 宿主自身要求 Node.js **`^24.22.3 || >=26.13.1`**，本轮实测使用 Node.js 26.13.1；插件 `engines.node` 保持 `>=22.19.0`。`0.3.0-rc.1`/`rc.2` 为历史实测记录，本轮未重跑；`0.4.0-rc.2` 与 `0.3.0-rc.4` 的验证使用离线替身和真实宿主注册，未向外部模型发送请求。DSH 0.2.x 用户请停留在 **0.10.1**。

## 🛠️ 开发 / Develop

```bash
npm ci
npm test          # vitest
npm run typecheck
npm run build     # host(tsc) + client(rolldown bundle)
```

## ❓ FAQ

**为什么需要两个插件条目？**
DSH 的 Web API 只向白名单内的 settings 命名空间开放读写。本插件通过自注册的 `/subagent-director` HTTP 路由桥接自己的命名空间，而该路由依赖的 webServer 服务只能经 cordis `inject` 获取，因此拆成独立的 `subagent-director-bridge` 条目（无 Web 的 headless 场景它会自动不激活，主条目不受影响）。

**放在反向代理/网关后面，设置页提示「此服务器尚未提供设置桥接通道」怎么办？**
桥接路由默认只接受回环 Host（`localhost`、`127.0.0.0/8`、`[::1]`），避免设置写在无人看守的公网上裸奔。经反向代理用域名访问时 Host 不是回环地址，请求被 403 拒绝，而前端把任何失败都渲染成上面那句提示，看不出真实原因。把该域名加进白名单即可（端口与大小写不敏感）。

优先在 `config.yaml` 里配置桥接条目：

```yaml
- id: subagent-director-bridge
  name: dsh-plugin-subagent-director/bridge
  config:
    trustedHosts:
      - dsh.example.com
```

旧的逗号分隔环境变量仍保留作 fallback，与 Config 取并集：

```bash
DSH_SUBAGENT_DIRECTOR_TRUSTED_HOSTS=dsh.example.com
```

不配置时行为与之前完全一致（依旧只认回环）；白名单只解除这一层围栏，域名仍需通过你自己的认证层。

**未配置任何角色卡时行为如何？**
未配置任何角色卡且未配置默认模型时与未安装本插件完全一致（零侵入）。配置了
`defaultProvider`/`defaultModel` 时：若官方 `subagent-model-selection` 已启用并有
`allowedModels` 授权列表，默认路由仅在该列表内才生效（否则被丢弃并回退继承）；若
未配置授权列表，则保留插件默认行为并给出警告提示。

**升级后 `/orchestrate` 还能用吗？**
不能。0.8.5 移除了纯编排模式的命令、投影与提示词，请在会话预设中选择 Director
Mode。0.8.5 不再写入或读取 `orchestrate/change` 事件；旧会话日志中的该事件不会
阻止会话加载。

**新供应商/API 会自动出现吗？**
会。配置页订阅了供应商与设置变更事件，在 Models 页新增供应商/API key 后，下拉列表自动刷新，无需重启。

## 📄 许可证 / License

[MIT](./LICENSE) © Subagent Director contributors
