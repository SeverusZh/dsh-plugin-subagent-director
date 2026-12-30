import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import semver from 'semver';
import { buildForkSeed, SessionSeq } from '@deepseek-ai/dsh-session';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
  version: string;
  engines: Record<string, string>;
  peerDependencies: Record<string, string>;
  devDependencies: Record<string, string>;
  dsh: { compatibility: { dshReleases: Record<string, string> } };
};
const PUBLISHABLE_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-beta\.(0|[1-9]\d*))?$(?![\s\S])/;
const lock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8')) as {
  version?: string;
  packages: Record<string, { version?: string; resolved?: string; devDependencies?: Record<string, string> }>;
};

describe('DSH 0.4.0-rc.2 compatibility declarations', () => {
  it('declares a publishable version and accepts 0.4.0-rc.2 through the exact host gate', () => {
    expect(pkg.version).toMatch(PUBLISHABLE_VERSION);
    expect(lock.version).toBe(pkg.version);
    expect(lock.packages['']?.version).toBe(pkg.version);
    expect(pkg.engines.dsh).toBeTruthy();
    expect(semver.satisfies('0.4.0-rc.2', pkg.engines.dsh, { includePrerelease: true })).toBe(true);
    expect(semver.satisfies('0.4.0-rc.2', pkg.engines.dsh)).toBe(true);
    expect(semver.satisfies('0.3.0-rc.4', pkg.engines.dsh, { includePrerelease: true })).toBe(true);
    expect(semver.satisfies('0.4.0-alpha.1', pkg.engines.dsh, { includePrerelease: true })).toBe(true);
    expect(semver.satisfies('0.5.0', pkg.engines.dsh, { includePrerelease: true })).toBe(true);
  });

  it('lists 0.4.0-rc.2 in the compatibility matrix', () => {
    expect(pkg.dsh.compatibility.dshReleases['0.4.0-rc.2']).toBe('compatible');
    expect(pkg.dsh.compatibility.dshReleases['0.3.0-rc.4']).toBe('compatible');
  });

  it('widens cordis and schemastery peers for the rc.2 host packages', () => {
    expect(semver.satisfies('4.3.0', pkg.peerDependencies['@deepseek-ai/cordis'])).toBe(true);
    expect(semver.satisfies('4.2.1', pkg.peerDependencies['@deepseek-ai/cordis'])).toBe(true);
    expect(semver.satisfies('3.21.0', pkg.peerDependencies['@deepseek-ai/schemastery'])).toBe(true);
    expect(semver.satisfies('3.20.1', pkg.peerDependencies['@deepseek-ai/schemastery'])).toBe(true);
    for (const [name, range] of Object.entries(pkg.peerDependencies)) {
      if (!name.startsWith('@deepseek-ai/dsh-')) continue;
      expect(semver.satisfies('0.4.0-rc.2', range), name).toBe(true);
      expect(semver.satisfies('0.3.0-rc.4', range), name).toBe(true);
      expect(semver.satisfies('0.4.0-alpha.1', range), name).toBe(true);
    }
  });

  it('locks rc.2 devDependencies through the official npm registry host', () => {
    expect(pkg.devDependencies['@deepseek-ai/cordis']).toBe('~4.3.0');
    expect(pkg.devDependencies['@deepseek-ai/schemastery']).toBe('~3.21.0');
    expect(pkg.devDependencies['@deepseek-ai/dsh-subagent']).toBe('0.4.0-rc.2');
    expect(lock.packages['']?.devDependencies).toEqual(pkg.devDependencies);
    expect(lock.packages['node_modules/@deepseek-ai/cordis']?.version).toBe('4.3.0');
    expect(lock.packages['node_modules/@deepseek-ai/schemastery']?.version).toBe('3.21.0');
    const resolved = Object.values(lock.packages)
      .map((entry) => entry.resolved)
      .filter((url): url is string => typeof url === 'string');
    expect(resolved.length).toBeGreaterThan(0);
    for (const url of resolved) {
      expect(new URL(url).host, url).toBe('registry.npmjs.org');
    }
  });
});

describe('fork inherited event count', () => {
  it('keeps the inherited prefix marker and closes the open turn outside it', () => {
    const events = [
      { type: 'agent-preset/selected', seq: 0, time: 1, data: { agentPreset: 'standard' } },
      { type: 'turn/start', seq: 1, time: 2, data: { turn: 1 } },
      { type: 'step/start', seq: 2, time: 3, data: { turn: 1, step: 1 } },
    ] as never;
    const boundary = 1;
    const inheritedEventCount = boundary + 1;
    const seed = buildForkSeed(events, SessionSeq(boundary));
    expect(seed.slice(0, inheritedEventCount).map((event) => event.seq)).toEqual([0, 1]);
    expect(seed[inheritedEventCount]?.type).toBe('session/end-seed');
    expect(seed[inheritedEventCount]).toMatchObject({ data: { inherited: true } });
    const closer = seed.at(-1);
    expect(closer?.type).toBe('turn/end');
    expect(closer?.data).toMatchObject({ turn: 1, reason: { kind: 'forked' } });
  });
});
