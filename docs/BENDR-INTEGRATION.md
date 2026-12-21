# BENDR inside CUTR

Every picture CUTR shows or renders is made by **BENDR**, the real one: the pinned upstream
build of <https://github.com/clickysteve/bendr>, running unmodified in its own window inside
CUTR. CUTR does not re-implement any of BENDR's effects, scrape its interface, simulate mouse
input or keep a divergent copy.

## The pieces

| File | Role |
| --- | --- |
| `vendor/bendr/bendr.html` | BENDR's own build output (`python3 build.py` upstream), byte-identical. Never edited. |
| `vendor/bendr/UPSTREAM.json` | The commit, date, version and SHA-256 of that build. |
| `vendor/bendr/LICENSE` | BENDR's licence (MIT), kept with it. |
| `src/bendr/engine/pre.js` | Injected first in `<head>`. Gives BENDR an in-memory `localStorage` (so it never touches CUTR's storage or a standalone BENDR's), and in engine mode stops BENDR's own animation loop and interval timers so CUTR decides when frames are rendered. |
| `src/bendr/engine/bridge.js` | Injected after BENDR's script. The whole contract between CUTR and BENDR's internals, exposed as `window.__cutr` (API version 1). |
| `scripts/build-engine.mjs` | Checks the vendored file against the SHA-256, injects the two scripts, writes `public/engine/bendr-engine.html` and `src/bendr/params.generated.ts` (BENDR's parameter registry as typed data). Runs before `dev`, `build` and the tests. |
| `src/bendr/adapter.ts` | Loads the generated page in a same-origin iframe and exposes it as a typed `BendrEngine`. |
| `src/bendr/types.ts` | The typed bridge interface. |
| `src/playback/driver.ts` | Applies evaluated frames to the engine and renders them. Preview, the picture check and export all go through it. |

The bridge runs in BENDR's window and shares its top-level scope (classic scripts in one realm
share global lexical bindings), so it reaches BENDR's real parameter registry, sources, mixer,
modulation and `renderFrame()`. On start it checks that every global it relies on exists
(`contract()`); if an upstream change renamed one, CUTR refuses to start the engine and says
which, rather than rendering something wrong.

## What the bridge offers

`describe()` (version, channels, the 442 parameters with ranges and defaults, sections,
patterns, generator shapes/waves/colours, mixer modes, fonts), `preset()` (BENDR's own presets
as data), `setRaster(height, aspect)`, `canvas()`, `resetAll()`, `setSource(ch, source)`
(pattern, synth generator, video, still or animated image, text page, feed, GLSL),
`setChannelParams`, `patchParams`, `setMasterParams`, `setGlobals` (mixer modes, blends, keys,
wipe inversion, melt modes, feedback modes, output model, OSD, interlace, flow, bus routing),
`setRoutes`, `resetChannel(ch, clock)`, `flushAll()`, `setClock`, `setAudio` (band levels
from CUTR's analysis), `setTempo`, `setBends`, `setStill`, `seekVideo` (exact, awaits the
seek), `driveVideo` (preview: lets the video play and corrects drift), `pauseVideos`,
`videoState`, `seed`/`unseed`, `render(now, dt, frame)`, `stats()`, `capturePatch()`,
`applyPatch(patch)`, `bases()`, `setFinish(uniforms)` (CUTR's finishing pass, below) and
`perfFlat()` (BENDR's own flat performance state, used to write performances).

## How a video maps onto BENDR

BENDR has four channels (A to D), two buses and a master mixer. CUTR uses them as:

- **A, B, C**: shots in rotation (shot *k* on channel `k % 3`). Bus 1 carries the current shot
  and the next one; its fader (`abMix`) ramps across the transition, with BENDR's own
  transition modes, blends, keys and melts. The rotation of three gives the preview one shot of
  look-ahead to load the next source.
- **D**: titles, drawn by BENDR's text source, on bus 2, laid over bus 1 by the master
  transition with a luma key.

Each frame the driver sets every live channel's parameters in full, its source clock, the
master section, the mixer globals, the audio band levels, the tempo and any held bends, seeds
BENDR's random numbers, and calls `render`. CUTR's own automation is evaluated statelessly in
`src/timeline/evaluate.ts`; CUTR does not use BENDR's modulation routes during playback.

## Determinism

The same frame must come out the same whether it is previewed, checked, rendered in a region or
rendered as part of the whole song. BENDR is a live instrument, so it keeps a lot of state from
one frame to the next. The bridge handles it like this:

| BENDR state | What CUTR does |
| --- | --- |
| `Math.random` | Replaced while rendering by a seeded generator. The seed is `hash(project seed, frame number)`, and each stage (the modulators, each channel's sync model, each channel's render) starts its own stream from it, so the numbers one stage draws never depend on how many another stage drew. |
| `frameNo` (shader `u_frame`, interlace field parity, frame hold, periodic full parameter sync) | Set from CUTR's frame number before every frame. |
| Feedback stores, frame rings, flow fields, shader history, sync model, auto-gain servo, vertical roll, hum bar, shake | Per channel; reset by `resetChannel` at the shot's onset (start minus its transition). |
| Mixer history, phosphor persistence, interlace field buffers | Global; cleared by `flushAll`. Render targets BENDR allocates lazily are cleared to opaque black, the same state as a flush. |
| LFOs, envelopes, chaos, spike, beat clock, content analysis | Reset by `flushAll` / `resetAll`. Not routed to anything during CUTR playback. |

Rendering frames in order from each shot's onset is therefore exact. The exporter does that for
the whole song, and a region render pre-rolls from the earliest onset of the shots live at its
start: the browser tests check that a region render reproduces the full render bit for bit, and
that the same frame rendered twice is identical. The preview pre-rolls a bounded stretch when it
seeks (OPTIONS > Seek Accuracy), so a seek into the middle of a long feedback shot can differ
from the render until the pre-roll covers the onset. See [LIMITATIONS.md](LIMITATIONS.md) for
the effects that cannot be reproduced exactly.

## Editing a shot in BENDR

BENDR > Edit Shot in BENDR… (or EDIT IN BENDR… in the SHOT window) opens a second BENDR in
**editor mode**: BENDR's full interface, running its own loop, with the shot loaded cleanly into channel
A (source, look at the shot's start, master section, mixer globals). APPLY TO SHOT stores
BENDR's own patch (`capturePatch()`, BENDR's file format, `{app: "bendr", v: 5, ...}`) on the
shot, with `cutrChannel: "A"` recording which channel holds the shot. From then on the shot's
look and master come from the patch; CUTR-only information (automation, events, transition,
timing) stays in the CUTR project. CLEAR EDITS in the SHOT window goes back to the
director's look.

Patches dropped into the media pool can be applied to a shot.

## CUTR's finishing pass

Frame Control and the Colour Lab are CUTR's, not BENDR's. They run as one extra WebGL pass the
bridge draws after BENDR's `renderFrame()`, over BENDR's output, with uniforms CUTR computes
in `evaluate()` (`frame.finish`). BENDR's own pipeline is not changed. Because the pass sits in
the one evaluation path, the preview, stills, thumbnails, the picture check and every export
get it identically. The pass is CUTR's own: a BENDR patch cannot carry it (see below).

## SEND TO BENDR

BENDR > Send to BENDR… (also TO BENDR… in The Fridge) hands material to standalone BENDR as
**files**. Nothing is shared through browser storage: BENDR and CUTR are different origins on
the web, and BENDR's site keeps its own state.

| Choice | File | How BENDR opens it |
| --- | --- | --- |
| SCENE AS PATCH | `<name>-shot<n>.json`: the shot under the playhead on its own, set up exactly as EDIT IN BENDR sets it up (channel A, its look at its start, the output section, bus 1 fader on A, no transition, events or title). A shot with footage is saved as `<name>-shot<n>.bendr.zip` with the patch, the file and a README. Also SAVE AS PATCH… in the SHOT window, for that shot. | LOAD in BENDR; drop any footage on channel A. |
| CURRENT LOOK | `<name>.bendr.json`: `capturePatch()` at the playhead, BENDR's own format (`{app: "bendr", v: 5, ...}`). | LOAD in BENDR, or drop the file on it. |
| SHOT / REGION (performance) | The same patch with `perfTake` and `perfLen` filled in: the span rendered exactly as the export renders it, with BENDR's own `perfFlat()` sampled at BENDR's `PERF_HZ` (24 a second) and stored as changes only, as BENDR's recorder stores a take. | LOAD, then PLAY in BENDR's performance section. |
| RENDERED CLIP | An MP4 or WebM of the span from the exporter, with or without the song. | Drop on a BENDR channel as footage. |
| STILL | A PNG at output size. | Drop on a channel. |
| PACKAGE | A `.zip`: the patch (with performance), the media it uses, `thumbnail.png`, `cutr.json` (the CUTR shots and treatments) and `README.txt`. | Unzip; load the patch, drop the media. |

Before a patch is saved CUTR loads it into a hidden BENDR (`verifyPatch`) and checks that the
performance comes back frame for frame; a patch that fails is not saved. The browser tests go
further: they load the exported performance into the vendored standalone `bendr.html` (its own
page, unmodified) with BENDR's own `restoreState`, play it with `perfPlay`, and check that
BENDR's controls follow every keyframe.

### What BENDR cannot reproduce

The SEND dialog lists, for the material chosen, what will not come across, for example:

- CUTR's finishing pass (Colour Lab, palettes, Frame Control). Bake them in with RENDERED CLIP.
- Source changes inside a span: a BENDR performance records controls, not sources, so a
  region with cuts plays its controls over the first shot's source.
- Media files: a patch names footage but does not carry it (the PACKAGE does).
- Channels B to D, titles, and CUTR's EVOLVE holds.

No change to BENDR is needed for any of this. A possible future improvement that would need
one (performance takes that also switch sources) is written up in
[BENDR-CHANGES-PROPOSED.md](BENDR-CHANGES-PROPOSED.md) and has not been made.

## Updating BENDR

```bash
node scripts/update-bendr.mjs
```

```bash
npm run check
```

`update-bendr.mjs [ref]` clones BENDR at `ref` (default `main`) into a temporary folder, runs
BENDR's own build, copies the result and the licence into `vendor/bendr/` unchanged, and records
the commit, version and SHA-256 in `UPSTREAM.json`. `npm run check` then rebuilds the engine
page and runs everything. If BENDR renamed something the bridge uses, the adapter test fails
with the list of missing globals: update `bridge.js` (the only file that knows BENDR's
internals) and the list at its top. New parameters appear automatically through
`params.generated.ts`.

## Standalone BENDR is untouched

CUTR changed nothing in the BENDR repository and needs no changes there. The engine runs in
its own iframe with its own storage, so using CUTR never alters a standalone BENDR's saved
state, presets or settings, and BENDR's own site keeps working exactly as before. Any future
change CUTR would need in BENDR itself will be proposed for approval first, not made.
