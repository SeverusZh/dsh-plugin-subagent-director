<div align="center">

# 🎬 Subagent Director

**Assign an LLM provider and model to DeepSeek Harness subagents, and package fixed prompts and delegation intent with character cards**

[![npm version](https://img.shields.io/npm/v/dsh-plugin-subagent-director?style=flat-square&logo=npm)](https://www.npmjs.com/package/dsh-plugin-subagent-director)
[![npm downloads](https://img.shields.io/npm/dm/dsh-plugin-subagent-director?style=flat-square&logo=npm)](https://www.npmjs.com/package/dsh-plugin-subagent-director)
[![license](https://img.shields.io/npm/l/dsh-plugin-subagent-director?style=flat-square)](LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D22.19.0-brightgreen?style=flat-square&logo=node.js)](package.json)
[![GitHub release](https://img.shields.io/github/v/release/SeverusZh/dsh-plugin-subagent-director?style=flat-square&logo=github)](https://github.com/SeverusZh/dsh-plugin-subagent-director/releases)
[![GitHub stars](https://img.shields.io/github/stars/SeverusZh/dsh-plugin-subagent-director?style=flat-square&logo=github)](https://github.com/SeverusZh/dsh-plugin-subagent-director)
[![DSH](https://img.shields.io/badge/DSH-0.3.0--rc.1%20%7C%200.4.0--rc.2-blue?style=flat-square)](https://github.com/deepseek-ai/deepseek-harness)
[![Awesome DSH Plugin](https://awesome-dsh-plugin.com/badge.svg)](https://awesome-dsh-plugin.com)

</div>

**Subagent Director** is an out-of-tree DeepSeek Harness plugin that lets you choose an LLM provider and model for subagents, and package fixed system prompts, personas, and delegation intent as character cards.

> **0.12.2-beta.0** · [Changelog](CHANGELOG.md) · [npm](https://www.npmjs.com/package/dsh-plugin-subagent-director) · [GitHub Releases](https://github.com/SeverusZh/dsh-plugin-subagent-director/releases)

---

## ✨ 功能特性 / Features

- **Provider/model selection** — a configurable default LLM provider (route) and model for subagents; each delegation can also specify `provider` / `model` explicitly from the model side;
- **Controlled model selection** — provider/model are chosen only from the official `subagent-model-selection` allowlist (`allowedModels`): an explicitly passed unauthorized route is a hard error, while unauthorized routes at the plugin-default / card-binding layer are dropped and fall back to inheritance (no double-writing of model routes with the official dsh-tool-subagent);
- **Hot configuration reload** — changes in settings.yaml / the plugin config page take effect immediately, no restart needed;
- **Character cards** — each card packages a name, model binding, fixed system prompt, persona, recommended/not-recommended delegation guidance, tags, and an optional Agent Preset; one JSON file per card, independent of the plugin's public configuration;
- **Fixed role prompt** — the child session receives the card's fixed system prompt and persona; a running child keeps the snapshot it started with, so editing a card never rewrites it;
- **Prompt layering** — the card pool is injected by audience and visible tool surface: Director roots and Director children get the compact index, ordinary children get no pool by default, and a non-Director root gets the full index only when a card consumer is visible; rules and status rows are separate sections, and the index is ordered by card id for a stable prefix;
- **Durable role facts** — the card snapshot is written into the child session log, so later turns, compaction rebuilds, and cold resumes resolve the same text through receipt → binding → latest committed text and never trigger a withdrawal notice;
- **Import, export, batch** — single or batch JSON import/export with skip/overwrite/keep-both conflict policies, plus batch enable, disable, delete, and export;
- **Legacy role migration** — one action converts the old `roles` into cards while preserving the default role, persona, and model binding; legacy tool-set data is kept as a note;
- **Weight and closed pool** — cards are weighted by successful delegations and idle time; cards idle too long, or used at most once and then idle for 30 days, leave the rendered prompt for the closed pool while explicit delegation by id still works; the default card, imported/migrated cards, and `neverClose` cards stay exempt;
- **Card search** — Director Mode exposes `subagent_card_search` and `subagent_card_get`, so the main agent searches, reuses, or restores an existing card before creating one;
- **Director Mode** — The root Director can combine role-bound collaboration with independent one-shot tasks through the official Codex and Claude Code tools. Agent Teams is on by default.
- **Four-layer fallback chain** — per-call args > card binding > plugin default > inherit from the parent agent (zero intrusion when unconfigured);
- **Main-agent guidance** — the system prompt auto-injects the card list, so the main agent knows when to delegate to whom;
- **Config UI** — a modern card library inside the plugin detail page (plugin list → dsh-plugin-subagent-director): search, state filters, weight/recent/name ordering, selection, card editor, import/export, and migration; each card shows in-use/closed-pool/disabled, its use count and last use, and a never-close switch; light and dark themes, and the settings panel no longer hosts this plugin's configuration;
- **Continuable background** — returns a durable subagent id for ongoing delegation with send_message;
- **Release continuable children** — a model-facing `close_subagent(subagent_id)` tool plus a "terminate continuable state" button on the subagent session page, releasing continuable subagents started by this plugin whose activation receipt is retained; this covers only the current process and activation, and a later send_message cold resume creates a new untracked activation; an unresolved same-child activation identity conflict is refused safely, closing the current activation only when the captured run or the exact Agent from public `agents.get` matches the receipt, without disposing ambiguous targets, falsely reporting closed, or clearing a binding; since DSH 0.2.2 the host no longer exposes a public per-child close API;
- **Observability** — when a subagent session is opened, its actual provider/model is shown below the composer (the real route is read from the session's `request/header` records; graceful degradation when unavailable);

## 📦 安装 / Install

### Install

```bash
dsh plugin --profile <name> add dsh-plugin-subagent-director
```

Or, for local development, mount a local checkout with `dsh plugin --profile <name> add link:<absolute path>`
(see the configuration example below).

### Installation notes

- Prefer `dsh plugin --profile <name> add dsh-plugin-subagent-director` directly (the npm
  release already includes the build output; peer dependencies are provided by DSH's
  `$DSH_HOME/profiles/node_modules` fallback, so it works out of the box).
- For local `link:` development: the git repo does not contain `lib/` (it is .gitignore'd),
  so run `npm install && npm run build` before mounting; and the checkout must live under
  `$DSH_HOME/profiles/` (or the repo must carry its own node_modules), otherwise the
  `@deepseek-ai/*` peer dependencies fail with `ERR_MODULE_NOT_FOUND`.

## 🚀 快速开始 / Quick Start

Create a card on the plugin page first (for example `code-reviewer`), then delegate:

```text
subagent_role({ role: "code-reviewer", prompt: "Review this change" })
subagent_role({ role: "translator", prompt: "Translate README.md into English" })
```

The `role` argument is the character-card id; when it misses an id it is matched exactly by
the card name (the first of same-named cards in definition order is used, with a notice).
Using ids is recommended, see the Delegate line in the system prompt.

> **`subagent_role` and the built-in `subagent` are two different tools.** This plugin
> registers `subagent_role` (the tool name comes from the `toolName` config, `subagent_role`
> by default); the DSH base bundle also ships the built-in `subagent` / `subagent_fork`, and
> both appear **side by side** in the tool list of the same request. Only calls through
> `subagent_role` applies the card's fixed system prompt, persona, model binding, and optional
> `agentPreset`; switching to the built-in `subagent` disables all of them (model selection is
> handled by the official dsh-tool-subagent's `modelSelectionSettings`).
> So when role semantics are needed, explicitly ask in the prompt to call `subagent_role`.

## 🖼️ 界面预览 / Screenshots

The screenshot below comes from a throwaway local preview instance; the example data is for demonstration only:

![Character-card library](docs/assets/screenshots/character-cards.png)

![Character-card editor](docs/assets/screenshots/character-card-editor.png)

## ⚙️ 配置 / Configuration

`dsh plugin add` auto-mounts the main and bridge entries (via the `cordis.patch.yml` shipped
with the package — `subagent-director` / `subagent-director-bridge`; the bridge entry exposes
the settings namespace to the Web UI), so you do **not** `insert` them manually. To override
the default configuration, override the main entry by id:

```yaml
- id: subagent-director
  name: dsh-plugin-subagent-director
  config:
    subagentProvider: spawn      # 传输：spawn（无父上下文）/ fork（继承父历史）
    toolName: subagent_role      # 本插件注册的模型可见工具名（不是内置 subagent）
    enableRunInBackground: true
    backgroundMode: one-shot     # one-shot 或 continuable
    maxDepth: 3
    promptLayering: layered      # layered (default) or legacy (full pool, release on settle)
    cardPoolAudience: main-and-director # or all-delegators (also inject into ordinary children)
    cardPoolDetail: compact      # index detail for Director audiences; or full
```

> Note: do not add these two entries with `- insert:` again, or startup fails with
> `duplicate loader entry id`.

Under the default `layered` mode the pool follows the card consumption surface, not the
subagent flag: Director roots and Director children get the compact index (fields 160/96,
section cap 2600 characters), ordinary children get no pool, and a non-Director root gets the
full index (fields 480/480, cap 6000) only when `subagent_role` or a `subagent_card_*` tool is
visible. When the tool catalog is unreadable, Director roots and Director children keep the
compact index without a warning, while non-Director roots and ordinary children treat it as no
surface and report it. The constant rules
live in `subagent-director:cards-policy`, the status rows keep the old
`subagent-director:cards` name, and rows are ordered by card id so ranking changes never
reorder the prefix. Set `promptLayering: legacy` to restore the old full pool and
release-on-settle behavior; a restart applies the change.

Character cards are **not** stored in the configuration above: they live in the DSH storage
domain `subagent_director`, one JSON document per card (by default under
`<storage-root>/subagent_director/cards/<id>.json`). `roles` / `defaultRole` remain only as a
migration source for older data.

## 🎭 角色卡 / Character Cards

A character card is an independent delegation unit: it carries the delegation guidance the
main agent reads and the fixed role prompt the child session receives. Core fields:

- `id` / `name` / `emoji` / `accent` / `tags`: identity and presentation;
- `model`: optional `{ provider, model, reasoningEffort }` route; empty inherits the plugin default or the parent model;
- `systemPrompt`: fixed system prompt injected into the child session;
- `persona`: identity and style text appended after the system prompt;
- `delegationGuidance`: guidance shown to the main agent;
- `agentPreset`: optional DSH Agent Preset for tool composition;
- `neverClose`: keep the card out of the closed pool;
- `mainAgentEditable`: on by default; when off, the main agent cannot change the card with `subagent_card_update` while the settings page still can;
- `enabled` / `notes` / `createdAt` / `updatedAt`: state and human-only information.

Cards are saved as per-record JSON and can be imported or exported one at a time or in bulk.
Example collection:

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

Import accepts a single card, a collection, an array, or a bare card object. When an id
already exists you can skip, overwrite, or keep both. The old `roles` can be migrated from
the same page; clearing the legacy settings fields is recommended after migration. See
[docs/character-cards.md](docs/character-cards.md) for fields and storage details.

Card weight is `1.6 * ln(1 + uses) + 0.5 ^ (idleDays / 30)`. The default card,
imported/migrated cards, and `neverClose` cards are exempt from the closed pool; every other
card enters it after 90 idle days, or after 30 idle days when used at most once. The closed
pool never deletes a card: delegate to it by id once to refresh its use and restore it, or
turn on its never-close switch. The pool only changes prompt and search visibility, so
explicit delegation by id keeps working.

The settings page shows each card's state, use count, and last use, filters by state, and
orders by weight, recent use, or name. The closed-pool filter lists only cards that are
closed and still enabled; disabled cards stay under Disabled. The page reloads the library
snapshot when it regains focus or visibility and re-reads the clock once a minute while it
stays open; the never-close switch only writes `neverClose` without refreshing the update
time.

Upgrading to 0.9.0: local cards created before the release have no usage record, so idle time
is counted from `createdAt`. Cards older than 30 days with at most one use, or older than 90
days, enter the closed pool; the built-in Director card, the default card, `neverClose`
cards, and cards whose source is not `local` are exempt. Cards are never deleted and the
paths above restore them.

## 🎬 Director Mode

Director Mode is an **Agent Preset** introduced in 0.8.5; it is no longer a command or a
tool. Select 「导演模式」 as the session preset to enter it. DSH does not translate
third-party preset metadata at runtime, so the declared Chinese label is shown in every
locale.

- The main agent keeps card management, `close_subagent`, `list_agents`, `send_message`,
  `wait_agent`, `ask_user_question`, `session_send_message` and the Agent Teams task board.
  The tool catalog and execution guard block shell, file access, search, skills, workflows,
  MCP tools, `subagent` and `subagent_fork`.
- Enable the official Codex or Claude Code subagent bundle in DSH to let the root Director
  delegate a bounded task through `subagent_codex` or `subagent_claude_code`. The optional
  `subagent_codex_sol` and `subagent_codex_luna` instances are also recognized when registered.
  Each call takes `description`, `prompt` and an optional `name`. It returns a name immediately
  and sends the result in a completion notice. The provider controls the model and permissions.
  Codex tools that advertise `reasoning_effort` accept a level for that call. Omit it to keep the Codex default.
  Stock DSH 0.3.0-rc.2 requires the optional [host patch](compat/README.md) for this feature.
  There is no card injection or follow-up inbox. The lead tracks these tasks on the board.
  Nested Directors keep using cards. Set `directorNativeTools: []` to disable one-shot routing,
  or supply an exact list of trusted tool names to replace the defaults. Apply composition changes
  on restart. [Director Mode guide](docs/director-mode.md) covers examples and configuration.
- Card delegation requires `role` on `subagent_role` in Director sessions. The main agent first
  calls `subagent_card_search` (and `subagent_card_get` when full text is needed), reuses an
  existing card, or restores a closed-pool card through one successful delegation; only when
  no card matches does it call `subagent_card_create` and delegate to the returned id. It
  repairs wrong guidance or a stale child prompt with `subagent_card_update`, and a card the
  user locked against main-agent edits rejects that call.
  Legacy `roles` are not accepted in Director Mode; migrate them to cards.
- Delegations run in the background by default: `subagent_role` returns a durable subagent id
  immediately and the runtime reports the outcome as a completion notice. Use `send_message`
  when a teammate must act again and `wait_agent` to yield; never poll and never block. A
  transport that cannot keep the child conversation, or an instance with background execution
  disabled, degrades the call to a foreground wait whose result arrives in the tool response.
- With the official Timeline plugin enabled, the Director main agent may and must maintain the
  shared task tree: save tasks before delegating, carry `Timeline: tree=<id>; tasks=<ids>` in
  every assignment, record worker progress and blockers itself, save progress before
  `wait_agent`, and call `timeline_pull` before the final answer.
- The built-in `director` card appears only in Director session guidance and role
  resolution; it is not shown in the settings page, not exported, and cannot be
  overridden by a same-id card. It coordinates decomposition-heavy work and binds the
  `director` preset by default, forming another delegation layer; ordinary cards that
  bind no preset fall back to `standard`.
- New Director root sessions enable Agent Teams by default; multi-worker work uses the
  shared task board, write scopes, and owners, and a task-board change does not wake
  `wait_agent`, so use `send_message` when a teammate must act. Without Agent Teams the
  session degrades to background delegations plus completion notices and never references the
  task-board tools.
- The main agent must not take over a failed subagent's task. It retries with a corrected
  card or prompt, reassigns through the team, or reports the blocker with evidence.
- Card-bound children run on the `standard` preset by default; a card may set `agentPreset` to
  another worker preset. Director Mode uses the `spawn` transport by default (it supports
  independent Agent Presets); override it with `directorProvider`. `fork` inherits the
  parent composition and cannot run Director worker cards.

> Director Mode requires the host's `agentPresets` service. Without it, every other
> plugin feature keeps working and only the Director preset is unavailable. See
> [docs/director-mode.md](docs/director-mode.md) for configuration details.

## 🧭 与官方子代理选择器的适配 / Official Subagent Selector Adaptation

Since DSH alpha.4, the built-in subagent's model selection converges on the official `subagent-model-selection` settings section (the `allowedModels` allowlist). This plugin v0.5.0 fully adapts to that mechanism:

- **Select only from the allowlist** — `route-resolver` constrains provider/model to the
  official `subagent-model-selection.allowedModels`: an explicitly passed unauthorized route is
  a **hard error**; unauthorized routes at the plugin-default / card-binding layer are
  **dropped and fall back to inherit from the main agent**;
- **No more double-writing of model routes** — the rc-era `applyDefaultRoute` patch seam is
  removed, so the plugin and the official selector never overwrite the same route
  (the provider/model selectable in the settings panel are exactly the options in the official
  "Plugins → plugin config → Subagent pool");
- **Client half migrated in step** — all rc-era references to
  `@deepseek-ai/dsh-client-runtime/client` (the `dsh-client-runtime` package) are removed
  (neither the alpha.4 nor alpha.5 host carries that package); the dock reading now reads the
  alpha.4 session `request/header` records, and the config page loads normally on both alpha.4
  and alpha.5 hosts.

## 📖 术语 / Glossary

- **Character card**: a portable delegation unit, independent of the plugin's public configuration;
- **subagentProvider (transport)**: `spawn` / `fork` / `acp` — which transport link the subagent runs on;
- **provider (LLM route)**: `deepseek-official`, pi-ai route — which provider the model request is actually sent to;
- **Storage domain**: the DSH `storageDomain` facility; this plugin uses the `subagent_director` domain and stores cards per record.

The first two are **two separate namespaces**; do not confuse them when configuring.

## 🧩 兼容性 / Compatibility

Since DSH 0.2.1 the compatibility gate prefers `engines.dsh`. This plugin declares **`engines.dsh: ">=0.3.0-rc.1 || >=0.4.0-alpha.1 || >=0.4.0-rc.2"`** and keeps all `@deepseek-ai/dsh-*` peers on the same range; the `@deepseek-ai/cordis` and `@deepseek-ai/schemastery` peers also cover `~4.3.0` and `~3.21.0` (the `0.4.0-rc.2` host). This round targets the published `0.4.0-rc.2`, with `0.3.0-rc.4` as the regression baseline:

| DSH version | Status |
| --- | --- |
| 0.3.0-rc.1 | ✅ Historical: type checks, tests, build and module loading with the locked dependencies |
| 0.3.0-rc.2 | ✅ Historical: an isolated host loaded the official Codex and Claude Code providers and checked tool visibility, prompt assembly and delegation routing |
| 0.3.0-rc.4 | ✅ Installed this candidate in isolation; verified real-host loading, projections and close semantics, tools/settings/bridge, and uninstall cleanup (offline stand-ins, no model calls) |
| 0.4.0-alpha.1 | ✅ Historical: installed this candidate in isolation; verified real-host loading, projections and client snapshot, tools/settings/bridge, close semantics, and uninstall cleanup (offline stand-ins, no model calls) |
| 0.4.0-rc.2 | ✅ Installed this candidate in isolation; verified real Loader activation, fork inherited events and preset locking, provider lifecycle, projections and client snapshot, tools/settings/bridge, close and generation state machine, and uninstall cleanup (offline stand-ins, no model calls) |

> Only versions that were **actually run** are listed; untested versions are omitted. `0.4.0-rc.2` is a prerelease and does not claim verification against a formal `0.4.0` release.

DSH `0.4.0-rc.2` and `0.4.0-alpha.1` themselves require Node.js **`^24.22.3 || >=26.13.1`** (verified here with Node.js 26.13.1); the plugin keeps `engines.node` at `>=22.19.0`. The `0.3.0-rc.1`/`rc.2` entries are historical records and were not re-run in this round; the `0.4.0-rc.2` and `0.3.0-rc.4` checks use offline stand-ins and real host registration without sending requests to external models. DSH 0.2.x users should stay on **0.10.1**.

## 🛠️ 开发 / Develop

```bash
npm ci
npm test          # vitest
npm run typecheck
npm run build     # host(tsc) + client(rolldown bundle)
```

## ❓ FAQ

**Why are two plugin entries needed?**
DSH's Web API only opens read/write to a whitelisted set of settings namespaces. This plugin bridges its own namespace through a self-registered `/subagent-director` HTTP route, and the webServer service that route depends on can only be obtained via cordis `inject`, so it is split into a separate `subagent-director-bridge` entry (in a headless environment without Web it simply does not activate, and the main entry is unaffected).

**What happens when no character cards are configured?**
With no cards and no default model configured it behaves exactly as if the plugin were not installed (zero intrusion). With `defaultProvider`/`defaultModel` configured: if the official `subagent-model-selection` is enabled and has an `allowedModels` allowlist, the default route takes effect only within that list (otherwise it is dropped and falls back to inheritance); if no allowlist is configured, the plugin's default behavior is kept and a warning is shown.

**Can I still use `/orchestrate` after upgrading?**
No. 0.8.5 removes the pure-orchestration command, projection, and prompt; select Director
Mode as the session preset instead. 0.8.5 no longer writes or reads the
`orchestrate/change` event; it does not prevent old session logs from loading.

**Do new providers/APIs appear automatically?**
Yes. The config page subscribes to provider and settings change events; after you add a provider/API key on the Models page, the dropdown refreshes automatically, with no restart.

## 📄 许可证 / License

[MIT](./LICENSE) © Subagent Director contributors
