#!/usr/bin/env node
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function fail(message) {
  throw new Error(message);
}

function summarize(text, limit = 600) {
  const trimmed = String(text ?? '').trim();
  return trimmed.length <= limit ? trimmed : `${trimmed.slice(0, limit)}...`;
}

function findErrorJson(text) {
  let start = text.indexOf('{');
  while (start !== -1) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let index = start; index < text.length; index += 1) {
      const char = text[index];
      if (inString) {
        if (escaped) escaped = false;
        else if (char === '\\') escaped = true;
        else if (char === '"') inString = false;
        continue;
      }
      if (char === '"') inString = true;
      else if (char === '{') depth += 1;
      else if (char === '}') {
        depth -= 1;
        if (depth === 0) {
          try {
            const parsed = JSON.parse(text.slice(start, index + 1));
            if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
              && parsed.error !== null && typeof parsed.error === 'object') {
              return parsed.error;
            }
          } catch {
            // continue scanning after a non-JSON brace block
          }
          break;
        }
      }
    }
    start = text.indexOf('{', start + 1);
  }
  return undefined;
}

function parseNpmVersion(stdout) {
  const raw = String(stdout ?? '').trim();
  if (raw === '') fail('npm view returned an empty version response');
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed === 'string') return parsed;
    if (Array.isArray(parsed) && parsed.length === 1 && typeof parsed[0] === 'string') return parsed[0];
    fail(`npm view returned an unsupported JSON version payload: ${summarize(raw)}`);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('npm view returned')) throw error;
  }
  if (raw.startsWith('{') || raw.startsWith('[')) {
    fail(`npm view returned invalid JSON version payload: ${summarize(raw)}`);
  }
  const lines = raw.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== '');
  if (lines.length !== 1) fail(`npm view returned an ambiguous version response: ${summarize(raw)}`);
  return lines[0];
}

function errorMarkers(text) {
  const combined = String(text ?? '');
  const eCodes = [...combined.matchAll(/\bE(\d{3})\b/g)].map((match) => `E${match[1]}`);
  const httpCodes = [...combined.matchAll(/\bHTTP\s+(\d{3})\b/gi)].map((match) => match[1]);
  const npmCodes = [...combined.matchAll(/^\s*npm error code\s+([A-Za-z0-9_-]+)\b/gm)].map((match) => match[1]);
  const npmStatuses = [...combined.matchAll(/^\s*npm error\s+(\d{3})\b/gm)].map((match) => match[1]);
  const network = [...combined.matchAll(/\b(?:ETIMEDOUT|ETIMEOUT|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ENOTFOUND|TIMEOUT)\b/gi)]
    .map((match) => match[0].toUpperCase());
  return { combined, eCodes, httpCodes, npmCodes, npmStatuses, network };
}

export function evaluateNpmViewResult({ status, stdout = '', stderr = '', version, name = 'package' }) {
  if (typeof version !== 'string' || version.length === 0) fail('npm preflight requires a target version');
  const exitCode = Number(status);
  if (!Number.isInteger(exitCode)) fail(`npm preflight received an invalid exit status: ${String(status)}`);
  const out = String(stdout);
  const err = String(stderr);
  const target = `${name}@${version}`;
  if (exitCode === 0) {
    if (/\bE5\d\d\b/i.test(err) || /\bHTTP\s+5\d\d\b/i.test(err)) {
      fail(`npm view for ${target} reported a server error on stderr: ${summarize(err)}`);
    }
    const reported = parseNpmVersion(out);
    if (reported !== version) {
      fail(`npm view for ${target} returned version ${JSON.stringify(reported)}, expected exactly ${JSON.stringify(version)}`);
    }
    return { exists: true };
  }

  const all = `${out}\n${err}`;
  const markers = errorMarkers(all);
  if (/\bE5\d\d\b|\bHTTP\s+5\d\d\b|\b5\d\d\b/i.test(all)) {
    fail(`npm view for ${target} failed with a server/5xx error: ${summarize(all)}`);
  }
  const badCode = [...markers.eCodes, ...markers.npmCodes].find((code) => code !== 'E404');
  if (badCode !== undefined) {
    fail(`npm view for ${target} failed with ${badCode}: ${summarize(all)}`);
  }
  const badStatus = [...markers.npmStatuses, ...markers.httpCodes].find((code) => code !== '404');
  if (badStatus !== undefined) {
    fail(`npm view for ${target} failed with HTTP ${badStatus}: ${summarize(all)}`);
  }
  if (markers.network.length > 0) {
    fail(`npm view for ${target} failed with ${markers.network[0]}: ${summarize(all)}`);
  }

  const jsonError = findErrorJson(out) ?? findErrorJson(err);
  if (jsonError !== undefined) {
    const code = typeof jsonError.code === 'string' ? jsonError.code : '';
    if (code !== 'E404') fail(`npm view for ${target} failed with ${code || 'unknown'} error: ${summarize(all)}`);
    return { exists: false };
  }
  if (!/\bE404\b/.test(all) || !/(?:^|\n)\s*(?:npm error code\s+)?(?:HTTP 404\s+)?E404\b/m.test(all)) {
    fail(`npm view for ${target} failed with exit ${exitCode} without an explicit E404 not-found result: ${summarize(all)}`);
  }
  return { exists: false };
}

export function evaluateGhReleaseResult({ status, stdout = '', stderr = '', tag, prerelease }) {
  if (typeof tag !== 'string' || tag.length === 0) fail('GitHub Release preflight requires a tag');
  const expectedPrerelease = prerelease === true || prerelease === 'true';
  const exitCode = Number(status);
  if (!Number.isInteger(exitCode)) fail(`GitHub Release preflight received an invalid exit status: ${String(status)}`);
  const out = String(stdout);
  const err = String(stderr);
  if (exitCode === 0) {
    let parsed;
    try {
      parsed = JSON.parse(out.trim());
    } catch {
      fail(`gh release view for ${tag} returned non-JSON output: ${summarize(out)}`);
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      fail(`gh release view for ${tag} returned an invalid payload: ${summarize(out)}`);
    }
    if (parsed.tagName !== tag) {
      fail(`gh release view returned tagName ${JSON.stringify(parsed.tagName)} instead of ${JSON.stringify(tag)}`);
    }
    if (parsed.isDraft !== false) {
      fail(`gh release view for ${tag} reports isDraft=${JSON.stringify(parsed.isDraft)}; a draft release blocks release publication`);
    }
    if (parsed.isPrerelease !== expectedPrerelease) {
      fail(`gh release view for ${tag} reports isPrerelease=${JSON.stringify(parsed.isPrerelease)}, expected ${JSON.stringify(expectedPrerelease)}`);
    }
    return { exists: true };
  }

  const all = `${out}\n${err}`;
  if (/\bE?5\d\d\b|\bHTTP\s+5\d\d\b|\bE401\b|\bE403\b|\bHTTP\s+40[13]\b|\b(?:ETIMEDOUT|ETIMEOUT|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ENOTFOUND|TIMEOUT)\b/i.test(all)) {
    fail(`gh release view for ${tag} failed with a non-404 error: ${summarize(all)}`);
  }
  const missing = /(?:^|\n)\s*(?:error:\s*)?release not found\s*(?:\n|$)/i.test(all)
    || /\brelease\b[^\n]*\bnot found\b/i.test(all)
    || /\bHTTP 404\b/i.test(all)
    || /Could not resolve to a Release with the tagName/i.test(all);
  if (!missing) {
    fail(`gh release view for ${tag} failed with exit ${exitCode} without an explicit not-found result: ${summarize(all)}`);
  }
  return { exists: false };
}

function main() {
  const command = process.argv[2];
  if (command === 'npm-view') {
    const result = evaluateNpmViewResult({
      status: process.env.NPM_VIEW_STATUS,
      stdout: process.env.NPM_VIEW_STDOUT ?? '',
      stderr: process.env.NPM_VIEW_STDERR ?? '',
      version: process.env.NPM_VIEW_VERSION,
      name: process.env.NPM_VIEW_NAME ?? 'package',
    });
    process.stdout.write(`exists=${result.exists}\n`);
    return;
  }
  if (command === 'gh-release') {
    const result = evaluateGhReleaseResult({
      status: process.env.GH_VIEW_STATUS,
      stdout: process.env.GH_VIEW_STDOUT ?? '',
      stderr: process.env.GH_VIEW_STDERR ?? '',
      tag: process.env.GITHUB_REF_NAME,
      prerelease: process.env.PRERELEASE,
    });
    process.stdout.write(`exists=${result.exists}\n`);
    return;
  }
  fail(`unknown release precheck command: ${JSON.stringify(command)} (expected npm-view or gh-release)`);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`release-precheck: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
