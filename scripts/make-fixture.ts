// Writes the synthetic test song used by the browser tests: e2e/fixtures/song.wav (72 s, 120 BPM).
// Run with: node scripts/make-fixture.ts   (Node 22.18+ strips the types)
import { writeFileSync, mkdirSync } from 'node:fs';
import { renderFixture, fixtureWav } from '../src/analysis/fixture.ts';

const out = process.argv[2] ?? 'e2e/fixtures/song.wav';
const scale = Number(process.argv[3] ?? 0.5);
const f = renderFixture({ sampleRate: 44100, scale, leadIn: 22050 });
mkdirSync(out.replace(/\/[^/]*$/, ''), { recursive: true });
writeFileSync(out, fixtureWav(f));
console.log(`${out}: ${f.duration.toFixed(2)} s, ${f.bpm} BPM, sections ${f.sections.map((s) => s.kind).join(' ')}`);
