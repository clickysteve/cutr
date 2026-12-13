import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

/** Make the synthetic fixture song (e2e/fixtures/song.wav) if it is not there. */
export default function globalSetup(): void {
  if (!existsSync('e2e/fixtures/song.wav')) execFileSync(process.execPath, ['scripts/make-fixture.ts', 'e2e/fixtures/song.wav', '0.5'], { stdio: 'inherit' });
}
