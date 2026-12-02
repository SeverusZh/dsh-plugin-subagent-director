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
- 预设不挂载 bash、文件读写/搜索、技能、workflow 或内置 subagent；宿主侧按白名单收窄工具目录，
  并在执行层按当前会话预设拦截所有非编排工具，包括动态挂载的 MCP 工具；
- `subagent_role` 在 Director agent scope 内覆盖为 `role` 必填，预设切换时自动挂载/
  卸载；旧 `roles` 不参与 Director 委派；
- 不做实际工作，也不在子代理失败后接手其任务；失败时重写卡片或提示词重试、通过团队
  重派，或带证据向用户报告。

## 角色卡

- 每个子代理都必须由角色卡唤起；Director 会话中的 `subagent_role` 要求 `role` 必填；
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
- 主代理依赖结算通知整合结果，需要推进子代理时用 `send_message`，需要让出等待时调用
  `wait_agent`；不轮询、不阻塞等待；
- 传输不保留子会话（无 `prepareContinuable`）或实例关闭后台执行（`enableRunInBackground:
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
    promptLayering: layered       # layered（默认）或 legacy（回退旧卡池与前台释放）
    cardPoolAudience: main-and-director # 或 all-delegators
    cardPoolDetail: compact       # Director 受众索引详细度；或 full
```

`promptLayering: legacy` 恢复旧的全量卡池与前台结束释放绑定的行为；三个字段均为组合层
配置，重启生效。

## 兼容

- 宿主缺少 `agentPresets` 服务时不会注册 Director 预设，插件其余功能照常；
- 旧会话日志中的 `orchestrate/change` 事件不会阻止加载；
- 0.8.5 不再提供 `/orchestrate`、编排投影或编排提示词。
