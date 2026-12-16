# Director Mode

Director Mode 是 0.8.5 引入的 Agent Preset。它不是命令，也不是工具：在会话预设中选择
「导演模式」后，主代理与子代理的工具面由该预设组成与宿主白名单守卫共同决定。

## 主代理

- 只保留编排工具：`subagent_role`、`subagent_card_search`、`subagent_card_get`、
  `subagent_card_create`、`subagent_card_update`、`close_subagent`、
  `list_agents` / `send_message` / `wait_agent`、`ask_user_question` 与 Agent Teams
  任务板；启用官方时间线插件时另允许 `timeline_tree` / `timeline_tasks` /
  `timeline_pull` / `timeline_read` / `timeline_reply`；另允许 `session_send_message`
  做跨会话编排；
- 根导演另可直接调用宿主已启用的 Codex 和 Claude Code 子代理工具。预设不挂载 bash、文件读写、搜索、技能、workflow、`subagent` 或 `subagent_fork`。工具目录和执行守卫共同限制非编排工具，包括动态挂载的 MCP 工具。
- `subagent_role` 在 Director agent scope 内覆盖为 `role` 必填，预设切换时自动挂载/
  卸载；旧 `roles` 不参与 Director 委派；
- 不做实际工作，也不在子代理失败后接手其任务；失败时重写卡片或提示词重试、通过团队
  重派，或带证据向用户报告。

## 官方外部子代理

在 DSH 的官方插件页启用所需的 `@deepseek-ai/dsh-subagent-codex` 或 `@deepseek-ai/dsh-subagent-claude-code`，并按各自要求完成环境与账号配置。导演复用宿主注册的工具，随工具加载和卸载更新可选项。工具出现在目录中只代表已注册，实际执行仍取决于原生后端是否就绪。

| 任务需要 | 导演委派入口 | 如何收取结果 |
| --- | --- | --- |
| 固定角色、指定工作预设、后续修订 | `subagent_role` | 默认返回可续聊子代理 id，收到完成通知后可用 `send_message` 继续 |
| 一次独立评审、界限清晰的实现或分析 | `subagent_codex` 或 `subagent_claude_code` | 立即返回名称，等待完成通知。下一轮需要带上必要上下文重新委派 |

外部工具接收 `description`、`prompt` 和可选的 `name`。提供方配置决定模型、权限、认证与递归限制。角色卡的模型回退链、固定提示词、`agentPreset`、`maxDepth` 和 `run_in_background` 均不应用于外部工具。外部执行可接触共享工作目录，其内部操作由原生后端管理。`send_message` 和 `close_subagent` 不适用于外部任务。

当宿主的 Codex 工具列出 `reasoning_effort` 时，导演可以逐次选择该工具允许的思考等级。工具名称决定模型，省略等级时使用 Codex 自身的默认设置。等级仅影响本次委派，其他并发任务和后续调用不受影响。原版 DSH 0.3.0-rc.2 需另行启用[宿主兼容补丁](../compat/README.md)，单独更新导演插件无法新增参数。

```text
subagent_codex({ description: "检查变更", prompt: "只读复核配置变更。", reasoning_effort: "high" })
subagent_codex_sol({ description: "审查并发", prompt: "核对并发隔离和资源释放。", reasoning_effort: "xhigh" })
subagent_codex_luna({ description: "核对文档", prompt: "检查示例与实际参数一致性。" })
```

例如，用一张开发卡完成实现后，再交给独立的 Codex 子代理审查。启用时间线时需在实际提示中带上已保存的树与任务 id。

```text
subagent_role({ role: "developer", description: "修复配置解析", prompt: "只改配置解析器和对应测试。保留空值语义，报告修改范围和测试结果。" })
```

等实现完成并确认写入已停止后，再发起审查。

```text
subagent_codex({ name: "config-review", description: "复核配置变更", prompt: "只读检查当前配置解析器和测试的差异。核对空值、缺省值及旧配置兼容性，给出位置、复现条件和结论。" })
```

同一写入范围只交给一名执行者。互不依赖的任务可并行，涉及相同文件的修改需串行。外部任务失败时先核实已写入内容，再决定是否重试。用户指定的工具不可用时报告阻塞，避免自动改用其他模型。

## 角色卡

- Director 会话中的 `subagent_role` 要求 `role` 必填。嵌套的导演子代理仍只通过角色卡向下委派。
- 先调用 `subagent_card_search` 检索（必要时 `subagent_card_get` 读全文），优先复用或恢复已有卡片；没有匹配卡片时才调用 `subagent_card_create` 创建，再用返回的 id 委派；
- 指引或固定提示词需要修正时调用 `subagent_card_update`：补丁语义，只能改内容字段，
  不能改 id、启用状态、永不入池、模型路由与主代理编辑锁；内置 `director` 卡与用户关闭
  `mainAgentEditable` 的卡片会被拒绝；
- 普通卡片未绑定 `agentPreset` 时，子代理默认运行在 `standard` 工作预设；内置 `director` 卡显式绑定 `director` 预设；
- 内置卡 `director` 只在 Director 会话的 guidance 与 role 解析中可见，不进入设置
  面板、导出或同 id 覆盖。
- 卡池按受众注入：Director 根与 Director 子代理读取 compact 索引（≤2600 字符），普通子代理
  默认零卡池，非 Director 根在可见卡片消费面时读取 full 索引（≤6000 字符）；常量规则段
  `subagent-director:cards-policy` 与状态索引段 `subagent-director:cards` 分离，索引按卡片
  id 升序。
- 工具目录不可读时按受众区分：Director 根与 Director 子代理是预设确定的受众，仍保留 compact
  索引且不告警；非 Director 根与普通子代理按无卡片消费面处理，不渲染卡池段并告警。

## 委派与等待

- 委派默认后台执行：`subagent_role` 立即返回可持续子代理 id，运行时在该子代理结束时向
  本会话投递结算通知；
- 主代理依赖结算通知整合结果。等待可续聊成员的消息时使用 `wait_agent`。有外部任务在途且只剩等待时，保存进度并结束当前轮次，由完成通知唤醒下一轮，收齐结果后再作最终答复。
- 传输不是 continuable 提供方（不保留子会话）或实例关闭后台执行（`enableRunInBackground:
  false`）时，Director 作用域的调用降级为前台等待，结果直接在工具返回中给出，并记入委派日志；
- 全局 `backgroundMode` 仍保持 `one-shot` 默认值；Director 的后台默认值来自 agent scope
  内的 shadow 工具，不影响其他预设。

## 时间线

官方时间线插件（`@deepseek-ai/dsh-timeline`）启用后，导演主代理获得全部 5 个规划工具，
契约段同时追加维护要求：

- 多步工作前用 `timeline_tree` 选择或开启目标树，用 `timeline_tasks` 把交付物拆成可验收任务；
- 先保存任务再委派，委派提示词必须带 `Timeline: tree=<id>; tasks=<ids>`、范围与完成标准；
- 子代理是 worker，不能改树；其进展与阻塞由主代理落库，标记完成前先核对证据；
- 等待子代理前保存进度；讨论用 `timeline_read` 读、`timeline_reply` 回复，并在确认前应用暂停/继续请求；
- 最终答复前对目标树调用 `timeline_pull`，继续可做的工作并复查一次阻塞依赖。

判定以该会话可见的工具目录为准：时间线未开启时整块不渲染，契约中不出现任何
`timeline_*` 字样；工具目录变化与预设切换都会重算 Director 的工具面。

## Agent Teams

新的 Director 根会话默认开启 Agent Teams。多子代理任务应使用共享任务板：

- 新建根会话默认开启，已有显式选择则保留；离开 Director 后保留当前选择；
- 为任务写清 subject、description、验收标准与 write scope；
- 任务板只接受主代理或可续聊成员作为负责人。一次性外部任务由主代理持有，记录外部执行名称，核对结果后再结项。嵌套导演可认领就绪任务，需要改派时联系主代理。
- 用 `send_message` 唤起或推进 owner，用 `wait_agent` 等待必需成员；
- 主代理在给出最终答复前收齐必需成员的结果；
- 任务板变更不会唤醒 `wait_agent`，需要成员行动时发 `send_message`；
- 未开启 Agent Teams 时，契约不引用任务板工具，协调退化为后台委派 + 结算通知 +
  `send_message` / `wait_agent`；
- 新的 Director 会话先开启 Teams，再按当前可见工具重算工具面；`team/mode` 变化会触发
  同一次重算，避免团队工具被旧白名单挡住。

## 配置

```yaml
- id: subagent-director
  name: dsh-plugin-subagent-director
  config:
    directorProvider: spawn       # 需支持独立 Agent Preset；fork 不可用
    directorWorkerPreset: standard
    directorTeamDefault: true
    directorNativeTools:
      - subagent_codex
      - subagent_codex_sol
      - subagent_codex_luna
      - subagent_claude_code
    promptLayering: layered       # layered（默认）或 legacy（回退旧卡池与前台释放）
    cardPoolAudience: main-and-director # 或 all-delegators
    cardPoolDetail: compact       # Director 受众索引详细度；或 full
```

`directorNativeTools` 的默认值如上。`subagent_codex_sol`、`subagent_codex_luna` 是可选的自定义实例，官方默认只提供 `subagent_codex`、`subagent_claude_code`。列表按完整名称匹配，显式配置会覆盖默认值，设为 `[]` 可恢复纯角色卡委派。最多填写 16 个名称，每个最长 64 个字符。其他实例可用 `subagent_codex_` 或 `subagent_claude_code_` 加小写字母、数字及下划线分隔的后缀。

导演核对 Cordis 加载器中的官方提供方和 `@deepseek-ai/dsh-tool-subagent` 条目。工具的 `provider` 必须指向对应的活动实例，且配置为 `maxDepth: provider-managed`。无法确认绑定、工具被同名定义遮蔽或宿主缺少加载器时，导演不会通过该入口委派。角色卡路径保持独立。

`promptLayering: legacy` 恢复旧的全量卡池与前台结束释放绑定的行为。以上组合层配置在重启后生效。

## 兼容

- 宿主缺少 `agentPresets` 服务时不会注册 Director 预设，插件其余功能照常；
- 旧会话日志中的 `orchestrate/change` 事件不会阻止加载；
- 0.8.5 不再提供 `/orchestrate`、编排投影或编排提示词。
