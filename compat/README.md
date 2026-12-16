# Codex 按次思考等级

适用于 DSH `0.3.0-rc.2`、Subagent Director `0.12.1` 和 Codex `0.153.4`。此目录提供可选的 [DSH 源码补丁](dsh-0.3.0-rc.2.patch)和[本地验收脚本](verify-codex-effort.mjs)。安装导演插件不会自动修改宿主。上游代码遵循 [DeepSeek 的 MIT 许可证](LICENSE-DeepSeek)。

## 参数

在需要启用的 `@deepseek-ai/dsh-subagent-codex` 实例的 `config` 中加入 `reasoningEfforts: [high, xhigh]`，保留现有 `providerName`、`model` 和 `env`。工具维持 `maxDepth: provider-managed`，保持 `modelSelection` 关闭。

```yaml
- id: subagent-codex
  config:
    providerName: codex
    model: group/astra
    reasoningEfforts: [high, xhigh]
```

配置省略或为空数组时保留旧工具定义。每个工具的 `reasoning_effort` 只接受本实例允许的值，缺省时省略 `turn/start.effort`。官方工具仍拒绝动态覆盖模型或提供方。导演根据当前工具定义给出提示，不放行同名的局部替换。实际调用见[导演模式指南](../docs/director-mode.md)。

## 源码构建

在干净的 [DSH `dsh-v0.3.0-rc.2` 源码](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.3.0-rc.2)上应用一次补丁。以下命令从导演仓库执行，`DSH_SRC` 指向上游源码目录。已包含变更的工作树无需再次应用。如果使用已发布的导演插件，可从插件安装目录执行前四条命令，跳过导演插件的源码构建。

```sh
git -C "$DSH_SRC" apply --check "$PWD/compat/dsh-0.3.0-rc.2.patch"
git -C "$DSH_SRC" apply "$PWD/compat/dsh-0.3.0-rc.2.patch"
pnpm -C "$DSH_SRC" install --frozen-lockfile
pnpm -C "$DSH_SRC" run build
npm ci
npm run typecheck && npm test && npm run build
```

宿主需同时加载更新后的 `dsh-subagent`、`dsh-tool-subagent` 和 `dsh-subagent-codex`。用 `cordis_inspect` 的 `Config.listConfigs` 确认实际包目录。Web 配置中的同名依赖可能由宿主安装目录优先提供。更新运行文件后重启 DSH，并检查三个工具的参数列表。重装或升级 DSH、Codex 提供方或导演插件可能覆盖本地修改，跨版本需重新核对源码差异。

## 离线验收

使用 Node.js 26.13.1、安装后的 DSH 和 Web 配置目录。参数依次为 DSH 源码目录、安装目录和 Web 配置目录。需要 Web 目录下已有 `codex-magpie/models.json` 以及安装的 Codex 和导演包。

```sh
node compat/verify-codex-effort.mjs "$DSH_SRC" "$(npm root -g)/@deepseek-ai/dsh" "$HOME/.dsh/profiles/web"
```

脚本创建一次性 headless 配置，加载真实导演预设和原生工具。它以本地响应服务代替外部网关，独立指定默认 `medium`，按三个模型各三档检查实际 HTTP 请求。还会检查未授权的模型覆盖、无效等级、工作工具限制和完成通知。此测试不使用个人 API 密钥，无法证明远端模型实际使用的推理预算。

## 回滚

从三个提供方的配置中去掉 `reasoningEfforts` 可关闭参数。恢复到原始软件时，先核对包版本和备份，再恢复宿主、Codex 和导演的对应运行文件并重启。对未做其他修改的 DSH 源码可用 `git apply --reverse --check` 预演，再用 `git apply --reverse` 撤销该补丁。
