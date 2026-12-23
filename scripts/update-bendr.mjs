#!/usr/bin/env node
/**
 * Update the pinned BENDR engine from upstream.
 *
 *   node scripts/update-bendr.mjs [ref]      (default ref: main)
 *
 * Clones https://github.com/clickysteve/bendr at `ref` into a temporary folder, runs its own
 * build (python3 build.py), copies the resulting index.html to vendor/bendr/bendr.html and the
 * interchange module (bendr-interchange.mjs) beside it, both unchanged, checks the rebuilt files
 * are byte-identical to the ones committed upstream at that commit, and records the commit,
 * version and SHA-256 of each in vendor/bendr/UPSTREAM.json. Then run
 * `npm run check` : the adapter's contract test fails loudly if a global it relies on moved.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ref = process.argv[2] || 'main';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(tmpdir(), 'bendr-'));
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'inherit'] }).toString().trim();
try {
  run('git', ['clone', '--quiet', 'https://github.com/clickysteve/bendr', dir]);
  run('git', ['checkout', '--quiet', ref], dir);
  const commit = run('git', ['rev-parse', 'HEAD'], dir);
  const commitDate = run('git', ['show', '-s', '--format=%cI', 'HEAD'], dir);
  console.log(run('python3', ['build.py'], dir));
  // the build must reproduce what upstream committed, or the pin means nothing
  const dirty = run('git', ['status', '--porcelain', '--', 'index.html', 'bendr-interchange.mjs'], dir);
  if (dirty) throw new Error(`rebuilding BENDR at ${commit} did not reproduce its committed files:\n${dirty}`);
  const html = readFileSync(join(dir, 'index.html'));
  const inter = readFileSync(join(dir, 'bendr-interchange.mjs'));
  const version = /const BENDR_VERSION\s*=\s*"([^"]+)"/.exec(html.toString())?.[1] ?? 'unknown';
  copyFileSync(join(dir, 'index.html'), join(root, 'vendor/bendr/bendr.html'));
  copyFileSync(join(dir, 'bendr-interchange.mjs'), join(root, 'vendor/bendr/bendr-interchange.mjs'));
  copyFileSync(join(dir, 'LICENSE'), join(root, 'vendor/bendr/LICENSE'));
  const up = JSON.parse(readFileSync(join(root, 'vendor/bendr/UPSTREAM.json'), 'utf8'));
  Object.assign(up, {
    commit, commitDate, version,
    sha256: createHash('sha256').update(html).digest('hex'),
    interchange: { file: 'bendr-interchange.mjs', sha256: createHash('sha256').update(inter).digest('hex') },
  });
  writeFileSync(join(root, 'vendor/bendr/UPSTREAM.json'), JSON.stringify(up, null, 2) + '\n');
  console.log(`BENDR ${version} @ ${commit.slice(0, 7)} vendored. Now run: npm run check`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
