# Windows AI Bridge — Public Tools CI

Repository **public** for building and testing tools that can safely be published. The private `windows-ai-bridge` repository remains the source of the Windows Agent, its control channel, its updater, and private configuration.

## What this repository does

- Runs Node.js tests on **Ubuntu and Windows** for pushes to `main`, pull requests, and manual `workflow_dispatch` runs.
- Builds a **public-only** tool bundle and verifies its SHA-256 manifest on both operating systems.
- Uploads short-lived CI artifacts after successful `main` or manual runs.
- Starts with one harmless `bridge-doctor.mjs` example that reports only runtime platform, architecture, and Node.js version. It does **not** inspect Windows apps, credentials, browsers, or user files.

## What it does not do

- It does **not** control the owner's machine, replace the private Issue command channel, or install anything automatically.
- It does **not** check out the private Bridge source or publish private binaries, tokens, config, logs, browser observations, or enterprise data.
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
