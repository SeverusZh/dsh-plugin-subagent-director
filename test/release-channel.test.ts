import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveReleaseChannel } from '../scripts/release-channel.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const workflow = readFileSync(join(ROOT, '.github/workflows/release.yml'), 'utf8');

describe('release channel resolution', () => {
  it('publishes a stable X.Y.Z version to latest without a beta tag', () => {
    expect(resolveReleaseChannel('v0.13.0', '0.13.0')).toEqual({
      version: '0.13.0',
      channel: 'stable',
      npmTag: 'latest',
      prerelease: false,
    });
  });

  it('publishes X.Y.Z-beta.N to beta as a prerelease', () => {
    expect(resolveReleaseChannel('v0.12.2-beta.0', '0.12.2-beta.0')).toEqual({
      version: '0.12.2-beta.0',
      channel: 'beta',
      npmTag: 'beta',
      prerelease: true,
    });
  });

  it('rejects a tag that does not match package.json', () => {
    expect(() => resolveReleaseChannel('v0.12.2-beta.1', '0.12.2-beta.0')).toThrow(/does not match/);
    expect(() => resolveReleaseChannel('0.12.2-beta.0', '0.12.2-beta.0')).toThrow(/v-prefixed/);
  });

  it.each(['0.1.0-rc.0', '0.12.2-alpha.1', '0.12.2-beta', '0.12.2-beta.1.2', '0.12', '0.12.2.0'])(
    'rejects non-publishable version format %s',
    (version) => {
      expect(() => resolveReleaseChannel('v' + version, version)).toThrow(/unsupported release version format/);
    },
  );

  it('emits GitHub Actions outputs for the resolved channel', () => {
    const result = spawnSync(process.execPath, [join(ROOT, 'scripts/release-channel.mjs')], {
      env: { ...process.env, GITHUB_REF_NAME: 'v0.12.2-beta.0' },
      encoding: 'utf8',
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('version=0.12.2-beta.0\n');
    expect(result.stdout).toContain('channel=beta\n');
    expect(result.stdout).toContain('npm_tag=beta\n');
    expect(result.stdout).toContain('prerelease=true\n');
  });
});

describe('release workflow gates', () => {
  it('keeps the single tag-triggered release workflow and rejects beta workflow leftovers', () => {
    expect(workflow).toContain("tags: ['v*']");
    expect(workflow).toContain('node scripts/release-channel.mjs');
    expect(workflow).toContain('--access public');
    expect(workflow).toContain('--tag beta');
    expect(workflow).toContain('--prerelease');
    expect(workflow).toContain('secrets.NPM_TOKEN');
    expect(workflow).toContain('github.token');
    expect(existsSync(join(ROOT, '.github/workflows/beta-release.yml'))).toBe(false);
    expect(existsSync(join(ROOT, 'scripts/beta-release.mjs'))).toBe(false);
    expect(existsSync(join(ROOT, 'test/beta-release.test.mjs'))).toBe(false);
  });
});
