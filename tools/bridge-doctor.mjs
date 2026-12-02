#!/usr/bin/env node
// Public example: intentionally no network, files, or host-specific identifiers.
const report = Object.freeze({
  tool: 'bridge-doctor',
  platform: process.platform,
  architecture: process.arch,
  nodeVersion: process.versions.node,
});

if (process.argv.slice(2).every(arg => arg === '--json')) {
  console.log(JSON.stringify(report));
} else {
  console.error('Usage: node bridge-doctor.mjs [--json]');
  process.exitCode = 2;
}
