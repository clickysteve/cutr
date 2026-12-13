#!/usr/bin/env node
/**
 * Generate public/engine/bendr-engine.html: the pinned BENDR build (vendor/bendr/bendr.html,
 * byte-identical to upstream) with CUTR's two adapter scripts injected:
 *
 *   src/bendr/engine/pre.js     first thing in <head>, before any BENDR code
 *   src/bendr/engine/bridge.js  after BENDR's own script, before </body>
 *
 * The vendored file is checked against the SHA-256 recorded in vendor/bendr/UPSTREAM.json, so
 * a hand-edited copy of BENDR cannot slip in. Run automatically before dev, build and tests.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const up = JSON.parse(readFileSync(join(root, 'vendor/bendr/UPSTREAM.json'), 'utf8'));
const html = readFileSync(join(root, 'vendor/bendr', up.file));
const sha = createHash('sha256').update(html).digest('hex');
if (sha !== up.sha256) {
  console.error(`build-engine: vendor/bendr/${up.file} does not match UPSTREAM.json (sha256 ${sha} != ${up.sha256}).`);
  console.error('Do not edit the vendored BENDR build: run scripts/update-bendr.mjs instead.');
  process.exit(1);
}
const pre = readFileSync(join(root, 'src/bendr/engine/pre.js'), 'utf8');
const bridge = readFileSync(join(root, 'src/bendr/engine/bridge.js'), 'utf8');
let text = html.toString('utf8');
const head = text.indexOf('<head>');
const body = text.lastIndexOf('</body>');
if (head < 0 || body < 0) {
  console.error('build-engine: the BENDR build has no <head> or </body> to inject into.');
  process.exit(1);
}
const banner = `<!-- CUTR engine: BENDR ${up.version} @ ${up.commit.slice(0, 12)} (${up.repository}), MIT. Adapter scripts injected by CUTR's scripts/build-engine.mjs. -->`;
text =
  text.slice(0, head + 6) + '\n' + banner + '\n<script>/* CUTR pre */\n' + pre + '\n</script>' +
  text.slice(head + 6, body) + '<script>/* CUTR bridge */\n' + bridge + '\n</script>\n' + text.slice(body);
mkdirSync(join(root, 'public/engine'), { recursive: true });
writeFileSync(join(root, 'public/engine/bendr-engine.html'), text);
writeFileSync(join(root, 'public/engine/UPSTREAM.json'), JSON.stringify(up, null, 2) + '\n');
console.log(`build-engine: BENDR ${up.version} @ ${up.commit.slice(0, 7)} -> public/engine/bendr-engine.html (${text.length} bytes)`);
