# Bridge CI moved to public runner

**Purpose:** use GitHub-hosted public runner minutes for Bridge tests while retaining the private Issue command channel and private self-update lineage.

## Source boundary

The `bridge/` directory mirrors only the reviewed code/test/scripts/extension files and example config. The source snapshot manifest is pinned to private commit `997a6ab850357e7e79603d8f919614ce564a8449`. Runtime credentials, `agent.local.json`, private docs, control Issue comments and private Git history are not copied. Public CI does not access private GitHub endpoints.

## CI/release gate

1. Mirror reviewed Bridge code edits to public `bridge/` and update `bridge-source-manifest.json` to match the intended private source commit. Never publish an unreviewed secret.
2. Public runner must pass BOTH Linux and Windows Bridge jobs; the parity manifest must validate. The public source must be checked against the intended private source with a GitHub connector compare of blob SHA values, since public CI cannot read private data.
3. Use an authenticated GitHub management action (ChatGPT's connected GitHub capability, reviewed by the owner) to advance **private** `stable-agent` to the matching private `main` commit, fast-forward only. **Do not promote a private commit if public snapshot differs or public CI fails.**
4. The existing Windows `agent.update` command continues to fetch *only* from the private repository's `stable-agent` branch. The public repository is never the control plane.

## Important limitation

Promotion is manual through the connected GitHub capability. Without a new, separately approved cross-repository credential, GitHub's public workflow cannot write to the private `stable-agent` branch. This avoids exposing a powerful private-repository write token in public CI. If no one performs release promotion, Windows will remain on the last tested `stable-agent` version, and will still be operable. This is intentional fail-closed behavior, not a broken updater.

Public Actions do not bill standard hosted minutes in public repos under the current model; the private workflow (once disabled) won't consume minutes automatically. Public artifact/storage quota and job-level timeout still apply.
