# Windows AI Bridge — Public Tools CI

Repository **public** for building and testing tools that can safely be published. The private `windows-ai-bridge` repository remains the **operational control channel** (Issue #1) and holds non-public user configuration. An audited, source-only Bridge snapshot is now published under `bridge/` to run hosted CI on Public. The private repository remains the updater's trusted Git origin; no local Git migration is needed.

## What this repository does

- Runs Node.js tests on **Ubuntu and Windows** for pushes to `main`, pull requests, and manual `workflow_dispatch` runs.
- Builds a **public-only** tool bundle and verifies its SHA-256 manifest on both operating systems.
- Uploads short-lived CI artifacts after successful `main` or manual runs.
- Starts with one harmless `bridge-doctor.mjs` example that reports only runtime platform, architecture, and Node.js version. It does **not** inspect Windows apps, credentials, browsers, or user files.

## What it does not do

- It does **not** control the owner's machine, replace the private Issue command channel, or install anything automatically.
- It does **not** authenticate to or check out the private repository during public CI; `bridge/` contains only the audited public-shareable source snapshot. Tokens, private config, Git history, Issue comments, logs, browser observations, and enterprise data are excluded.
- A green CI run and checksum are integrity checks, **not authorization to execute** a new tool on a PC.

## Local commands (Node.js 22+)

```bash
npm test
npm run build
npm run verify
node dist/tools/bridge-doctor.mjs --json
```

The output is `dist/`, including `manifest.json` and `SHA256SUMS.txt` for reproducible verification. `dist/` is not committed.

## Adding a public tool

1. Review the code and its dependencies for public disclosure. Do not copy from the private repository unless every file is explicitly cleared for public release.
2. Add a standalone source file under `tools/` and add its relative path to the explicit `PUBLIC_TOOL_FILES` allowlist in `scripts/build.mjs`.
3. Add tests under `test/`. CI checks both Linux and Windows. No GitHub secrets are provided to PR code.
4. After a green build, inspect the artifact and SHA-256 hashes. Installation and updates on Windows require a separate, explicitly approved, allowlisted mechanism in the private Bridge.

## Security boundaries

The **CMD/Agent** on Windows acts as the manual on/off switch. The Agent must still authenticate commands, reject expired/replayed requests, and require scoped authorization for installation. Closing CMD stops the process but does not make a public command channel safe. Keep the control Issue private; public Actions here are for CI only.

## Bridge core tests — Public CI

- `bridge/` holds an audited 49-file source snapshot from private Bridge commit `997a6ab850357e7e79603d8f919614ce564a8449`.
- `.github/workflows/bridge-ci.yml` tests it on Ubuntu and Windows. `bridge-source-manifest.json` and `scripts/verify-bridge-source.mjs` verify Git blob parity of the published snapshot.
- **No** public workflow reads private GitHub Issue comments or needs private tokens.
- Public PASS validates **that public snapshot**, not arbitrary later private changes. Before promoting a private commit to `stable-agent`, use the GitHub connector to verify all mirror blob SHAs still match and public Linux+Windows CI is green. Promotion is explicitly gated; it is **not automatic** without a separately authorized cross-repository credential.
- Private automatic Actions will be retired after public CI passes. The private `stable-agent` ref continues to be managed via GitHub connector after independent validation; the Windows updater still checks the trusted private origin, fast-forward history, and its own local tests.

The public mirror includes implementation details and fixed URLs for the already known private repository. It excludes all personal local config, secrets, operational Issue responses and Git history.
