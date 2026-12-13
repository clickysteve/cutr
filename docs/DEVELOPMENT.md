# Development

## Requirements

Node 22.18 or newer (the fixture script relies on Node's built-in TypeScript type stripping),
npm, and Python 3 only if you update BENDR. The browser tests need Playwright's Chromium and,
for the export test, `ffprobe` and `ffmpeg` on the PATH.

```bash
npm install
```

## Running

```bash
npm run dev
```

Opens on <http://localhost:5219>. `dev`, `build` and the tests first run `npm run engine`
(`scripts/build-engine.mjs`), which checks the vendored BENDR build against its recorded
SHA-256 and writes `public/engine/bendr-engine.html` with CUTR's two adapter scripts injected.
That file is generated and not committed.

Add `?song=/path/to/file.wav` to the URL to load a song served by the dev server on start (the
browser tests use this with the fixture song).

## Building

```bash
npm run build
```

Writes a static site to `dist/`: `index.html`, hashed assets, the analysis worker and
`engine/bendr-engine.html`. Asset paths are relative, so the same build works at a domain root
or under a sub-path. There is no server component.

## Tests

```bash
npm run check
```

runs everything below in order.

| Command | What it covers |
| --- | --- |
| `npm run typecheck` | Strict TypeScript over the app, tests and scripts. |
| `npm test` | Vitest unit tests (`test/`): FFT; onsets, tempo, beats, downbeats, section boundaries, repetition groups and kinds on a synthetic song with known answers (`src/analysis/fixture.ts`), at several tempos and sample rates, plus a beatless drone; the tempo map in all three modes, snapping, downbeat moves and tap tempo; seeded randomness; the director (every ingredient and treatment parameter is a real BENDR parameter in range, determinism for the same inputs and seed, cuts on the grid and on the drop, minimum shot length and reduced flashing limits, related looks for repeated sections, every personality at control extremes, free time); selective regeneration (RETAKE, RESHOOT, region DIRECT, MUTATE, REMIX, MORE/LESS) and locks and hand edits surviving REDIRECT, DIRECT and SURPRISE ME; timeline evaluation (channel rotation, transition faders, automation staying in range, statelessness, the title layer); hand edits keeping shots tiling; project files, lyrics (plain and LRC, placement), content hashes, relinking and portable bundles; the picture check's measuring, judging and probe times; footage framing (size, position and rotation onto BENDR's source transform). |
| `npm run test:e2e` | Playwright browser tests (`e2e/`) against the real app and the real BENDR engine in headless Chromium with software WebGL: the adapter contract and a repeatable render; load song, DIRECT, picture on screen, playback advancing; commands, selection, locks, undo/redo and shortcuts not firing while typing; timeline selection and regions; save and reopen; the picture check finding and retaking a planted black shot (with a fixed seed, so the run time is the same every run); importing a still into the media pool and setting its size, position and rotation from the pool window; RENDER to a file that is then decoded with ffprobe/ffmpeg (size, frame count, audio stream, duration, the picture changing, and A/V sync by cross-correlating the exported soundtrack with the song); and a region render reproducing a full render bit for bit. |

The fixture song (`e2e/fixtures/song.wav`, 72 s at 120 BPM with an intro, drops, choruses, a
breakdown and an outro) is generated on demand by `e2e/global-setup.ts`:

```bash
npm run fixture
```

The browser tests run under software rendering: about a minute and a half on a 4-core machine,
and several times longer on a GitHub Actions runner, which has no GPU. The two heaviest tests
(the picture check and RENDER) are marked slow, which triples their time limit. They start
their own dev server on port 5219, or reuse one already running there.

Tests that drive the exporter or the driver directly call `app.claimEngine()` first and
`app.releaseEngine()` after, as the RENDER dialog does, so the preview is not rendering into the
engine at the same time.

## Layout

See [ARCHITECTURE.md](ARCHITECTURE.md) for the modules and how data flows, and
[BENDR-INTEGRATION.md](BENDR-INTEGRATION.md) for the engine.

## Deployment

CUTR is a static site, prepared for GitHub Pages in the same way as ANVIL, DOWNBEAT and The
Breakery:

- `.github/workflows/ci.yml` runs the type check, unit tests, build and browser tests on every
  push and pull request.
- `.github/workflows/pages.yml` builds, unit-tests and deploys `dist/` to GitHub Pages on every
  push to the default branch (`claude/nifty-curie-1cq0d3` for now, and `main` once there is
  one), or when run by hand. Any failing step stops the deploy.
- `public/CNAME` names `cutr.allmyfriendsaresynths.com`. A GitHub Actions deploy ignores it; the
  custom domain is set in the repository's Pages settings.

The site is live at <https://clickysteve.github.io/cutr/> (Settings > Pages, source: GitHub
Actions). Asset paths are relative, so the same build works there and at a domain root.

To move it to the custom domain (no DNS has been changed):

1. Add a DNS `CNAME` record for `cutr` pointing at `clickysteve.github.io`, as for the other
   `*.allmyfriendsaresynths.com` apps.
2. In Settings > Pages, set the custom domain to `cutr.allmyfriendsaresynths.com` and enforce
   HTTPS once the certificate is issued. The github.io address then redirects there.

## Updating dependencies

- **BENDR**: see [BENDR-INTEGRATION.md](BENDR-INTEGRATION.md#updating-bendr).
- **Slop Factory Core** is pinned to a commit in `package.json`. Change the commit, run
  `npm install`, then `npm run check`.
