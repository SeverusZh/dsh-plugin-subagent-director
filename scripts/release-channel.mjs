#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const STABLE_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$(?![\s\S])/;
const BETA_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)-beta\.(0|[1-9]\d*)$(?![\s\S])/;

export function resolveReleaseChannel(tag, packageVersion) {
  if (typeof tag !== 'string' || !tag.startsWith('v') || tag.length <= 1) {
    throw new Error(`unsupported release tag: ${JSON.stringify(tag)} (expected v-prefixed tag)`);
  }
  const version = tag.slice(1);
  if (typeof packageVersion !== 'string' || packageVersion.length === 0) {
    throw new Error('package.json has no version');
  }
  if (version !== packageVersion) {
    throw new Error(`tag ${tag} does not match package version ${packageVersion}`);
  }
  if (STABLE_VERSION.test(version)) {
    return { version, channel: 'stable', npmTag: 'latest', prerelease: false };
  }
  if (BETA_VERSION.test(version)) {
    return { version, channel: 'beta', npmTag: 'beta', prerelease: true };
  }
  throw new Error(`unsupported release version format: ${version} (expected X.Y.Z or X.Y.Z-beta.N)`);
}

function main() {
  const tag = process.env.GITHUB_REF_NAME ?? process.argv[2];
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const plan = resolveReleaseChannel(tag, manifest.version);
  process.stdout.write(
    `version=${plan.version}\nchannel=${plan.channel}\nnpm_tag=${plan.npmTag}\nprerelease=${plan.prerelease}\n`,
  );
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`release-channel: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
