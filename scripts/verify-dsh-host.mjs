#!/usr/bin/env node
/**
 * Real-host compatibility verification for dsh-plugin-subagent-director.
 *
 * Installs an exact published DSH host into a private temporary root, installs
 * the packed local candidate tarball through the host's own `dsh plugin` CLI,
 * boots the real host profile and checks key service/tool registrations, then
 * uninstalls the candidate and verifies no plugin residue remains. All user
 * and cache locations are isolated under the private root.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';

const SCRIPT = 'verify-dsh-host';
const PLUGIN_NAME = 'dsh-plugin-subagent-director';
const PROFILE_NAME = 'verify';
const NODE_REQUIRED = '26.13.1';
const PNPM_VERSION = '11.24.0';
const SUPPORTED_HOSTS = ['0.3.0-rc.4', '0.4.0-alpha.1', '0.4.0-rc.2'];
const REQUIRED_TOOLS = [
  'close_subagent',
  'subagent_card_create',
  'subagent_card_get',
  'subagent_card_search',
  'subagent_card_update',
  'subagent_role',
];
const REQUIRED_ARCHIVE_FILES = [
  'package/package.json',
  'package/lib/index.js',
  'package/lib/client/index.js',
  'package/cordis.patch.yml',
];
const USAGE = `Usage: node scripts/verify-dsh-host.mjs --tgz <absolute-path> --expect <host-version>

Installs the exact DSH host into a private temporary root, installs the local
candidate tarball, verifies real host loading and registrations, then verifies
uninstall cleanup.

Options:
  --tgz <path>         Absolute path to a packed ${PLUGIN_NAME} .tgz
  --expect <version>   Exact DSH host version (${SUPPORTED_HOSTS.join(', ')})
  -h, --help           Show this help

Prerequisites: Node.js ${NODE_REQUIRED}, npm on PATH, and registry access.`;

const PROBE_MODULE = `import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const name = 'w4-ci-host-probe';
export const inject = ['tools', 'subagents'];

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function checkPluginForkReceiptProjection(session, pluginReceiptEntry) {
  if (pluginReceiptEntry === undefined || pluginReceiptEntry === '') {
    throw new Error('fork probe requires the packaged card receipt projection module');
  }
  const plugin = await import(pathToFileURL(pluginReceiptEntry).href);
  if (typeof plugin.registerCardReceiptProjection !== 'function') {
    throw new Error('packaged card receipt module does not export registerCardReceiptProjection');
  }
  let definition;
  const reader = plugin.registerCardReceiptProjection({
    get: (name) => name === 'sessionProjections'
      ? {
        register: async (candidate) => {
          definition = candidate;
          return { stateOf: () => null };
        },
      }
      : undefined,
  }, () => {});
  await reader.ready;
  if (definition === undefined) throw new Error('packaged card receipt projection was not registered');
  const parentReceipt = { version: 1, cardId: 'w4-parent-card', cardName: 'W4 Parent', systemPrompt: 'PARENT', boundAt: 100 };
  const ownReceipt = { version: 1, cardId: 'w4-own-card', cardName: 'W4 Own', systemPrompt: 'OWN', boundAt: 200 };
  const receiptType = plugin.CARD_RECEIPT_RECORD_TYPE;
  const parentEvents = [{ type: receiptType, seq: 0, time: 10, ignorable: true, data: parentReceipt }];
  const seed = session.buildForkSeed(parentEvents, 0);
  const inheritedEventCount = 1;
  if (seed[inheritedEventCount]?.type !== 'session/end-seed') {
    throw new Error('receipt fork seed is missing the inherited cut marker');
  }
  const header = session.buildSessionHeader('w4-plugin-fork-child', { isSeeded: true, agentPreset: 'standard' });
  let state = definition.init(header, inheritedEventCount);
  for (const event of seed) state = definition.apply(state, event);
  if (state.receipt !== null) {
    throw new Error('fork inherited parent receipt leaked into child projection: ' + JSON.stringify(state.receipt));
  }
  const ownEvent = { type: receiptType, seq: seed.length, time: 20, ignorable: true, data: ownReceipt };
  state = definition.apply(state, ownEvent);
  if (state.receipt?.cardId !== 'w4-own-card') {
    throw new Error('fork own receipt was not projected: ' + JSON.stringify(state.receipt));
  }
  const lateParentEvent = { type: receiptType, seq: seed.length + 1, time: 30, ignorable: true, data: parentReceipt };
  state = definition.apply(state, lateParentEvent);
  if (state.receipt?.cardId !== 'w4-own-card') {
    throw new Error('late older parent receipt replaced the newer own receipt: ' + JSON.stringify(state.receipt));
  }
}

async function checkForkContract(hostRoot, pluginReceiptEntry) {
  if (hostRoot === undefined || hostRoot === '') return 'skipped';
  let session;
  let definition;
  try {
    const hostRequire = createRequire(hostRoot + '/package.json');
    session = await import(pathToFileURL(hostRequire.resolve('@deepseek-ai/dsh-session')).href);
    const presetEntry = hostRequire.resolve('@deepseek-ai/dsh-agent-preset-registry');
    const preset = await import(pathToFileURL(presetEntry).href);
    definition = preset.agentPresetSelectableProjectionDefinition;
    if (definition === undefined) {
      const sessionUrl = new URL('./types/session.js', pathToFileURL(presetEntry)).href;
      definition = (await import(sessionUrl)).agentPresetSelectableProjectionDefinition;
    }
  } catch {
    return 'unavailable';
  }
  if (definition === undefined || typeof session.buildForkSeed !== 'function' || typeof session.buildSessionHeader !== 'function') {
    return 'unavailable';
  }
  const events = [
    { type: 'agent-preset/selected', seq: 0, time: 1, data: { agentPreset: 'standard' } },
    { type: 'turn/start', seq: 1, time: 2, data: { turn: 1 } },
    { type: 'step/start', seq: 2, time: 3, data: { turn: 1, step: 1 } },
  ];
  const boundary = 1;
  const inheritedEventCount = boundary + 1;
  const seed = session.buildForkSeed(events, boundary);
  if (seed[inheritedEventCount]?.type !== 'session/end-seed') {
    throw new Error('fork seed is missing the inherited cut marker');
  }
  if (!seed.some((event) => event.seq < inheritedEventCount && event.type === 'turn/start')) {
    throw new Error('fork seed did not inherit the parent turn/start');
  }
  const header = session.buildSessionHeader('w4-fork-child', { isSeeded: true, agentPreset: 'standard' });
  let state = definition.init(header, inheritedEventCount);
  for (const event of seed) state = definition.apply(state, event);
  if (state !== 'started') {
    throw new Error('inherited turn/start did not lock the forked preset: ' + String(state));
  }
  await checkPluginForkReceiptProjection(session, pluginReceiptEntry);
  return 'ok';
}

async function providerLifecycle(ctx, config, resultPath) {
  const providerName = String(config.customProvider ?? '');
  const expectedTool = String(config.expectedTool ?? '');
  const forkCheck = await checkForkContract(String(config.hostRoot ?? ''), config.pluginReceiptEntry);
  if (providerName === '' || expectedTool === '') {
    throw new Error('provider lifecycle probe requires customProvider and expectedTool');
  }
  const provider = {
    name: providerName,
    capabilities: { agentOptions: true, agentPreset: true, outputSchema: false, depthLimit: true },
    inheritsParentContext: false,
    continuable: true,
  };
  const names = () => {
    const tools = ctx.get('tools');
    return tools === undefined ? [] : tools.getAll().map((entry) => entry.name).sort();
  };
  const waitFor = async (predicate, label) => {
    const started = Date.now();
    while (Date.now() - started < 20000) {
      if (predicate(names())) return;
      await wait(100);
    }
    throw new Error('provider lifecycle timed out waiting for ' + label + '; tools=' + names().join(','));
  };
  if (names().includes(expectedTool)) throw new Error('probe tool was registered before its provider appeared');
  const first = ctx.subagents.registerProvider(provider);
  await waitFor((list) => list.includes(expectedTool), 'tool mount');
  first();
  await waitFor((list) => !list.includes(expectedTool), 'tool removal');
  const second = ctx.subagents.registerProvider(provider);
  await waitFor((list) => list.includes(expectedTool), 'tool remount');
  const mountedAgain = names().includes(expectedTool);
  second();
  await waitFor((list) => !list.includes(expectedTool), 'final tool removal');
  const closePresent = names().includes('close_subagent');
  writeFileSync(resultPath, JSON.stringify({
    ok: mountedAgain && closePresent,
    mode: 'provider',
    mountedAgain,
    closePresent,
    forkCheck,
    tool: expectedTool,
    toolNames: names(),
  }, null, 2));
  process.exit(okExit(mountedAgain && closePresent));
}

function okExit(ok) {
  return ok ? 0 : 1;
}

async function closeLifecycle(ctx, config, resultPath) {
  const pluginRoot = String(config.pluginRoot ?? '');
  if (pluginRoot === '') throw new Error('close lifecycle probe requires pluginRoot');
  const handles = await import(pathToFileURL(join(pluginRoot, 'lib', 'resident-handles.js')).href);
  const tools = ctx.get('tools');
  const tool = tools?.get?.('close_subagent');
  if (tool === undefined || typeof tool.execute !== 'function') {
    throw new Error('close_subagent tool is not registered');
  }
  const parentId = 'w4-parent';
  const childId = 'w4-child';
  const parent = { id: parentId };
  const agentA = { id: 'w4-child-a' };
  const agentB = { id: 'w4-child-b' };
  let disposedA = 0;
  let disposedB = 0;
  let disposedLate = 0;
  const activation = (onDispose) => ({
    childId,
    result: Promise.resolve({ stopReason: 'completed', output: [] }),
    dispose: async () => { onDispose(); },
  });
  handles.noteSubagentStart({ runId: 'w4-run-a', id: childId, parentSessionId: parentId, local: true }, agentA);
  handles.trackResident(parentId, activation(() => { disposedA += 1; }), 'w4-run-a', agentA);
  const first = await tool.execute({ subagent_id: childId }, { agent: parent });
  handles.noteSubagentStart({ runId: 'w4-run-b', id: childId, parentSessionId: parentId, local: true }, agentB);
  handles.trackResident(parentId, activation(() => { disposedB += 1; }), 'w4-run-b', agentB);
  for (let index = 0; index < 1024; index += 1) {
    handles.noteSubagentStart({ runId: 'w4-evict-' + index, id: 'w4-other-' + index, parentSessionId: parentId, local: true });
  }
  handles.trackResident(parentId, activation(() => { disposedLate += 1; }), 'w4-run-a', agentA);
  const second = await tool.execute({ subagent_id: childId }, { agent: parent });
  const third = await tool.execute({ subagent_id: childId }, { agent: parent });
  const ok = first?.closed === true && second?.closed === true && third?.closed === true
    && disposedA === 1 && disposedB === 1 && disposedLate === 0;
  writeFileSync(resultPath, JSON.stringify({
    ok,
    mode: 'close',
    first,
    second,
    third,
    disposedA,
    disposedB,
    disposedLate,
  }, null, 2));
  process.exit(okExit(ok));
}

export async function apply(ctx, config = {}) {
  const timeoutMs = Number(config.timeoutMs ?? 30000);
  const settleMs = Number(config.settleMs ?? 1500);
  const resultPath = String(config.resultPath ?? '');
  const required = Array.isArray(config.requiredTools) ? config.requiredTools.map(String) : [];
  const expectAbsent = config.expectAbsent === true;
  const mode = String(config.mode ?? (expectAbsent ? 'absent' : 'present'));
  const finish = (result, code) => {
    if (resultPath !== '') writeFileSync(resultPath, JSON.stringify(result, null, 2));
    process.exit(code);
  };

  if (mode === 'provider') {
    try {
      await providerLifecycle(ctx, config, resultPath);
    } catch (error) {
      finish({ ok: false, mode: 'provider', error: error instanceof Error ? error.message : String(error) }, 1);
    }
    return;
  }
  if (mode === 'close') {
    try {
      await closeLifecycle(ctx, config, resultPath);
    } catch (error) {
      finish({ ok: false, mode: 'close', error: error instanceof Error ? error.message : String(error) }, 1);
    }
    return;
  }

  const startedAt = Date.now();
  let lastNames = [];
  let lastError = null;
  let cards;
  let forkCheck = 'skipped';
  if (!expectAbsent) {
    try {
      forkCheck = await checkForkContract(String(config.hostRoot ?? ''), config.pluginReceiptEntry);
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      forkCheck = 'failed';
    }
  }

  while (Date.now() - startedAt < timeoutMs) {
    try {
      const tools = ctx.get('tools');
      const names = tools === undefined ? [] : tools.getAll().map((entry) => entry.name).sort();
      lastNames = names;
      cards = ctx.get('subagentDirectorCards');
      const cardsPresent = cards !== undefined;
      const cardState = cardsPresent && typeof cards.status === 'function' ? cards.status().state : null;
      if (!expectAbsent) {
        const missing = required.filter((tool) => !names.includes(tool));
        if (cardsPresent && cardState === 'ready' && missing.length === 0) {
          finish({
            ok: forkCheck !== 'failed',
            mode: 'present',
            waitedMs: Date.now() - startedAt,
            cards: true,
            cardState,
            forkCheck,
            toolNames: names,
            missing: [],
            ...(lastError === null ? {} : { error: lastError }),
          }, forkCheck === 'failed' ? 1 : 0);
          return;
        }
      } else if (Date.now() - startedAt >= settleMs) {
        const leftovers = required.filter((tool) => names.includes(tool));
        if (!cardsPresent && leftovers.length === 0) {
          finish({
            ok: true,
            mode: 'absent',
            waitedMs: Date.now() - startedAt,
            cards: false,
            cardState: null,
            toolNames: names,
            leftovers: [],
          }, 0);
          return;
        }
      }
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await wait(150);
  }

  const cardsPresent = cards !== undefined;
  finish({
    ok: false,
    mode: expectAbsent ? 'absent' : 'present',
    waitedMs: Date.now() - startedAt,
    cards: cardsPresent,
    cardState: cardsPresent && typeof cards.status === 'function' ? cards.status().state : null,
    forkCheck,
    toolNames: lastNames,
    missing: required.filter((tool) => !lastNames.includes(tool)),
    leftovers: required.filter((tool) => lastNames.includes(tool)),
    error: lastError,
  }, 1);
}
`;
class VerifyError extends Error {
  constructor(message, details = '') {
    super(message);
    this.name = 'VerifyError';
    this.details = details;
  }
}

function fail(message, details = '') {
  throw new VerifyError(message, details);
}

function parseArgs(argv) {
  if (argv.includes('--help') || argv.includes('-h')) return { help: true };
  let tgz;
  let expect;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--tgz') {
      if (tgz !== undefined) fail('--tgz was provided more than once');
      tgz = argv[index + 1];
      index += 1;
      if (tgz === undefined) fail('--tgz requires an absolute path');
    } else if (arg === '--expect') {
      if (expect !== undefined) fail('--expect was provided more than once');
      expect = argv[index + 1];
      index += 1;
      if (expect === undefined) fail('--expect requires a host version');
    } else {
      fail(`unknown argument: ${arg}\n\n${USAGE}`);
    }
  }
  if (tgz === undefined) fail(`missing required --tgz\n\n${USAGE}`);
  if (expect === undefined) fail(`missing required --expect\n\n${USAGE}`);
  if (!isAbsolute(tgz)) fail(`--tgz must be an absolute path: ${JSON.stringify(tgz)}`);
  if (!SUPPORTED_HOSTS.includes(expect)) {
    fail(`unsupported --expect host ${JSON.stringify(expect)}; supported hosts: ${SUPPORTED_HOSTS.join(', ')}`);
  }
  return { help: false, tgz, expect };
}

function readCString(buffer, start, length) {
  const slice = buffer.subarray(start, start + length);
  const end = slice.indexOf(0);
  return slice.subarray(0, end === -1 ? slice.length : end).toString('utf8');
}

function readArchive(tgzPath) {
  let stats;
  try {
    stats = statSync(tgzPath);
  } catch (error) {
    fail(`cannot read --tgz ${tgzPath}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!stats.isFile()) fail(`--tgz is not a regular file: ${tgzPath}`);
  if (!tgzPath.endsWith('.tgz')) fail(`--tgz must end with .tgz: ${tgzPath}`);

  const compressed = readFileSync(tgzPath);
  const sha256 = createHash('sha256').update(compressed).digest('hex');
  let tar;
  try {
    tar = gunzipSync(compressed);
  } catch (error) {
    fail(`--tgz is not a readable gzip archive: ${tgzPath}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const entries = new Map();
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const entryName = readCString(header, 0, 100);
    const prefix = readCString(header, 345, 155);
    const name = prefix === '' ? entryName : `${prefix}/${entryName}`;
    const sizeText = readCString(header, 124, 12).trim();
    if (sizeText !== '' && !/^[0-7]+$/u.test(sizeText)) fail(`unsupported tar size field for ${name}`);
    const size = sizeText === '' ? 0 : Number.parseInt(sizeText, 8);
    const dataStart = offset + 512;
    const data = tar.subarray(dataStart, dataStart + size);
    entries.set(name, { size, data });
    offset = dataStart + Math.ceil(size / 512) * 512;
  }
  for (const required of REQUIRED_ARCHIVE_FILES) {
    if (!entries.has(required)) {
      fail(`candidate archive is missing ${required}; build and pack the plugin before running this gate`);
    }
  }
  const manifestEntry = entries.get('package/package.json');
  let manifest;
  try {
    manifest = JSON.parse(manifestEntry.data.toString('utf8'));
  } catch (error) {
    fail(`package/package.json in ${tgzPath} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (manifest.name !== PLUGIN_NAME) {
    fail(`candidate archive name is ${JSON.stringify(manifest.name)}, expected ${JSON.stringify(PLUGIN_NAME)}`);
  }
  if (typeof manifest.version !== 'string' || manifest.version.trim() === '') {
    fail('candidate archive package.json has no version');
  }
  if (typeof manifest.engines?.dsh !== 'string' || manifest.engines.dsh.trim() === '') {
    fail('candidate archive package.json has no engines.dsh declaration');
  }
  return {
    sha256,
    manifest,
    manifestText: manifestEntry.data.toString('utf8'),
  };
}

function tail(text, limit = 6000) {
  if (typeof text !== 'string' || text.length <= limit) return text ?? '';
  return `...[${text.length - limit} chars omitted]...\n${text.slice(-limit)}`;
}

function combination(record) {
  const details = [];
  if (record.stdout !== '') details.push(`stdout:\n${tail(record.stdout)}`);
  if (record.stderr !== '') details.push(`stderr:\n${tail(record.stderr)}`);
  if (record.error !== undefined) details.push(`spawn error: ${String(record.error)}`);
  return details.join('\n');
}

function printProgress(line) {
  process.stdout.write(`${SCRIPT}: ${line}\n`);
}

function runProcess(command, args, options) {
  const startedAt = Date.now();
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: options.env,
    encoding: 'utf8',
    timeout: options.timeoutMs,
    killSignal: 'SIGTERM',
    maxBuffer: 64 * 1024 * 1024,
  });
  let exitCode;
  if (result.error !== undefined && result.error.code === 'ETIMEDOUT') exitCode = 124;
  else if (result.error !== undefined) exitCode = 127;
  else exitCode = result.status ?? 1;
  const record = {
    command,
    args,
    exitCode,
    signal: result.signal,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    error: result.error,
    durationMs: Date.now() - startedAt,
  };
  if (!options.allowFailure && exitCode !== 0) {
    const label = options.label ?? `${command} ${args.join(' ')}`;
    fail(`${label} failed with exit ${exitCode}`, combination(record));
  }
  return record;
}

function buildEnv(root, inheritedRegistry) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (
      key.startsWith('DSH_') ||
      key.startsWith('XDG_') ||
      key.startsWith('npm_config_') ||
      key === 'NPM_CONFIG_CACHE' ||
      key === 'PNPM_HOME' ||
      key === 'COREPACK_HOME'
    ) {
      delete env[key];
    }
  }
  const home = join(root, 'home');
  const tmp = join(root, 'tmp');
  const xdg = join(root, 'xdg');
  Object.assign(env, {
    HOME: home,
    DSH_HOME: join(root, 'dsh-home'),
    DSH_AGENTS_HOME: join(root, 'dsh-agents'),
    XDG_CONFIG_HOME: join(xdg, 'config'),
    XDG_DATA_HOME: join(xdg, 'data'),
    XDG_CACHE_HOME: join(xdg, 'cache'),
    XDG_STATE_HOME: join(xdg, 'state'),
    TMPDIR: tmp,
    TMP: tmp,
    TEMP: tmp,
    npm_config_cache: join(root, 'npm-cache'),
    npm_config_update_notifier: 'false',
    DSH_TELEMETRY_DISABLED: '1',
    NO_COLOR: '1',
    PATH: [
      join(root, 'tools', 'node_modules', '.bin'),
      dirname(process.execPath),
      process.env.PATH ?? '',
    ].join(delimiter),
  });
  if (inheritedRegistry !== undefined) env.npm_config_registry = inheritedRegistry;
  return env;
}

function prepareRoot(root) {
  for (const dir of [
    'home',
    'dsh-home',
    'dsh-agents',
    join('xdg', 'config'),
    join('xdg', 'data'),
    join('xdg', 'cache'),
    join('xdg', 'state'),
    'tmp',
    'npm-cache',
    join('tools'),
    join('host'),
  ]) {
    mkdirSync(join(root, dir), { recursive: true });
  }
  writeFileSync(
    join(root, 'tools', 'package.json'),
    JSON.stringify({ name: 'verify-dsh-host-tools', private: true, version: '0.0.0' }, null, 2),
  );
  writeFileSync(
    join(root, 'host', 'package.json'),
    JSON.stringify({ name: 'verify-dsh-host-root', private: true, version: '0.0.0' }, null, 2),
  );
}

function writeProbe(root, name, config, pluginOverride) {
  const probePath = join(root, 'probe.mjs');
  if (!existsSync(probePath)) writeFileSync(probePath, PROBE_MODULE);
  const patchPath = join(root, `${name}.patch.yml`);
  const resultPath = join(root, `${name}-result.json`);
  const patches = [];
  if (pluginOverride !== undefined) {
    patches.push({ id: 'subagent-director', name: PLUGIN_NAME, config: pluginOverride });
  }
  patches.push({
    insert: [
      {
        id: 'w4-ci-host-probe',
        name: probePath,
        config: { ...config, resultPath },
      },
    ],
  });
  writeFileSync(patchPath, JSON.stringify(patches));
  return { patchPath, resultPath };
}

function runProbe({ env, dshBin, root, name, expectAbsent, mode, pluginOverride, pluginRoot, pluginReceiptEntry }) {
  const config = expectAbsent
    ? { timeoutMs: 30000, settleMs: 1500, requiredTools: REQUIRED_TOOLS, expectAbsent: true, hostRoot: join(root, 'host') }
    : mode === 'provider'
      ? {
        mode: 'provider',
        timeoutMs: 30000,
        customProvider: 'w4-probe-provider',
        expectedTool: 'subagent_role_probe',
        hostRoot: join(root, 'host'),
        ...(pluginReceiptEntry === undefined ? {} : { pluginReceiptEntry }),
      }
      : mode === 'close'
        ? { mode: 'close', timeoutMs: 30000, pluginRoot: pluginRoot ?? '' }
        : {
          timeoutMs: 30000,
          requiredTools: REQUIRED_TOOLS,
          hostRoot: join(root, 'host'),
          ...(pluginReceiptEntry === undefined ? {} : { pluginReceiptEntry }),
        };
  const { patchPath, resultPath } = writeProbe(root, name, config, pluginOverride);
  const boot = runProcess(
    process.execPath,
    [dshBin, '--profile', PROFILE_NAME, '--patch', patchPath],
    { cwd: join(root, 'host'), env, timeoutMs: 90000, allowFailure: true, label: `real host boot (${name} probe)` },
  );
  let result;
  if (existsSync(resultPath)) {
    try {
      result = JSON.parse(readFileSync(resultPath, 'utf8'));
    } catch (error) {
      fail(`probe result is not valid JSON: ${resultPath}: ${error instanceof Error ? error.message : String(error)}`, combination(boot));
    }
  }
  if (result === undefined) {
    fail(
      `real host boot did not produce a probe result (exit ${boot.exitCode})`,
      combination(boot),
    );
  }
  if (boot.exitCode !== 0 || result.ok !== true) {
    fail(
      `real host probe failed (exit ${boot.exitCode}, ok=${String(result.ok)})`,
      `${JSON.stringify(result, null, 2)}\n${combination(boot)}`,
    );
  }
  if (expectAbsent) {
    if (result.cards !== false || !Array.isArray(result.leftovers) || result.leftovers.length > 0) {
      fail('plugin residue remained after uninstall', JSON.stringify(result, null, 2));
    }
  } else if (mode === 'provider') {
    if (result.mountedAgain !== true || result.closePresent !== true
      || !Array.isArray(result.toolNames) || result.toolNames.includes(result.tool)) {
      fail('provider registration lifecycle check failed', JSON.stringify(result, null, 2));
    }
  } else if (mode === 'close') {
    if (result.disposedA !== 1 || result.disposedB !== 1 || result.disposedLate !== 0
      || result.first?.closed !== true || result.second?.closed !== true || result.third?.closed !== true) {
      fail('close and generation lifecycle check failed', JSON.stringify(result, null, 2));
    }
  } else {
    const missing = REQUIRED_TOOLS.filter((tool) => !Array.isArray(result.toolNames) || !result.toolNames.includes(tool));
    if (result.cards !== true || result.cardState !== 'ready' || missing.length > 0) {
      fail(`plugin registration check failed; missing tools: ${missing.join(', ') || '(none)'}`, JSON.stringify(result, null, 2));
    }
  }
  return result;
}

async function verify(options) {
  const archive = readArchive(options.tgz);
  const expected = options.expect;
  const inheritedRegistry = process.env.npm_config_registry ?? process.env.NPM_CONFIG_REGISTRY;
  const root = mkdtempSync(join(tmpdir(), 'verify-dsh-host-'));
  const env = buildEnv(root, inheritedRegistry);
  let cleanupFailed = false;
  let failure;
  try {
    prepareRoot(root);
    printProgress(`node v${process.versions.node}; tgz ${options.tgz} sha256=${archive.sha256} ${archive.manifest.name}@${archive.manifest.version}`);
    printProgress(`host @deepseek-ai/dsh@${expected}`);

    const npmInstall = (cwd, args, label) => runProcess(
      'npm',
      args,
      {
        cwd,
        env,
        timeoutMs: 15 * 60 * 1000,
        label,
      },
    );

    const pnpmInstall = npmInstall(
      join(root, 'tools'),
      ['install', '--no-audit', '--no-fund', `pnpm@${PNPM_VERSION}`],
      'install private pnpm',
    );
    printProgress(`private pnpm installed (${pnpmInstall.exitCode}, ${pnpmInstall.durationMs}ms)`);

    const hostInstall = npmInstall(
      join(root, 'host'),
      ['install', '--no-audit', '--no-fund', `@deepseek-ai/dsh@${expected}`],
      'install host',
    );
    printProgress(`host install exit=${hostInstall.exitCode} (${hostInstall.durationMs}ms)`);

    const hostPackageDir = join(root, 'host', 'node_modules', '@deepseek-ai', 'dsh');
    const hostManifestPath = join(hostPackageDir, 'package.json');
    if (!existsSync(hostManifestPath)) fail(`installed host package.json not found: ${hostManifestPath}`);
    const hostManifest = JSON.parse(readFileSync(hostManifestPath, 'utf8'));
    if (hostManifest.version !== expected) {
      fail(`installed host version ${JSON.stringify(hostManifest.version)} does not match --expect ${JSON.stringify(expected)}`);
    }
    const hostBinRelative = hostManifest.bin?.dsh;
    if (typeof hostBinRelative !== 'string') fail('installed host package.json has no dsh bin entry');
    const dshBin = join(hostPackageDir, hostBinRelative);
    if (!existsSync(dshBin)) fail(`installed host bin not found: ${dshBin}`);

    const versionRun = runProcess(process.execPath, [dshBin, '--version'], {
      cwd: join(root, 'host'),
      env,
      timeoutMs: 60000,
      label: 'dsh --version',
    });
    const reportedVersion = versionRun.stdout.trim();
    if (reportedVersion !== expected) {
      fail(`dsh --version reported ${JSON.stringify(reportedVersion)}, expected ${JSON.stringify(expected)}`);
    }
    printProgress(`dsh --version -> ${reportedVersion}`);

    const add = runProcess(
      process.execPath,
      [dshBin, 'plugin', '--profile', PROFILE_NAME, 'add', options.tgz],
      {
        cwd: join(root, 'host'),
        env,
        timeoutMs: 5 * 60 * 1000,
        label: 'dsh plugin add',
      },
    );
    printProgress(`plugin add exit=${add.exitCode} (${add.durationMs}ms)`);

    const profileDir = join(root, 'dsh-home', 'profiles', PROFILE_NAME);
    const profileManifestPath = join(profileDir, 'package.json');
    if (!existsSync(profileManifestPath)) fail(`profile package.json not found after add: ${profileManifestPath}`);
    const profileManifest = JSON.parse(readFileSync(profileManifestPath, 'utf8'));
    const dependencySpec = profileManifest.dependencies?.[PLUGIN_NAME];
    if (typeof dependencySpec !== 'string' || !dependencySpec.startsWith('file:')) {
      fail(`profile did not record the local candidate dependency: ${JSON.stringify(dependencySpec)}`);
    }
    const bundles = profileManifest.dsh?.profile?.bundles;
    if (!Array.isArray(bundles) || !bundles.includes(PLUGIN_NAME)) {
      fail(`profile bundles do not include ${PLUGIN_NAME}: ${JSON.stringify(bundles)}`);
    }

    const installedDir = join(profileDir, 'node_modules', PLUGIN_NAME);
    const installedManifestPath = join(installedDir, 'package.json');
    if (!existsSync(installedManifestPath)) fail(`installed plugin package.json not found: ${installedManifestPath}`);
    const installedReal = realpathSync(installedDir);
    const profileReal = realpathSync(profileDir);
    if (!installedReal.startsWith(`${profileReal}${sep}`)) {
      fail(`installed plugin resolved outside the isolated profile: ${installedReal}`);
    }
    const installedText = readFileSync(installedManifestPath, 'utf8');
    const installedManifest = JSON.parse(installedText);
    if (installedManifest.name !== archive.manifest.name || installedManifest.version !== archive.manifest.version) {
      fail(
        `installed plugin is ${installedManifest.name}@${installedManifest.version}, expected ${archive.manifest.name}@${archive.manifest.version}`,
      );
    }
    if (installedText !== archive.manifestText) {
      fail('installed plugin package.json differs from the candidate archive');
    }
    printProgress(`installed ${installedManifest.name}@${installedManifest.version} inside isolated profile`);

    const probePluginDir = join(root, 'host', '.w4-plugin-receipt-probe');
    mkdirSync(probePluginDir, { recursive: true });
    for (const file of ['card-receipt.js', 'card-types.js']) {
      copyFileSync(join(installedReal, 'lib', file), join(probePluginDir, file));
    }
    const pluginReceiptEntry = join(probePluginDir, 'card-receipt.js');

    const appBootEntry = createRequire(hostManifestPath).resolve('@deepseek-ai/dsh-app-boot');
    const appBoot = await import(pathToFileURL(appBootEntry).href);
    if (typeof appBoot.getDshRuntimeVersion !== 'function' || typeof appBoot.evaluatePluginCompatibility !== 'function') {
      fail('installed host does not expose the public plugin compatibility API');
    }
    const runtimeVersion = appBoot.getDshRuntimeVersion();
    if (runtimeVersion !== expected) {
      fail(`host runtime version ${JSON.stringify(runtimeVersion)} does not match --expect ${JSON.stringify(expected)}`);
    }
    const issue = appBoot.evaluatePluginCompatibility(installedManifest, {}, runtimeVersion);
    if (issue !== undefined) {
      fail(
        `host compatibility gate rejected ${installedManifest.name}@${installedManifest.version} on dsh ${runtimeVersion}: ${JSON.stringify(issue.requirements)}`,
      );
    }
    printProgress('host compatibility gate accepted the installed manifest');

    const dump = runProcess(process.execPath, [dshBin, '--profile', PROFILE_NAME, '--dump-config'], {
      cwd: join(root, 'host'),
      env,
      timeoutMs: 60000,
      label: 'dsh --dump-config',
    });
    const dumpText = dump.stdout;
    if (
      !dumpText.includes('- id: subagent-director\n') ||
      !dumpText.includes('name: dsh-plugin-subagent-director\n') ||
      !dumpText.includes('- id: subagent-director-bridge\n') ||
      !dumpText.includes('name: dsh-plugin-subagent-director/bridge\n')
    ) {
      fail('composed profile config is missing the plugin entries', tail(dumpText));
    }
    if (/incompatible with dsh/iu.test(dump.stderr) || /incompatible with dsh/iu.test(dump.stdout)) {
      fail('composed profile reported an incompatible plugin warning', combination(dump));
    }
    printProgress('composed profile config contains subagent-director and subagent-director-bridge entries');

    const probe = runProbe({ env, dshBin, root, name: 'present', expectAbsent: false, pluginReceiptEntry });
    if (expected === '0.4.0-rc.2' && probe.forkCheck !== 'ok') {
      fail(`fork inheritance check did not pass on ${expected}: ${JSON.stringify(probe.forkCheck)}`, JSON.stringify(probe, null, 2));
    }
    printProgress(`real host load verified (cards=${probe.cardState}, tools=${REQUIRED_TOOLS.join(',')}, fork=${probe.forkCheck})`);

    const providerProbe = runProbe({
      env,
      dshBin,
      root,
      name: 'provider',
      expectAbsent: false,
      mode: 'provider',
      pluginOverride: { subagentProvider: 'w4-probe-provider', toolName: 'subagent_role_probe' },
      pluginReceiptEntry,
    });
    if (expected === '0.4.0-rc.2' && providerProbe.forkCheck !== 'ok') {
      fail(`fork inheritance check did not pass during provider probe on ${expected}`, JSON.stringify(providerProbe, null, 2));
    }
    printProgress(`provider add/remove/remount lifecycle verified (tool=${providerProbe.tool})`);

    const closeProbe = runProbe({
      env,
      dshBin,
      root,
      name: 'close',
      expectAbsent: false,
      mode: 'close',
      pluginRoot: installedReal,
    });
    printProgress(`close and generation state machine verified (disposed A=${closeProbe.disposedA}, B=${closeProbe.disposedB}, late=${closeProbe.disposedLate})`);

    const remove = runProcess(
      process.execPath,
      [dshBin, 'plugin', '--profile', PROFILE_NAME, 'remove', PLUGIN_NAME],
      {
        cwd: join(root, 'host'),
        env,
        timeoutMs: 5 * 60 * 1000,
        label: 'dsh plugin remove',
      },
    );
    printProgress(`plugin remove exit=${remove.exitCode} (${remove.durationMs}ms)`);

    const profileAfterPath = join(profileDir, 'package.json');
    if (!existsSync(profileAfterPath)) fail(`profile package.json missing after remove: ${profileAfterPath}`);
    const profileAfter = JSON.parse(readFileSync(profileAfterPath, 'utf8'));
    if (profileAfter.dependencies && Object.hasOwn(profileAfter.dependencies, PLUGIN_NAME)) {
      fail(`profile dependency ${PLUGIN_NAME} remained after remove`);
    }
    const bundlesAfter = profileAfter.dsh?.profile?.bundles;
    if (Array.isArray(bundlesAfter) && bundlesAfter.includes(PLUGIN_NAME)) {
      fail(`profile bundle ${PLUGIN_NAME} remained after remove`);
    }
    if (existsSync(installedDir)) fail(`installed plugin directory remained after remove: ${installedDir}`);
    const dumpAfter = runProcess(process.execPath, [dshBin, '--profile', PROFILE_NAME, '--dump-config'], {
      cwd: join(root, 'host'),
      env,
      timeoutMs: 60000,
      label: 'dsh --dump-config after remove',
    });
    if (dumpAfter.stdout.includes('subagent-director')) {
      fail('composed profile config still contains plugin entries after remove', tail(dumpAfter.stdout));
    }
    runProbe({ env, dshBin, root, name: 'absent', expectAbsent: true });
    printProgress('uninstall cleanup verified (dependency, files, config, and post-remove probe absent)');

    process.stdout.write(
      `${SCRIPT}: PASS host=${expected} plugin=${installedManifest.name}@${installedManifest.version} node=v${process.versions.node} sha256=${archive.sha256}\n`,
    );
  } catch (error) {
    failure = error;
  } finally {
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      if (existsSync(root)) throw new Error(`temporary root still exists after cleanup: ${root}`);
    } catch (error) {
      cleanupFailed = true;
      process.stderr.write(`${SCRIPT}: cleanup failed for ${root}: ${error instanceof Error ? error.message : String(error)}\n`);
    }
  }
  if (cleanupFailed) fail('temporary verification root could not be removed');
  if (failure !== undefined) throw failure;
}

async function main() {
  try {
    const options = parseArgs(process.argv.slice(2));
    if (options.help) {
      process.stdout.write(`${USAGE}\n`);
      return;
    }
    if (process.versions.node !== NODE_REQUIRED) {
      fail(`Node.js ${NODE_REQUIRED} is required, running v${process.versions.node}`);
    }
    await verify(options);
  } catch (error) {
    if (error instanceof VerifyError) {
      process.stderr.write(`${SCRIPT}: FAIL ${error.message}\n`);
      if (error.details !== '') process.stderr.write(`${error.details}\n`);
    } else {
      process.stderr.write(`${SCRIPT}: FAIL unexpected error: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
    }
    process.exitCode = 1;
  }
}

await main();
