import { describe, expect, it } from 'vitest';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { resolveReleaseChannel } from '../scripts/release-channel.mjs';
import { evaluateGhReleaseResult, evaluateNpmViewResult } from '../scripts/release-precheck.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const workflowText = readFileSync(join(ROOT, '.github/workflows/release.yml'), 'utf8');
const workflow = parseYaml(workflowText) as { on: { push: { tags: string[] } }; jobs: { release: { steps: Step[] } } };
const steps = workflow.jobs.release.steps;
type Step = { name?: string; id?: string; run?: string; env?: Record<string, string> };

const NPM_STUB = `#!/bin/bash
if [ "$1" = "view" ]; then
  printf 'npm view %s\\n' "$*" >> "$TRACE"
  case "$NPM_SCENARIO" in
    exact) printf '"%s"\\n' "$NPM_EXISTING" ;;
    plain) printf '%s\\n' "$NPM_EXISTING" ;;
    array) printf '["%s"]\\n' "$NPM_EXISTING" ;;
    wrong) printf '0.12.1\\n' ;;
    empty) : ;;
    json404) printf '{"error":{"code":"E404","summary":"not found"}}\\n'; exit 1 ;;
    plain404) printf 'npm error code E404\\nnpm error 404 No match found\\n' >&2; exit 1 ;;
    stderr-json404) printf '{"error":{"code":"E404","summary":"not found"}}\\n' >&2; exit 1 ;;
    mixed) printf '{"error":{"code":"E404","summary":"not found"}}\\n'; printf 'npm error code E500\\n' >&2; exit 1 ;;
    e403) printf 'npm error code E403\\n' >&2; exit 1 ;;
    e500) printf 'npm error code E500\\n' >&2; exit 1 ;;
    timeout) printf 'npm error code ETIMEDOUT\\n' >&2; exit 1 ;;
    malformed) printf '{"error":\\n'; exit 1 ;;
    plain-other) printf 'npm error code E404\\n' >&2; exit 63 ;;
    *) exit 77 ;;
  esac
  exit 0
fi
if [ "$1" = "publish" ]; then
  printf 'npm publish %s\\n' "$*" >> "$TRACE"
  exit 0
fi
exit 78
`;

const GH_STUB = `#!/bin/bash
if [ "$1" = "release" ] && [ "$2" = "view" ]; then
  printf 'gh release view %s\\n' "$*" >> "$TRACE"
  case "$GH_SCENARIO" in
    exact-stable) printf '{"tagName":"%s","isDraft":false,"isPrerelease":false}\\n' "$GITHUB_REF_NAME"; exit 0 ;;
    exact-beta) printf '{"tagName":"%s","isDraft":false,"isPrerelease":true}\\n' "$GITHUB_REF_NAME"; exit 0 ;;
    draft) printf '{"tagName":"%s","isDraft":true,"isPrerelease":false}\\n' "$GITHUB_REF_NAME"; exit 0 ;;
    wrong-tag) printf '{"tagName":"v0.0.0","isDraft":false,"isPrerelease":false}\\n'; exit 0 ;;
    wrong-prerelease) printf '{"tagName":"%s","isDraft":false,"isPrerelease":%s}\\n' "$GITHUB_REF_NAME" "$GH_EMIT_PRERELEASE"; exit 0 ;;
    empty) exit 0 ;;
    malformed) printf '{"tagName":\\n'; exit 0 ;;
    missing) printf 'release not found\\n' >&2; exit 1 ;;
    http404) printf 'HTTP 404 Not Found\\n' >&2; exit 1 ;;
    forbidden) printf 'HTTP 403 Forbidden\\n' >&2; exit 1 ;;
    unavailable) printf 'HTTP 503 Service Unavailable\\n' >&2; exit 1 ;;
    timeout) printf 'ETIMEDOUT\\n' >&2; exit 1 ;;
    *) exit 79 ;;
  esac
fi
if [ "$1" = "release" ] && [ "$2" = "create" ]; then
  printf 'gh release create %s\\n' "$*" >> "$TRACE"
  exit 0
fi
exit 80
`;

interface Fixture {
  dir: string;
  bin: string;
  trace: string;
  output: string;
  version: string;
  cleanup: () => void;
}

function makeFixture(version: string): Fixture {
  const dir = mkdtempSync(join(tmpdir(), 'release-channel-fixture-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  symlinkSync(process.execPath, join(bin, 'node'));
  writeFileSync(join(bin, 'npm'), NPM_STUB);
  writeFileSync(join(bin, 'gh'), GH_STUB);
  chmodSync(join(bin, 'npm'), 0o755);
  chmodSync(join(bin, 'gh'), 0o755);
  cpSync(join(ROOT, 'scripts'), join(dir, 'scripts'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name: 'dsh-plugin-subagent-director',
    version,
    private: true,
  }, null, 2));
  writeFileSync(join(dir, 'mock.tgz'), 'fixture');
  return {
    dir,
    bin,
    trace: join(dir, 'trace.log'),
    output: join(dir, 'github-output.txt'),
    version,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function readOutputs(path: string): Record<string, string> {
  if (!existsSync(path)) return {};
  return Object.fromEntries(
    readFileSync(path, 'utf8').split('\n').filter((line) => line.length > 0).map((line) => {
      const index = line.indexOf('=');
      return [line.slice(0, index), line.slice(index + 1)];
    }),
  );
}

function resolveEnv(step: Step, outputs: Record<string, Record<string, string>>): Record<string, string> {
  return Object.fromEntries(Object.entries(step.env ?? {}).map(([key, value]) => [
    key,
    value.replace(/\$\{\{\s*steps\.([A-Za-z0-9_-]+)\.outputs\.([A-Za-z0-9_-]+)\s*\}\}/g, (_match, id, output) => {
      const resolved = outputs[id]?.[output];
      if (resolved === undefined) throw new Error(`unresolved workflow expression: steps.${id}.outputs.${output}`);
      return resolved;
    }),
  ]));
}

function runStep(
  fixture: Fixture,
  step: Step,
  options: {
    tag: string;
    outputs?: Record<string, Record<string, string>>;
    env?: Record<string, string>;
  },
) {
  writeFileSync(fixture.output, '');
  const env: Record<string, string> = {
    PATH: fixture.bin,
    HOME: fixture.dir,
    TMPDIR: fixture.dir,
    RUNNER_TEMP: fixture.dir,
    GITHUB_REF_NAME: options.tag,
    GITHUB_OUTPUT: fixture.output,
    TRACE: fixture.trace,
    NPM_EXISTING: fixture.version,
    ...resolveEnv(step, options.outputs ?? {}),
    ...options.env,
  };
  return spawnSync('/bin/bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', step.run ?? ''], {
    cwd: fixture.dir,
    env,
    encoding: 'utf8',
  });
}

function stepByName(name: string): Step {
  const step = steps.find((candidate) => candidate.name === name);
  if (step === undefined) throw new Error(`missing workflow step: ${name}`);
  return step;
}

function stepIndex(name: string): number {
  return steps.findIndex((candidate) => candidate.name === name);
}

function traceLines(fixture: Fixture): string[] {
  if (!existsSync(fixture.trace)) return [];
  return readFileSync(fixture.trace, 'utf8').split('\n').filter((line) => line.length > 0);
}

function runPipeline(fixture: Fixture, tag: string, options: {
  npm: string;
  gh?: string;
  ghEmitPrerelease?: string;
  stopAfterGh?: boolean;
}) {
  const outputs: Record<string, Record<string, string>> = {};
  const channel = runStep(fixture, stepByName('Validate tag and resolve release channel'), { tag });
  outputs.channel = readOutputs(fixture.output);
  if (channel.status !== 0) return { channel, outputs, steps: [{ name: 'channel', result: channel }] };
  const npm = runStep(fixture, stepByName('Check npm version'), {
    tag,
    outputs,
    env: { NPM_SCENARIO: options.npm },
  });
  outputs.npm_preflight = readOutputs(fixture.output);
  if (npm.status !== 0) return { channel, outputs, npm, steps: [{ name: 'npm_preflight', result: npm }] };
  const gh = runStep(fixture, stepByName('Check GitHub Release'), {
    tag,
    outputs,
    env: {
      GH_SCENARIO: options.gh ?? 'missing',
      GH_EMIT_PRERELEASE: options.ghEmitPrerelease ?? 'false',
    },
  });
  outputs.gh_preflight = readOutputs(fixture.output);
  if (gh.status !== 0 || options.stopAfterGh === true) {
    return { channel, outputs, npm, gh, steps: [{ name: 'gh_preflight', result: gh }] };
  }
  const publish = runStep(fixture, stepByName('Publish to npm'), {
    tag,
    outputs,
    env: { NODE_AUTH_TOKEN: 'fixture-token' },
  });
  const release = runStep(fixture, stepByName('Create GitHub Release'), {
    tag,
    outputs,
    env: { GH_TOKEN: 'fixture-token' },
  });
  return { channel, outputs, npm, gh, publish, release };
}

describe('release channel resolution', () => {
  it('publishes stable X.Y.Z versions to latest without a beta tag', () => {
    expect(resolveReleaseChannel('v0.12.2', '0.12.2')).toEqual({
      version: '0.12.2',
      channel: 'stable',
      npmTag: 'latest',
      prerelease: false,
    });
    expect(resolveReleaseChannel('v0.13.0', '0.13.0')).toMatchObject({ channel: 'stable', npmTag: 'latest', prerelease: false });
  });

  it('publishes X.Y.Z-beta.N versions to beta as prereleases', () => {
    expect(resolveReleaseChannel('v0.12.2-beta.0', '0.12.2-beta.0')).toEqual({
      version: '0.12.2-beta.0',
      channel: 'beta',
      npmTag: 'beta',
      prerelease: true,
    });
    expect(resolveReleaseChannel('v0.12.2-beta.1', '0.12.2-beta.1')).toEqual({
      version: '0.12.2-beta.1',
      channel: 'beta',
      npmTag: 'beta',
      prerelease: true,
    });
  });

  it('rejects tag mismatches, missing v, and wrong case without normalizing strings', () => {
    expect(() => resolveReleaseChannel('v0.12.2-beta.1', '0.12.2-beta.0')).toThrow(/does not match/);
    expect(() => resolveReleaseChannel('0.12.2-beta.0', '0.12.2-beta.0')).toThrow(/v-prefixed/);
    expect(() => resolveReleaseChannel('V0.12.2', '0.12.2')).toThrow(/v-prefixed/);
    expect(() => resolveReleaseChannel('vv0.12.2', '0.12.2')).toThrow(/does not match/);
    expect(() => resolveReleaseChannel('v0.12.2-beta.0 ', '0.12.2-beta.0 ')).toThrow(/unsupported release version format/);
    expect(() => resolveReleaseChannel('v0.12.2-beta.0\n', '0.12.2-beta.0')).toThrow(/unsupported release version format|does not match/);
  });

  it.each([
    '0.12.02',
    '00.12.2',
    '0.012.2',
    '0.12.2-beta.00',
    '0.12.2-beta.01',
    '0.1.0-rc.0',
    '0.12.2-rc.1',
    '0.12.2-alpha.1',
    '0.12.2-beta',
    '0.12.2-beta.1.2',
    '0.12.2-beta.0+build',
    '0.12',
    '0.12.2.0',
    '0.12.2-beta.1\n',
    '0.12.2 ',
  ])('rejects non-publishable version format %s', (version) => {
    expect(() => resolveReleaseChannel('v' + version, version)).toThrow(/unsupported release version format/);
  });

  it('uses a synthetic fixture manifest for CLI channel outputs instead of the repository version', () => {
    for (const [version, expected] of [
      ['0.12.2', { channel: 'stable', npm_tag: 'latest', prerelease: 'false' }],
      ['0.12.2-beta.0', { channel: 'beta', npm_tag: 'beta', prerelease: 'true' }],
      ['0.12.2-beta.1', { channel: 'beta', npm_tag: 'beta', prerelease: 'true' }],
    ] as const) {
      const fixture = makeFixture(version);
      try {
        const result = spawnSync(process.execPath, [join(fixture.dir, 'scripts/release-channel.mjs')], {
          cwd: fixture.dir,
          env: { ...process.env, GITHUB_REF_NAME: 'v' + version },
          encoding: 'utf8',
        });
        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout).toContain(`version=${version}\n`);
        for (const [key, value] of Object.entries(expected)) {
          expect(result.stdout).toContain(`${key}=${value}\n`);
        }
      } finally {
        fixture.cleanup();
      }
    }
  });

  it('rejects invalid fixture versions and mismatched tags through the CLI', () => {
    for (const [version, tag] of [
      ['0.12.02', 'v0.12.02'],
      ['0.12.2-beta.00', 'v0.12.2-beta.00'],
      ['0.12.2', 'v0.12.2-beta.1'],
      ['0.12.2', '0.12.2'],
    ]) {
      const fixture = makeFixture(version);
      try {
        const result = spawnSync(process.execPath, [join(fixture.dir, 'scripts/release-channel.mjs')], {
          cwd: fixture.dir,
          env: { ...process.env, GITHUB_REF_NAME: tag },
          encoding: 'utf8',
        });
        expect(result.status, `${version} ${tag}`).toBe(1);
        expect(result.stderr).toMatch(/unsupported release version format|does not match|v-prefixed/);
      } finally {
        fixture.cleanup();
      }
    }
  });
});

describe('release preflight parsing', () => {
  it('accepts exact npm version strings and single-element arrays', () => {
    expect(evaluateNpmViewResult({ status: 0, stdout: '"0.12.2"\n', version: '0.12.2' })).toEqual({ exists: true });
    expect(evaluateNpmViewResult({ status: 0, stdout: '["0.12.2-beta.1"]\n', version: '0.12.2-beta.1' })).toEqual({ exists: true });
    expect(evaluateNpmViewResult({ status: 0, stdout: '0.12.2\n', version: '0.12.2' })).toEqual({ exists: true });
  });

  it('rejects empty, ambiguous, mismatched and malformed npm version responses', () => {
    expect(() => evaluateNpmViewResult({ status: 0, stdout: '', version: '0.12.2' })).toThrow(/empty/);
    expect(() => evaluateNpmViewResult({ status: 0, stdout: '0.12.1\n', version: '0.12.2' })).toThrow(/0\.12\.1/);
    expect(() => evaluateNpmViewResult({ status: 0, stdout: '["0.12.2"]\n', version: '0.12.2-beta.1' })).toThrow(/expected exactly/);
    expect(() => evaluateNpmViewResult({ status: 0, stdout: '["0.12.2","0.12.3"]\n', version: '0.12.2' })).toThrow(/unsupported/);
    expect(() => evaluateNpmViewResult({ status: 0, stdout: 'log line\n0.12.2\n', version: '0.12.2' })).toThrow(/ambiguous/);
    expect(() => evaluateNpmViewResult({ status: 0, stdout: '{bad', version: '0.12.2' })).toThrow(/invalid JSON/);
  });

  it('allows only explicit E404 npm query failures as missing versions', () => {
    expect(evaluateNpmViewResult({
      status: 1,
      stdout: '{"error":{"code":"E404","summary":"not found"}}\n',
      version: '0.12.2-beta.1',
    })).toEqual({ exists: false });
    expect(evaluateNpmViewResult({
      status: 1,
      stderr: '{"error":{"code":"E404"}}\n',
      version: '0.12.2',
    })).toEqual({ exists: false });
    expect(evaluateNpmViewResult({
      status: 1,
      stderr: 'npm error code E404\nnpm error 404 No match found\n',
      version: '0.12.2',
    })).toEqual({ exists: false });
    expect(evaluateNpmViewResult({
      status: 1,
      stderr: 'HTTP 404 E404 Not Found\n',
      version: '0.12.2',
    })).toEqual({ exists: false });
  });

  it.each([
    ['npm error code E403\n', /E403/],
    ['npm error code E500\n', /5xx|E500/],
    ['npm error code ETIMEDOUT\n', /ETIMEDOUT/],
    ['{"error":{"code":"E404"}}\nnpm error code E500\n', /5xx|E500/],
    ['{"error":{"code":"E404"}}\nHTTP 503\n', /5xx/],
    ['{"error":{"code":"E500","summary":"boom E404"}}\n', /5xx|E500/],
    ['', /without an explicit E404/],
    ['not found\n', /without an explicit E404/],
  ])('rejects non-404 or invalid npm query failure %s', (output, pattern) => {
    expect(() => evaluateNpmViewResult({ status: 1, stdout: output, version: '0.12.2' })).toThrow(pattern);
  });

  it('validates existing GitHub Releases for tag, draft state and prerelease flag', () => {
    expect(evaluateGhReleaseResult({
      status: 0,
      stdout: '{"tagName":"v0.12.2","isDraft":false,"isPrerelease":false}',
      tag: 'v0.12.2',
      prerelease: 'false',
    })).toEqual({ exists: true });
    expect(evaluateGhReleaseResult({
      status: 0,
      stdout: '{"tagName":"v0.12.2-beta.1","isDraft":false,"isPrerelease":true}',
      tag: 'v0.12.2-beta.1',
      prerelease: 'true',
    })).toEqual({ exists: true });
    for (const [stdout, pattern] of [
      ['{"tagName":"v0.12.2","isDraft":true,"isPrerelease":false}', /isDraft=true/],
      ['{"tagName":"v0.0.0","isDraft":false,"isPrerelease":false}', /tagName/],
      ['{"tagName":"v0.12.2","isDraft":false,"isPrerelease":true}', /isPrerelease/],
      ['', /non-JSON/],
      ['{"tagName":', /non-JSON/],
      ['[]', /invalid payload/],
    ] as const) {
      expect(() => evaluateGhReleaseResult({ status: 0, stdout, tag: 'v0.12.2', prerelease: 'false' })).toThrow(pattern);
    }
  });

  it('allows missing GitHub Releases only on explicit not-found output', () => {
    for (const output of ['release not found\n', 'HTTP 404 Not Found\n', 'error: release not found\n']) {
      expect(evaluateGhReleaseResult({
        status: 1,
        stderr: output,
        tag: 'v0.12.2',
        prerelease: 'false',
      })).toEqual({ exists: false });
    }
    for (const [output, pattern] of [
      ['HTTP 403 Forbidden\n', /non-404/],
      ['HTTP 503 Service Unavailable\n', /non-404/],
      ['E403\n', /non-404/],
      ['ETIMEDOUT\n', /non-404/],
      ['', /without an explicit not-found/],
      ['some failure\n', /without an explicit not-found/],
    ] as const) {
      expect(() => evaluateGhReleaseResult({
        status: 1,
        stderr: output,
        tag: 'v0.12.2',
        prerelease: 'false',
      })).toThrow(pattern);
    }
  });
});

describe('release workflow gates', () => {
  it('keeps one tag-triggered workflow with ordered, expression-consistent preflight gates', () => {
    expect(workflow.on.push.tags).toEqual(['v*']);
    expect(existsSync(join(ROOT, '.github/workflows/beta-release.yml'))).toBe(false);
    expect(existsSync(join(ROOT, 'scripts/beta-release.mjs'))).toBe(false);
    expect(existsSync(join(ROOT, 'test/beta-release.test.mjs'))).toBe(false);
    const ids = steps.map((step) => step.id).filter((id): id is string => id !== undefined);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ['channel', 'npm_preflight', 'gh_preflight']) expect(ids).toContain(id);
    expect(stepIndex('Validate tag and resolve release channel')).toBeLessThan(stepIndex('Check npm version'));
    expect(stepIndex('Check npm version')).toBeLessThan(stepIndex('Check GitHub Release'));
    expect(stepIndex('Check GitHub Release')).toBeLessThan(stepIndex('Publish to npm'));
    expect(stepIndex('Publish to npm')).toBeLessThan(stepIndex('Create GitHub Release'));

    const channel = stepByName('Validate tag and resolve release channel');
    const npmPreflight = stepByName('Check npm version');
    const ghPreflight = stepByName('Check GitHub Release');
    const publish = stepByName('Publish to npm');
    const release = stepByName('Create GitHub Release');
    expect(channel.id).toBe('channel');
    expect(npmPreflight.id).toBe('npm_preflight');
    expect(ghPreflight.id).toBe('gh_preflight');
    expect(npmPreflight.env).toMatchObject({ VERSION: '${{ steps.channel.outputs.version }}' });
    expect(ghPreflight.env).toMatchObject({ PRERELEASE: '${{ steps.channel.outputs.prerelease }}' });
    expect(publish.env).toMatchObject({
      CHANNEL: '${{ steps.channel.outputs.channel }}',
      EXISTS: '${{ steps.npm_preflight.outputs.exists }}',
      NODE_AUTH_TOKEN: '${{ secrets.NPM_TOKEN }}',
    });
    expect(release.env).toMatchObject({
      PRERELEASE: '${{ steps.channel.outputs.prerelease }}',
      EXISTS: '${{ steps.gh_preflight.outputs.exists }}',
      GH_TOKEN: '${{ github.token }}',
    });
    expect(npmPreflight.run).toContain('if out=$(npm view');
    expect(npmPreflight.run).toContain('rc=$?');
    expect(npmPreflight.run).toContain('scripts/release-precheck.mjs npm-view');
    expect(ghPreflight.run).toContain('if out=$(gh release view');
    expect(ghPreflight.run).toContain('rc=$?');
    expect(ghPreflight.run).toContain('scripts/release-precheck.mjs gh-release');
    expect(publish.run).toContain('npm publish');
    expect(publish.run).not.toContain('npm view');
    expect(release.run).toContain('gh release create');
    expect(release.run).not.toContain('gh release view');
  });

  it('runs stable 0.12.2 through preflight and non-beta publish/release branches', () => {
    const fixture = makeFixture('0.12.2');
    try {
      const missing = runPipeline(fixture, 'v0.12.2', { npm: 'json404', gh: 'missing' });
      expect(missing.channel.status).toBe(0);
      expect(missing.outputs.channel).toMatchObject({ channel: 'stable', npm_tag: 'latest', prerelease: 'false' });
      expect(missing.outputs.npm_preflight).toMatchObject({ exists: 'false' });
      expect(missing.outputs.gh_preflight).toMatchObject({ exists: 'false' });
      expect(missing.publish?.status).toBe(0);
      expect(missing.release?.status).toBe(0);
      const trace = traceLines(fixture);
      expect(trace.filter((line) => line.startsWith('npm publish '))).toEqual([
        'npm publish publish ./mock.tgz --access public',
      ]);
      expect(trace.filter((line) => line.startsWith('gh release create '))).toEqual([
        'gh release create release create v0.12.2 ./mock.tgz --generate-notes --title v0.12.2',
      ]);
      expect(trace.join('\n')).not.toContain('--tag beta');
      expect(trace.join('\n')).not.toContain('--prerelease');
    } finally {
      fixture.cleanup();
    }
  });

  it('runs beta 0.12.2-beta.1 through beta publish and prerelease creation', () => {
    const fixture = makeFixture('0.12.2-beta.1');
    try {
      const missing = runPipeline(fixture, 'v0.12.2-beta.1', { npm: 'plain404', gh: 'missing' });
      expect(missing.outputs.channel).toMatchObject({ channel: 'beta', npm_tag: 'beta', prerelease: 'true' });
      expect(missing.publish?.status).toBe(0);
      expect(missing.release?.status).toBe(0);
      const trace = traceLines(fixture);
      expect(trace.filter((line) => line.startsWith('npm publish '))).toEqual([
        'npm publish publish ./mock.tgz --access public --tag beta',
      ]);
      expect(trace.filter((line) => line.startsWith('gh release create '))).toEqual([
        'gh release create release create v0.12.2-beta.1 ./mock.tgz --generate-notes --title v0.12.2-beta.1 --prerelease',
      ]);
    } finally {
      fixture.cleanup();
    }
  });

  it('skips publish and release creation idempotently only for exact matches', () => {
    for (const [version, tag, ghScenario] of [
      ['0.12.2', 'v0.12.2', 'exact-stable'],
      ['0.12.2-beta.1', 'v0.12.2-beta.1', 'exact-beta'],
    ] as const) {
      const fixture = makeFixture(version);
      try {
        const existing = runPipeline(fixture, tag, { npm: 'exact', gh: ghScenario });
        expect(existing.publish?.status).toBe(0);
        expect(existing.release?.status).toBe(0);
        expect(existing.publish?.stdout).toContain(`${version} already published; skipping`);
        expect(existing.release?.stdout).toContain(`release ${tag} already exists; skipping`);
        expect(traceLines(fixture).filter((line) => line.startsWith('npm publish ') || line.startsWith('gh release create '))).toEqual([]);
        expect(traceLines(fixture).some((line) => line.startsWith('npm view '))).toBe(true);
        expect(traceLines(fixture).some((line) => line.startsWith('gh release view '))).toBe(true);
      } finally {
        fixture.cleanup();
      }
    }
  });

  it.each([
    ['wrong', /0\.12\.1|expected exactly/],
    ['empty', /empty/],
    ['malformed', /without an explicit E404/],
    ['e403', /E403/],
    ['e500', /5xx|E500/],
    ['timeout', /ETIMEDOUT/],
    ['mixed', /5xx|E500/],
  ])('aborts before npm publish on invalid npm query result %s', (scenario, pattern) => {
    const fixture = makeFixture('0.12.2-beta.1');
    try {
      const run = runPipeline(fixture, 'v0.12.2-beta.1', { npm: scenario, gh: 'missing' });
      expect(run.npm?.status).not.toBe(0);
      expect(run.npm?.stderr).toMatch(pattern);
      expect(traceLines(fixture).filter((line) => line.startsWith('npm publish ') || line.startsWith('gh release create '))).toEqual([]);
    } finally {
      fixture.cleanup();
    }
  });

  it.each([
    ['draft', 'v0.12.2', 'false', /isDraft=true/],
    ['wrong-tag', 'v0.12.2', 'false', /tagName/],
    ['wrong-prerelease', 'v0.12.2', 'true', /isPrerelease/],
    ['malformed', 'v0.12.2', 'false', /non-JSON/],
    ['forbidden', 'v0.12.2', 'false', /non-404/],
    ['unavailable', 'v0.12.2', 'false', /non-404/],
    ['timeout', 'v0.12.2', 'false', /non-404/],
  ])('aborts before npm publish on invalid GitHub Release preflight %s', (scenario, tag, emit, pattern) => {
    const fixture = makeFixture('0.12.2');
    try {
      const run = runPipeline(fixture, tag, { npm: 'json404', gh: scenario, ghEmitPrerelease: emit });
      expect(run.npm?.status).toBe(0);
      expect(run.gh?.status).not.toBe(0);
      expect(run.gh?.stderr).toMatch(pattern);
      expect(traceLines(fixture).filter((line) => line.startsWith('npm publish ') || line.startsWith('gh release create '))).toEqual([]);
    } finally {
      fixture.cleanup();
    }
  });

  it.each([
    ['json404', 'plain', 'missing', 'plain-other'],
    ['stderr-json404', 'array', 'http404', 'exact'],
  ])('accepts explicit npm E404 variants %s and gh not-found %s', (npmScenario, _npmLabel, ghScenario) => {
    const fixture = makeFixture('0.12.2');
    try {
      const run = runPipeline(fixture, 'v0.12.2', { npm: npmScenario, gh: ghScenario });
      expect(run.outputs.npm_preflight).toMatchObject({ exists: 'false' });
      expect(run.outputs.gh_preflight).toMatchObject({ exists: 'false' });
      expect(run.publish?.status).toBe(0);
      expect(run.release?.status).toBe(0);
      expect(traceLines(fixture).filter((line) => line.startsWith('npm publish ')).length).toBe(1);
      expect(traceLines(fixture).filter((line) => line.startsWith('gh release create ')).length).toBe(1);
    } finally {
      fixture.cleanup();
    }
  });
});
