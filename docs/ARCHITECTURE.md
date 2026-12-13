# Architecture

CUTR is a static TypeScript application (Vite, strict TypeScript, no framework). There is no
server, no account, no API key and no external AI service: everything, from audio analysis to
video encoding, runs in the browser.

```
            song file                         footage, stills, patches, text, lyrics
                │                                            │
        Core sampler decode                          media library (IndexedDB blobs)
                │                                            │
   analysis worker (features, onsets,                        │
   tempo, beats, sections)                                   │
                │                                            │
                ▼                                            ▼
   ┌──────────────────────────── PROJECT (src/project/schema.ts) ───────────────────────────┐
   │ song + tempo map + sections │ media │ director settings │ scenes > shots │ titles │ ... │
   └──────────────────────────────────────────────────────────────────────────────────────┘
        ▲            │                                        │
   director &        │ buildTimeline / evaluate(t)            │ save / open / bundle
   commands          ▼  (pure: what BENDR does at time t)     ▼
   (seeded)    engine driver ──► BENDR (iframe, real engine) ──► canvas
                     │                                          │
                     ├── preview (audio clock master) ──────────┤──► monitor
                     ├── picture check ─────────────────────────┤
                     └── exporter (offline, WebCodecs, muxer) ◄─┘──► MP4 / WebM file
```

## Modules

| Path | What lives there |
| --- | --- |
| `src/analysis/` | FFT, spectral features (bands, centroid, flux, chroma, timbre), onset envelope and picking, tempo with octave candidates, Ellis-style beat tracking, downbeats, Foote novelty segmentation on bar features, repetition groups and section kinds with confidence. Pure functions, run in `src/workers/analysis.worker.ts`. Analysis results are cached by song hash and analysis version. |
| `src/timing/tempo.ts` | The tempo map: GRID (constant BPM from Core's `TimeMap`), BEATS (tracked beat times) or FREE (no grid). Time to beats and bars and back, snapping. |
| `src/director/` | The director, its ingredients and treatments, personalities, the fourteen controls, the commands, and the picture check's measuring and judging. See [DIRECTORS.md](DIRECTORS.md). |
| `src/project/` | The schema, new projects, validation and serialisation, `.cutr.zip` bundles, lyrics parsing, undo history, a small IndexedDB key-value store. See [PROJECT-FORMAT.md](PROJECT-FORMAT.md). |
| `src/timeline/` | `evaluate.ts`: a pure function from (project, analysis, t) to a frame state (live channels and their parameters, mixer, master, audio levels, bends). `edit.ts`: hand edits (split, move cut, delete, duplicate, replace source, transitions, section boundaries). |
| `src/bendr/` | The BENDR adapter, its typed interface, the generated parameter registry, and the two scripts injected into the engine page. See [BENDR-INTEGRATION.md](BENDR-INTEGRATION.md). |
| `src/playback/` | The engine driver (frames into BENDR) and the preview (audio clock, pre-roll, frame skipping, look-ahead loading). |
| `src/render/exporter.ts` | Offline rendering and encoding. |
| `src/media/` | Media storage (content-hashed IndexedDB blobs; songs through Core's sample store) and the library (import, probe, thumbnails, object URLs, relink). |
| `src/app/app.ts` | Application state and actions: the project, the song, the engine, undo, selection, commands, autosave, the picture check. Everything the UI changes goes through `App.commit()`. |
| `src/ui/` | The Atari ST / GEM interface: workspace and menu bar, windows (monitor, director, timeline, media, song, shot inspector, BENDR editor, palette), dialogs, widgets. Widgets and styles adapted from The Breakery. |
| `src/main.ts` | Wiring: windows, menus, keyboard, drag and drop, files, preferences, start-up. |

## Slop Factory Core

CUTR depends on `@slopfactory/core` at an immutable git commit (see `package.json`) and uses
it rather than duplicating it:

- `sampler`: decoding songs of every supported format (`decodeSample`, `toAudioBuffer`);
- `storage`: the content-hashed IndexedDB sample store for songs, `sampleFromBytes`, and the
  bundle reader and writer behind `.cutr.zip`;
- `palette`: the palette library, editor and cross-app palette files (CUTR reads palettes from
  emmm, DOWNBEAT, The Breakery and ANVIL);
- `events`: the time map behind GRID timing.

Core's audio-graph, render and DSP helpers are not used: CUTR never processes the soundtrack,
renders pictures only through BENDR, and does its spectral analysis in its own worker. CUTR's
own logic (analysis, director, timeline, export) stays in CUTR.

## Time

The audio clock is the master. In the preview the picture follows
`AudioContext.currentTime` and drops frames rather than drift; in a render, frame *n* is at
exactly *n / fps* seconds and the soundtrack is the song's own samples from the region start.
The browser tests check sync on the decoded file by cross-correlating the picture's brightness
envelope with the audio envelope (within 5 ms).

## Phase 0: assumptions

These were recorded before implementation and still hold unless noted.

1. **BENDR runs as itself.** The pinned upstream build is loaded, byte-identical, into a
   same-origin iframe, and a separate injected script (the bridge) reaches its globals. No fork,
   no copy of its shaders, no UI automation. Updating BENDR is a re-vendor plus a contract test.
2. **One engine, four channels.** A, B and C rotate through shots, D carries titles; bus 1 is the
   shot transition, bus 2 and the master transition lay titles over the picture. A second engine
   instance runs only for the interactive BENDR editor window.
3. **Determinism comes from CUTR.** BENDR's randomness is seeded per frame and per stage, and its
   temporal state is reset at shot onsets, so exact output only needs frames rendered in order
   from each onset. (Making this hold needed more resets than first assumed; see
   [BENDR-INTEGRATION.md](BENDR-INTEGRATION.md).)
4. **Analysis is CUTR's own.** Core has no beat tracker or segmenter, so tempo, beats and
   structure are implemented in CUTR and unit-tested on a synthetic song with known tempo and
   sections (`src/analysis/fixture.ts`).
5. **The original audio is untouched.** It is decoded for analysis and playback, and encoded once
   for the render (resampled only when the encoder requires it).
6. **Media stays on disk.** Imported files go into IndexedDB as Blobs and reach the engine as
   object URLs; nothing large is read into memory.
7. **Export is offline WebCodecs.** MP4 (H.264 + AAC) when the browser can, otherwise WebM
   (VP9/VP8 + Opus); never a real-time screen recording. Streamed to disk with the File System
   Access API where available.
8. **The interface is GEM.** 1-bit, pixel borders, square corners, dithers, a menu bar and
   draggable, resizable windows on a fixed logical screen (1280 x 760) scaled to the window,
   with Core's palette system. Only the video is in colour.
9. **Personalities are data.** The director's taste is JSON the user can read, edit and share.
10. **No changes to other repositories.** BENDR and Core are used at pinned versions; nothing in
    their repositories needed to change.
