# Contributing · Subagent Director

Thank you for your interest in contributing to this project!

> Pick the LLM provider and model for DeepSeek Harness subagents, and plan the division of labour between the main agent and subagents with role templates.

---

## Before you start

- Local development requires Node.js **>= 22.19.0**; the dependency-level PR CI gate uses Node.js 22.
- Real-host compatibility verification uses Node.js **26.13.1** (supported by DSH `0.4.0-rc.2`, `0.4.0-alpha.1` and `0.3.0-rc.4`). The script installs fixed host and pnpm versions under a private temporary root and does not modify the machine's installation.
- **Package manager**: **npm** (the repo ships a `package-lock.json`) — do not mix in another package manager (it changes dependency resolution and the lockfile).
- **Clone and install**:

  ```bash
  git clone https://github.com/SeverusZh/dsh-plugin-subagent-director.git
  cd dsh-plugin-subagent-director
  npm ci
  ```

## Local development

### Common commands

| Command | Purpose |
| --- | --- |
| `npm run typecheck` | Type check (`tsc --noEmit`) |
| `npm test` | Run the Vitest suite |
| `npm run build` | Build host + client artifacts into `lib/` |
| `node scripts/verify-dsh-host.mjs --tgz <absolute-path> --expect <host-version>` | Install the host and candidate tgz in an isolated temporary root, verify loading/registration and uninstall cleanup |

### Layout

- `src/` — plugin source (host half plus the `client/` half)
- `src/delegation-tool.ts` — the delegation tool (foreground / background / continuable routes)
- `src/close-tool.ts`, `src/remote.ts`, `src/settings.ts` — close tool, data plane, settings
- `test/` — vitest tests
- `scripts/build-client.mjs` — client-half bundling script
- `scripts/verify-dsh-host.mjs` — real-host compatibility verification script
- `docs/` — design and contract documents
- `.github/workflows/ci.yml` — CI (Node 22 dependency gate; Node 26.13.1 three-host real gate)

## Testing expectations

Behavioural changes (`src/`) must ship with tests; a bug fix must add a **regression test** that reproduces the old behaviour.

- Run everything locally before opening a PR, and paste the real output in the description.
- Changes to `engines.dsh`, `peerDependencies` or `dsh.compatibility.dshReleases` must run the real-host gate against all three host versions (see “Real-host compatibility verification”).
- This repo has CI (`.github/workflows/ci.yml`). GitHub CI status is determined by the actual PR check run; a local pass does not stand in for CI that has not run.

## Notes for this repo

- **Use npm.** Do not use pnpm — its nested `node_modules` layout makes `tsc` raise `TS2883` (an inferred type cannot be named without referencing a `.pnpm/...` path), so typecheck/build fail spuriously.
- When touching an execution route (foreground / background / continuable), **cover all three** — they use different host interfaces.
- The delegation tool must receive the calling live parent agent: `exec.agent` is the parent `Agent` object itself, and its absence is an error. The plugin passes that exact object as `buildSubagentRequest({ parent: exec.agent })` and submits the flat `startActivation` contract (`provider` / `label` / `parent` / `prompt` / `delivery` and peers at the top level, for 0.2.2+ hosts). Do not pass a parent session-id string, reconstruct the parent object, or reintroduce the old `request` wrapper. The card binding record's `parentSessionId: String(parent.id)` is provenance only and does not replace the `parent` object for host APIs.

---

## DSH version compatibility

This plugin runs on top of DeepSeek Harness (DSH). **Compatibility is decided by `engines.dsh` (preferred) and the peer declarations in `package.json`** — not by promises in documentation.

### How the gate works

When installing and starting a plugin, DSH checks the plugin manifest's own `engines.dsh` first:

- When `engines.dsh` is present, it decides alone and `peerDependencies` are ignored by the gate; the range is matched against the running host with `includePrerelease: true`, and empty ranges, invalid ranges and `workspace:` ranges count as unmet.
- Only when the manifest has no `engines.dsh` does DSH check every `peerDependencies` entry named `@deepseek-ai/dsh` or starting with `@deepseek-ai/dsh-*` (also with `includePrerelease: true`; `workspace:^`, `workspace:~` and `workspace:*` resolve to the running host version). If any entry is unmet, DSH rejects the installation or skips the entire plugin, and the diagnostic tells the operator how to grant an exact `name@version` and host-version exemption with `dsh plugin allow-version`.

Currently `package.json` declares `engines.dsh: ">=0.3.0-rc.1 || >=0.4.0-alpha.1 || >=0.4.0-rc.2"` and keeps all `@deepseek-ai/dsh-*` peers on the same range (fallback and consistency for hosts/tools without `engines.dsh` support). Because current hosts check `engines.dsh` first, adding host support means updating `engines.dsh` first and then synchronising the peers.

> Note: `@deepseek-ai/cordis` is **not** part of either check (its name does not match), so do not use it to express DSH compatibility.

### How to write the range

Use an **open-ended `>=<lowest verified version>`** range plus explicit prerelease lines; the current range is `>=0.3.0-rc.1 || >=0.4.0-alpha.1 || >=0.4.0-rc.2`. The prerelease segment is spelled out because default semver does not match `0.4.0-alpha.1` with `>=0.3.0-rc.1`; DSH host checking uses `includePrerelease: true`, and `engines.dsh` as well as npm/pnpm-readable peer declarations must agree with it.

- `^0.3.0-rc.1` only covers `0.3.x` in semver, so every host minor bump re-opens the gate;
- `>=0.3.0-rc.1` covers later versions **provided they were actually verified**, so the range does not need editing on every host release; crossing to a new prerelease line (such as `0.4.0-alpha.1`) still requires an explicit declaration and real testing.

Widening this range is a **public commitment** and must be backed by real testing.

### The `dsh.compatibility.dshReleases` matrix

`dsh.compatibility.dshReleases` in `package.json` declares compatibility
**per version** (marketplaces/registries read it). Rules:

- **List only versions you actually tested**, marked `compatible`;
- Do **not** list untested versions, and never mark them `compatible` — leave
  them out rather than overstate;
- After upgrading the host, run the commands under “Real-host compatibility verification” first, then add the entry.

### Real-host compatibility verification

Prerequisites: Node.js **26.13.1**, npm, and npm registry access. No global DSH or pnpm installation is needed: the script installs fixed versions of `@deepseek-ai/dsh` and pnpm under a private temporary root, isolates `HOME`, `DSH_HOME`, `DSH_AGENTS_HOME`, XDG, caches and temporary directories, and cleans up afterwards.

Complete example (run from the repository root; build and pack the current candidate first, then run once per host):

```bash
npm ci
npm run build
TGZ_DIR="$(mktemp -d)"
TGZ_PATH="$TGZ_DIR/$(npm pack --pack-destination "$TGZ_DIR" --silent | tail -n 1)"
node scripts/verify-dsh-host.mjs --tgz "$TGZ_PATH" --expect 0.3.0-rc.4
node scripts/verify-dsh-host.mjs --tgz "$TGZ_PATH" --expect 0.4.0-alpha.1
node scripts/verify-dsh-host.mjs --tgz "$TGZ_PATH" --expect 0.4.0-rc.2
```

`--tgz` must be an absolute path to the archive, and `--expect` must be one of the three currently supported exact host versions (`0.3.0-rc.4`, `0.4.0-alpha.1`, `0.4.0-rc.2`). The script installs `@deepseek-ai/dsh@<expect>` and checks the installed version and `dsh --version`, installs the candidate through the real `dsh plugin --profile verify add <tgz>`, checks that the plugin version inside the profile matches the archive, that the host compatibility gate accepts the manifest, and that `--dump-config` contains both plugin entries, boots the real host with a temporary probe to confirm `subagentDirectorCards` is ready and key tools are registered, then uninstalls with `dsh plugin ... remove` and confirms no dependency, file, config or post-remove probe residue remains. On failure it prints the failed command and raw output and removes the temporary root.

### PR CI and release boundary

`.github/workflows/ci.yml` has two kinds of PR checks:

- Node.js 22: `npm ci`, production dependency critical audit, typecheck, tests, build (the existing dependency-level gate, unchanged).
- Node.js 26.13.1 matrix: for `0.3.0-rc.4`, `0.4.0-alpha.1` and `0.4.0-rc.2`, build and pack the current local tgz and call `scripts/verify-dsh-host.mjs` for the real-host gate; `0.4.0-rc.2` additionally checks fork inherited events and preset locking plus the provider add/remove lifecycle.

PR CI has only `contents: read` permission and only installs and verifies the local candidate archive; it does not publish, read release credentials, or modify dist-tags or the release workflow. Whether CI passes is determined by the actual run on GitHub; `0.4.0-alpha.1` and other alpha/next host adaptations still follow the release process and ship as **npm beta** only (`npm publish --tag beta`, never touching `latest`) until the corresponding DSH reaches rc.

## Commits and branches

- **Write commit messages in Chinese**, stating what changed and why; one commit, one purpose.
- **Branches**: use `dev-<DSH version>` for migration/development work (e.g.
  `dev-0.2.1.alpha.2`); **releases go through `main`**.
- Do not force-sync `main` and `dev-*` into each other — they carry different
  responsibilities, and one trailing the other is a normal state.

## Release process

1. **Verify on the `dev-<DSH version>` branch**, then publish an **npm beta**:
   ```bash
   npm publish --tag beta   # never touches latest
   ```
2. **`latest` follows DSH's rc releases only**:
   - adaptations for DSH's **alpha / next** lines ship as **beta only** and do
     not go to `latest`;
   - once the corresponding DSH release reaches **rc**, publish formally.
   > Rationale: the alpha/next interfaces are still moving; binding `latest` to
   > them would leave ordinary users stuck behind the compatibility gate.
3. A **formal release** (to `latest`) requires: a `package.json` version bump, a
   matching `CHANGELOG.md` section, a git tag, a GitHub Release, and
   `npm publish` (default `latest`).
4. **A beta commit only bumps `package.json` and adds no CHANGELOG section**
   (those are written for formal releases).
5. Pushing a `v*` tag runs the existing `.github/workflows/release.yml` release job: it first checks that the tag exactly matches `package.json`; `X.Y.Z` publishes npm `latest` with a non-prerelease GitHub Release, `X.Y.Z-beta.N` publishes with `--tag beta` and `--prerelease`, and any other format is rejected. Existing npm versions or GitHub Releases are skipped idempotently, and no separate beta workflow is maintained.

## Opening a PR

- One PR, one purpose. Keep the scope small.
- Explain the **why** in the description (motive / symptom / root cause); let the
  diff speak for the implementation.
- **Attach reproducible evidence**: which commands you ran and what they actually
  printed. "Tests pass" alone is not evidence.
- PRs that touch `peerDependencies` or the compatibility matrix must include the
  host-version test results.
- CI must be green (where CI exists).

## License

This project is released under the **MIT** license. By contributing you agree to
publish your changes under the same license.
