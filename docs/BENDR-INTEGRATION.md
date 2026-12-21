# BENDR inside CUTR

Every picture CUTR shows or renders is made by **BENDR**, the real one: the pinned upstream
build of <https://github.com/clickysteve/bendr>, running unmodified in its own window inside
CUTR. CUTR does not re-implement any of BENDR's effects, scrape its interface, simulate mouse
input or keep a divergent copy.

## The pieces

| File | Role |
| --- | --- |
| `vendor/bendr/bendr.html` | BENDR's own build output (`python3 build.py` upstream), byte-identical. Never edited. |
| `vendor/bendr/bendr-interchange.mjs` | BENDR's interchange module (its formats as pure functions: take version 2, GRADE uniforms, FRAME GUARD, source specs, media hashes), byte-identical. CUTR imports it directly, so both apps read and write one format with one implementation. |
| `vendor/bendr/bendr-interchange.d.mts` | CUTR's TypeScript declarations for that module. |
| `vendor/bendr/UPSTREAM.json` | The commit, date, version and SHA-256 of the build and of the interchange module. |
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

`describe()` (version, channels, the 472 parameters with ranges and defaults, sections,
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

## CUTR's finishing pass, and BENDR GRADE / FRAME GUARD

Frame Control and the Colour Lab run in CUTR's preview and renders as one extra WebGL pass the
bridge draws after BENDR's `renderFrame()`, with uniforms CUTR computes in `evaluate()`
(`frame.finish`). Since BENDR v39 the same two processes also exist in BENDR itself, as the
master sections **GRADE** and **FRAME GUARD**, so a look or performance sent to BENDR carries
them. The mapping is exact and tested rather than assumed: `src/bendr/interchange.ts` converts a
Colour Lab treatment to GRADE controls, and BENDR's own `gradeUniforms` (from the vendored
interchange module) gives the same uniforms CUTR's pass uses, for every correction, damage
setting, palette method and personality and for 300 random treatments
(`test/interchange.test.ts`). Frame Control's protection equals BENDR's `guardChannel` /
`guardMaster` for 400 random cases. CUTR's preview keeps its own pass, which is therefore
equivalent rather than shared code.

## SEND TO BENDR

BENDR > Send to BENDR… (also TO BENDR… in The Fridge) hands a span or a look to standalone
BENDR. Nothing is shared through browser storage: BENDR and CUTR are different origins on the
web and each keeps its own state.

| Choice | What BENDR gets |
| --- | --- |
| OPEN IN BENDR (LIVE LINK) | The performance below, in BENDR's own window, over the live link (next section). |
| SCENE AS PATCH | `<name>-shot<n>.json`: the shot under the playhead on its own, set up exactly as EDIT IN BENDR sets it up (channel A, its look at its start, the output section, bus 1 fader on A, no transition, events or title). A shot with footage is saved as `<name>-shot<n>.bendr.zip` with the patch, the file and a README. Also SAVE AS PATCH… in the SHOT window, for that shot. LOAD it in BENDR and drop any footage on channel A. |
| CURRENT LOOK | `<name>.bendr.json`: BENDR's patch format (`{app: "bendr", v: 5, ...}`) at the playhead, with the Colour Lab as GRADE, Frame Control as FRAME GUARD, and each channel's source by spec (footage by content hash). |
| SHOT / REGION (performance) | The same patch with a **take, version 2**: the span rendered exactly as the export renders it, BENDR's own `perfFlat()` sampled 24 times a second and stored as changes only, plus each source change and channel reset on a keyframe at its exact moment, GRADE and FRAME GUARD lanes, the song (by hash) as the take's audio, and section marks. |
| RENDERED CLIP | An MP4 or WebM of the span, with or without the song. |
| STILL | A PNG at output size. |
| PACKAGE | A `.zip`: the patch with its take, every file it names (footage, stills, the song), `thumbnail.png`, `cutr.json` (the CUTR shots, treatments and the fidelity report) and `README.txt`. |

Each patch is loaded into a hidden BENDR (`verifyPatch`) before it is saved; one that does not
come back keyframe for keyframe is not saved. A take carries `perfOrig` (the take as sent) and
`ext.cutr` (the project, the span, the take's origin, a fingerprint of the span and when it was
sent), so a return can tell what was edited in BENDR and whether CUTR changed in the meantime.

### Pre-roll and feedback

Feedback, frame history and flow build up over time, so a take that started cold in the middle
of a shot would look different for its first moments. A performance therefore starts at the
earliest onset of the shots playing when the span starts, up to 4 seconds before it (the
**pre-roll**), and BENDR's loop is set to the span itself. FEEDBACK STATE in the fidelity
report says when a span needs it.

### Fidelity: editable is not the same as visually exact

![SEND TO BENDR with the fidelity report](images/bendr/send-live-fidelity.png)

The SEND dialog shows, area by area, what a performance carries: SUPPORTED (carried as
settings BENDR plays exactly), RECORDED (carried as recorded control movement, editable as
lanes), PRE-ROLL, APPROXIMATE, NOT CARRIED, or NONE IN SPAN. Areas: sources, generator
settings, shot timings, transitions, effects and automation, colour, frame control, audio
response, feedback state, chance and (when there are any) titles. It always says **EDITABLE TRANSFER** and
**VISUALLY EXACT: NOT PROVEN**: BENDR plays a take with its own clock, its own random numbers
and its own analysis of the song, so CUTR never claims the two pictures match frame for frame.
What is approximate, and why:

- **Audio response.** CUTR's sound-reactive automation is recorded as the control movement it
  caused, which is exact for this song; BENDR's own audio modulation listens to the song with
  its own analysis, so new reactive routes added in BENDR respond differently from CUTR's.
- **Chance.** CUTR seeds BENDR's random numbers per frame; standalone BENDR does not, so
  glitch, noise and other chance-driven effects differ in detail.
- **Reversed, ping-pong or held footage** plays forwards and loops in BENDR.
- **Long feedback.** Pre-roll is capped at 4 seconds, so a trail that built up over a longer
  shot can differ at the start of the passage.

Titles are carried: each is a text source on channel D, changing when the title does.

## The live link

BENDR > Open in BENDR (Live Link)… opens BENDR in its own window and talks to it with
`postMessage` (protocol `bendr-link/1`, documented in BENDR's `docs/API.md`):

- **Origins.** CUTR opens only the production BENDR (`https://bendr.allmyfriendsaresynths.com`)
  and accepts messages only from it or from `https://clickysteve.github.io`; `localhost` is
  accepted only when CUTR itself runs on `localhost` (development). `?bendr=<url>` picks another
  BENDR only in development. BENDR accepts the same CUTR origins by the same rules.
- **Window and session.** Every message must come from the exact window that was opened (or the
  opener), carry the random 24-byte session id sent in BENDR's address fragment (which BENDR
  removes from its address as soon as it reads it), and be sent to the exact origin, never `*`.
  Because every GitHub Pages project under `clickysteve.github.io` shares one origin, the
  session and window checks, not the origin alone, are what bind the two windows together.
- **Capabilities.** BENDR's `hello` lists what it can do (take version, messages, media);
  CUTR refuses a BENDR that cannot read take version 2 and says so.
- **Media.** CUTR asks which content hashes BENDR is missing (`media-want`) and sends only
  those files, straight from one window to the other. Nothing is uploaded anywhere, and a file
  BENDR already has (from an earlier send, by hash) is not sent again.
- **Return.** BENDR's ↩ RETURN button (in its header while linked, and under PATCH) sends the
  patch and take back as they are. Closing either window ends the link.
- **Fallback.** Everything the link does also works with files: SAVE in BENDR, then
  BENDR > Return from BENDR File… in CUTR.

![BENDR, linked, playing the passage from CUTR, with RETURN in its header](images/bendr/bendr-linked-take.png)

## Returning from BENDR

A returned patch opens the RETURN FROM BENDR dialog. It says which passage the take belongs to,
what was edited in BENDR (lanes compared with `perfOrig`), and whether CUTR's own playback of
that passage changed since it was sent (**conflicts**, found by comparing CUTR's evaluation with
the take as sent). Then:

![RETURN FROM BENDR](images/bendr/return-dialog.png)

| Choice | What happens |
| --- | --- |
| REPLACE SELECTED TREATMENT | The take plays the passage: every control, GRADE, FRAME GUARD and source. Asks first if there are conflicts. |
| APPLY AS PERFORMANCE OVERLAY | Only the lanes edited in BENDR are laid over CUTR's own playback, by an amount. Where both changed, CUTR's version is kept unless WHERE BOTH CHANGED, BENDR'S VERSION WINS is ticked. |
| MERGE COMPATIBLE CHANGES | Steady changes become ordinary CUTR edits (a shot's look or patch, a colour region, a shot's Frame Control, a shot's source at a cut); anything that moves over time stays as an overlay named (MERGE REST). |
| SAVE RETURNED TREATMENT TO THE FRIDGE | The project is not touched; the patch is kept in The Fridge. |

Every choice is one undo step. Replace and overlay never change the arrangement underneath:
BENDR > Performances… lists them (on/off, amount, GO, → BENDR to send one back, REMOVE),
BENDR > Compare: Bypass Performances plays the original, and the timeline shows each one as a
bar under the ruler. Performances are saved in the project (format 3, see
[PROJECT-FORMAT.md](PROJECT-FORMAT.md)).

![BENDR > Performances…](images/bendr/performances.png)

![The returned grade playing over the passage, with its bar under the ruler](images/bendr/cutr-after-return.png)

## Updating BENDR

```bash
node scripts/update-bendr.mjs
```

```bash
npm run check
```

`update-bendr.mjs [ref]` clones BENDR at `ref` (default `main`) into a temporary folder, runs
BENDR's own build, checks that the rebuilt `index.html` and `bendr-interchange.mjs` are
byte-identical to the ones committed upstream at that commit, copies them and the licence into
`vendor/bendr/` unchanged, and records the exact commit and each file's SHA-256 in
`UPSTREAM.json`. `build-engine.mjs` refuses to run if either vendored file no longer matches. `npm run check` then rebuilds the engine
page and runs everything. If BENDR renamed something the bridge uses, the adapter test fails
with the list of missing globals: update `bridge.js` (the only file that knows BENDR's
internals) and the list at its top. New parameters appear automatically through
`params.generated.ts`.

## Standalone BENDR

CUTR's engine runs in its own iframe with an in-memory `localStorage`, so using CUTR never
alters a standalone BENDR's saved state, presets or settings. The changes this integration
needed were made in the BENDR repository itself, with the owner's approval, and are listed in
[BENDR-CHANGES-PROPOSED.md](BENDR-CHANGES-PROPOSED.md). BENDR owns the formats: its versioned
API (`BENDR_API`, the interchange module and the link protocol) is documented in BENDR's
`docs/API.md` and does not depend on CUTR, so other apps can use it the same way.
