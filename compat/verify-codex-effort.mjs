import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempDisposableSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [checkout, installation, web] = process.argv.slice(2);
if (!checkout || !installation || !web) {
  throw new Error('Usage: node verify-codex-effort.mjs <DSH checkout> <DSH installation> <web profile>');
}
const anchor = resolve(installation, 'package.json');
const pluginDir = resolve(web, 'node_modules');
const require = createRequire(anchor);
assert.equal(require(anchor).version, '0.3.0-rc.2');
const fixturePath = resolve(checkout, 'packages/subagent/subagent-codex/tests/responses-fixture.ts');
const { startResponsesFixture } = await import(pathToFileURL(fixturePath).href);
const temp = mkdtempDisposableSync(join(homedir(), '.dsh-effort-test-'));
const home = temp.path;
process.env.DSH_HOME = home;
process.env.DSH_TELEMETRY_DISABLED = '1';
const { boot, createRuntimeResolution, loadOverlayPatches, loadProfile, PluginPackages } = require('@deepseek-ai/dsh-app-boot');
const instances = [
  ['subagent_codex', 'codex', 'group/astra'],
  ['subagent_codex_sol', 'codex-sol', 'codex/gpt-6.2-sol'],
  ['subagent_codex_luna', 'codex-luna', 'codex/gpt-6-luna'],
];
const levels = ['high', 'xhigh', undefined];
const count = instances.length * levels.length;
const fixture = await startResponsesFixture(Array.from({ length: count }, () => ({ kind: 'complete', text: 'EFFORT_OK' })));

async function loadDirector() {
  const profile = loadProfile('effort-test', 'headless', anchor, undefined, { userLayer: false });
  const codexHome = join(home, 'codex');
  mkdirSync(codexHome);
  writeFileSync(join(codexHome, 'config.toml'), [
    'model_provider = "fixture"',
    `model_catalog_json = ${JSON.stringify(resolve(web, 'codex-magpie/models.json'))}`,
    'model_reasoning_effort = "medium"',
    '[features]', 'shell_snapshot = false',
    '[model_providers.fixture]', 'name = "Loopback"', `base_url = "${fixture.baseUrl}"`,
    'wire_api = "responses"', 'requires_openai_auth = false', 'supports_websockets = false',
    '[analytics]', 'enabled = false', '',
  ].join('\n'));
  const env = { HOME: home, CODEX_HOME: codexHome, NO_PROXY: '127.0.0.1,localhost' };
  // Codex initializes its shared SQLite databases on first launch.
  execFileSync(process.execPath, [join(pluginDir, '@openai/codex/bin/codex.js'), 'app-server', '--stdio'], {
    cwd: home, input: '', env: { ...env, PATH: process.env.PATH }, timeout: 10000,
  });
  const rootConfig = join(profile.dir, 'cordis.yml');
  writeFileSync(rootConfig, '[]\n');
  const overlay = join(home, 'effort.patch.yml');
  const entries = instances.flatMap(([toolName, providerName, model]) => [
    { id: providerName, name: '@deepseek-ai/dsh-subagent-codex',
      config: { providerName, model, reasoningEfforts: ['high', 'xhigh'], env } },
    { id: toolName, name: '@deepseek-ai/dsh-tool-subagent',
      config: { provider: providerName, toolName, maxDepth: 'provider-managed' } },
  ]);
  writeFileSync(overlay, JSON.stringify([
    { id: 'headless-startup', disabled: true }, { id: 'headless-runner', disabled: true },
    { id: 'sandbox-policy', inject: [], config: { mode: 'workspace-write', workspaceRoot: home } },
    { insert: [...entries, { id: 'director', name: 'dsh-plugin-subagent-director', config: { directorTeamDefault: false } }] },
  ]));
  const layers = ['@deepseek-ai/dsh-subagent-codex', 'dsh-plugin-subagent-director'].map(packageName => ({
    packageName, packageDir: join(pluginDir, packageName), patchPaths: [overlay], patches: [],
  }));
  mkdirSync(join(profile.dir, 'node_modules/@deepseek-ai'), { recursive: true });
  for (const layer of layers) symlinkSync(layer.packageDir, join(profile.dir, 'node_modules', layer.packageName), 'dir');
  writeFileSync(join(profile.dir, 'package.json'), JSON.stringify({
    name: 'effort-test', private: true, dsh: { profile: { bundles: profile.layers.map(layer => layer.packageName) } },
    dependencies: Object.fromEntries(layers.map(layer => [layer.packageName, '*'])),
  }));
  const resolution = await createRuntimeResolution({ installAnchor: anchor, profile: { ...profile, layers: [...profile.layers, ...layers] } });
  const patches = [...profile.layers.flatMap(layer => layer.patches), ...loadOverlayPatches('effort-test', overlay)];
  return boot('effort-test', rootConfig, patches, async ctx => {
    ctx.provide('profileContext', {
      name: 'headless', dir: profile.dir, home, patchPath: profile.patchPath, installAnchor: anchor, cwd: home,
      startedBundles: profile.layers.map(layer => layer.packageName), overlayPaths: [overlay], telemetryDisabledEnv: '1',
    });
    await ctx.plugin(PluginPackages, { resolution });
  });
}

async function verify(ctx) {
  const registry = ctx.get('agentPresets');
  const { agent } = await ctx.get('agents').create({
    sessionId: randomUUID(), meta: { cwd: home, agentPreset: 'director' },
    setup: async child => { await registry.mount(child, 'director'); },
  });
  const tools = agent.ctx.tools;
  assert.equal(registry.composedPreset(agent.ctx), 'director');
  assert.equal(tools.get('bash', agent), undefined);
  for (const [name] of instances) {
    const tool = tools.get(name, agent);
    assert.ok(tool, name);
    assert.equal(tool, tools.get(name));
    assert.deepEqual(tool.parameters.properties.reasoning_effort.enum, ['high', 'xhigh']);
    assert.deepEqual(Object.keys(tool.parameters.properties).sort(), ['description', 'name', 'prompt', 'reasoning_effort']);
    assert.equal(tools.checkGuards({ agent, name, definition: tool }), undefined);
    const attempt = async fields => tool.execute({ prompt: 'test', description: 'test', ...fields }, {
      agent, signal: AbortSignal.timeout(5000),
    });
    await assert.rejects(attempt({ reasoning_effort: 'bogus' }), { code: 'INVALID_ARGS' });
    await assert.rejects(attempt({ model: 'wrong', reasoning_effort: 'high' }), { code: 'MODEL_SELECTION_DISABLED' });
  }
  assert.equal(fixture.requests.length, 0);
  const expected = new Map();
  for (let round = 0; round < levels.length; round++) {
    const done = Promise.withResolvers();
    const finished = [];
    const stop = ctx.on('subagent/end', info => {
      finished.push(info.stopReason);
      if (finished.length === instances.length) done.resolve();
    });
    const timer = setTimeout(() => done.reject(new Error('Timed out waiting for completion')), 30000);
    try {
      await Promise.all(instances.map(async ([name, , model], i) => {
        const level = levels[(i + round) % levels.length];
        const tag = `fixture-${i}-${round}`;
        const result = await tools.get(name, agent).execute({
          name: tag, description: 'Check the request', prompt: tag, ...level ? { reasoning_effort: level } : {},
        }, { agent, signal: AbortSignal.timeout(25000) });
        assert.equal(result.name, tag);
        expected.set(tag, [model, level ?? 'medium']);
      }));
      await done.promise;
      assert.deepEqual(finished, instances.map(() => 'completed'));
    } finally {
      stop();
      clearTimeout(timer);
    }
  }
  assert.equal(fixture.requests.length, count);
  for (const [tag, [model, level]] of expected) {
    const row = fixture.requests.find(r => JSON.stringify(r.body.input).includes(tag));
    assert.ok(row, tag);
    assert.equal(row.body.model, model);
    assert.equal(row.body.reasoning.effort, level);
    console.log(tag, model, level, 'OK');
  }
}

let ctx;
try {
  ctx = await loadDirector();
  await verify(ctx);
} finally {
  try { await ctx?.fiber.dispose(); } finally { await fixture.close(); temp.remove(); }
}
