# Project files

The authoritative definition is `src/project/schema.ts`; this page explains it.

## `.cutr`: the project

A UTF-8 JSON document:

```json
{
  "format": "cutr",
  "version": 2,
  "generator": 1,
  "id": "…",
  "name": "UNTITLED",
  "created": "2026-12-13T10:00:00.000Z",
  "modified": "2026-12-13T10:20:00.000Z",
  "song": { "mediaId": "…", "name": "song.wav", "hash": "<sha-256>", "duration": 212.4, "sampleRate": 44100, "channels": 2, "bytes": 37460044 },
  "tempo": { "mode": "grid", "bpm": 120, "offset": 0.48, "beatsPerBar": 4 },
  "sections": [ { "id": "…", "start": 0, "end": 16.5, "label": "INTRO", "kind": "intro", "group": "A", "confidence": 0.7, "energy": 0.3 } ],
  "media": [ ],
  "director": { "personality": "public-access", "controls": { "cutRate": 0.4, "…": 0.5 }, "seed": 4711, "reducedFlashing": true, "useMedia": true, "generation": 0 },
  "scenes": [ ],
  "titles": [ ],
  "markers": [ ],
  "lyrics": [ ],
  "stems": [ ],
  "output": { "aspect": "16:9", "height": 720, "fps": 30, "quality": 0.7, "previewHeight": 360 },
  "personalities": [ ],
  "notes": { },
  "controls": { "frame": { "mode": "protected", "allow": { }, "edgeFill": "overscan" }, "colour": { "master": null, "…": "…" }, "rules": { }, "holds": [ ], "seeds": { }, "…": "…" }
}
```

| Field | Meaning |
| --- | --- |
| `format`, `version` | Always `"cutr"` and the format version (2). A newer version than this CUTR knows is refused with a message, never guessed at. Version 1 files open as described under [Version 2](#version-2-creative-controls). |
| `generator` | The director version that made the scenes. Regenerating with a newer CUTR may give a different arrangement for the same seed. |
| `song` | The master audio, by content hash (SHA-256 of the file). The bytes are not in the project. |
| `tempo` | The edited tempo map: `mode` `grid` (BPM + `offset`, the first downbeat), `detected` (`beats`, tracked beat times, and `downbeat`) or `free`. |
| `sections` | The edited structure. `kind` is a guess (`intro`, `verse`, `chorus`, `drop`, `build`, `breakdown`, `bridge`, `instrumental`, `outro`) or `section` when unsure; `group` is the repetition letter. |
| `media` | The pool: each item's kind (`video`, `image`, `patch`, `text`, `audio`), name, content hash (`hashMode` `full`, or `sampled` for files over 64 MB: size plus three 2 MB slices), size, type, duration and dimensions, its treatment (in, out, loop, speed, reverse, freeze, weight, favourite, excluded) and its framing (`scale`, 1 fits the frame; `x` and `y` as fractions of the frame, plus is right and up; `rotation` in degrees, plus is anticlockwise; `crop` is reserved and unused). Patch items carry the BENDR patch; text items their words. |
| `director` | Personality id, the fourteen controls (0..1), seed, reduced flashing, whether to use media, and a counter of MUTATE / REMIX / EVOLVE / SURPRISE presses. |
| `scenes` | One per section. Each has a look family, a master treatment, a MORE/LESS `adjust`, a take counter, a lock, its `shots` and its `events`. |
| `titles` | Typography: a BENDR text page, its effect parameters, the master mixer settings that lay it over the picture, level and fade, a lock, and where it came from. |
| `markers`, `lyrics` | Timeline markers; lyric lines with optional times. |
| `stems` | Reserved for stems (not used by this version). |
| `output` | Render settings and the preview raster height. |
| `personalities` | Custom personalities the project uses, so it opens elsewhere with the same director. |
| `notes` | CUTR-only notes about imported BENDR patches, by media id. |
| `controls` | The creative controls (version 2): Frame Control, the Colour Lab, palettes, Director Rules, holds, reroll seeds and director ingredients. See below. |

### A shot

```json
{
  "id": "s8502",
  "start": 8.502, "end": 12.502,
  "take": 0, "locked": false, "edited": false,
  "source": { "kind": "synth", "shape": 7, "wave": 0, "col": 4, "gen": { "genFreqX": 0.33 } },
  "look": { "ingredients": ["vhs", "wash"], "params": { "tracking": 0.4 }, "master": {}, "globals": {} },
  "transition": { "kind": "wipe", "duration": 0.5, "mixMode": 1, "mixBlend": 0, "mixKey": 0, "wipeInv": false, "meltMode": 0, "params": {}, "curve": 0.2 },
  "automation": [ { "id": "…", "target": "ch.fbZoom", "source": "bass", "amount": 0.2, "attack": 0.01, "release": 0.25, "rate": 1, "curve": 1, "enabled": true } ],
  "clock": 0
}
```

`source.kind` is one of `pattern`, `synth`, `media` (with in point, speed, reverse, freeze),
`text`, `feed` or `glsl`. Look and automation parameters are BENDR's own parameter ids
(`src/bendr/params.generated.ts`); anything not listed is at BENDR's default. Automation adds
`amount` times the shaped musical source to the look's value. A shot edited in BENDR carries
`patch`: a BENDR patch file object (`{"app": "bendr", "v": 5, ...}`), unchanged from BENDR's
own format, with `cutrChannel` naming the channel that holds the shot; CUTR-only information
(timing, transition, automation, events) stays outside it.

## Version 2: creative controls

`controls` holds everything the creative-control update added. It is an **override layer**:
the director's `scenes` and `shots` stay exactly as generated, and `controls` is applied on top
of them by one function (`applyControls` in `src/control/apply.ts`, called from
`evaluate()`), the same way for the preview, scrubbing, thumbnails, stills, renders, The Fridge
and BENDR exports. Removing an override gives back what was generated. The authoritative
definition is `src/control/types.ts`.

| Field | Meaning |
| --- | --- |
| `frame` | Global Frame Control: `mode` (`free`, `protected`, `strict`), `allow` (per-feature switches such as `crtCurvature`, `frameRotation`, `vignette`, `letterbox`; a switch that is absent follows the mode), `edgeFill` (`black`, `overscan`, `mirror`, `wrap`, `clamp`). |
| `frameScenes`, `frameShots` | Overrides by scene id and shot id (any of `mode`, `allow`, `edgeFill`). The most specific wins. |
| `frameBypass` | Frame Control off for comparison (the project is otherwise unchanged). |
| `colour.master`, `colour.scenes`, `colour.shots`, `colour.regions` | Colour treatments at each scope. A treatment has `correct` (saturation 0..2.5, hue, contrast, brightness, gamma, exposure, black and white levels, RGB gains, warmth, tint, vibrance), `damage` (the COLOUR DAMAGE group), optional `palette` (colours, `method` `guide`/`map`/`restrict`/`dither`/`tint`, `strength`, `dither`, `smooth`), the `personality` it came from and an overall `amount`. Scopes stack master, scene, region, shot. |
| `colour.lane` | The COLOUR automation lane: `enabled`, `template`, `keys` (each a time, a treatment or a personality id, and `smooth` or `step`), `strength`, `speed`, `smoothing` in seconds, `sync`, `hueCycle`, `reactive` (an audio source or `none`) and `reactiveAmount`. |
| `colour.bypass` | The whole colour layer off (BYPASS COLOUR PROCESSING). |
| `palettes` | Palettes saved in the project (from images or made by hand). These are picture palettes, separate from the interface palettes in Core's library. |
| `rules` | Director Rules: a `name`, a `level` per family (`off`, `low`, `normal`, `high`), a `max` ceiling per family, and `ingredientsOff`. |
| `rulesGenerate` | Whether DIRECT and the other generators obey the rules (default true). |
| `rulesExisting` | Whether the rules are also laid over the existing arrangement (non-destructive: switching it off gives the arrangement back). |
| `holds` | Held shots: `shotId`, `start`, `end`, `behaviour` (`continue`, `loop`, `evolve`, `fixed`), `runout` (`loop`, `pingpong`, `last`, `other`), `protect`. |
| `seeds` | Reroll counters per domain (`colour`, `fx`, `cut`, `source`, `breed`). Each reroll draws from a generator keyed by the project seed, `generator`, the domain, the shot and this counter. |
| `fridgeRefs` | Ids of Fridge items applied to this project, for information only. The project holds its own copy of everything it uses and never needs the Fridge. |
| `ingredients` | Fridge looks given to the director as ingredients, each with a `weight`. Copied into the project. |

### Opening older files

A version 1 project has no `controls`. It opens with Frame Control **FREE** and nothing else
(no colour, no rules, no holds), so it looks exactly as it did, and it is saved as version 2. A
new project starts with Frame Control **PROTECTED**. Unknown or out-of-range values inside
`controls` are dropped or clamped when the file is read, never guessed at.

## The Fridge (not part of any project)

The Fridge lives in the browser, outside every project: IndexedDB `cutr-fridge` holds the
items (`item:<id>`, JSON) and `cutr-fridge-media` holds stills and copied footage by content
hash. Deleting or replacing a project never touches it. EXPORT writes a portable
`.cutr-fridge.zip`:

| File | Contents |
| --- | --- |
| `fridge.json` | `{"format": "cutr-fridge", "version": 1, "items": [...]}`: each item's kind (`shot`, `region`, `loop`, `patch`, `still`, `look`, `bred`), name, tags, favourite, origin, shots, BENDR patch, colour treatment, frame settings, thumbnail and media list. |
| `stills/<id>.png` | Grabbed stills. |
| `media/<hash>` | Footage the items use (files over 256 MB are referenced by hash, not copied; RELINK finds them). |

IMPORT gives every item a new id, so importing the same file twice never overwrites anything.

## `.cutr.zip`: the portable project

A Slop Factory Core bundle containing the project JSON, the song and every media file. Stored
files are named `<role>|<id>|<original name>` (`song|…` or `media|…`) so each can be matched
back to the project whatever its hash mode. FILE > Save Portable (.cutr.zip)… writes one;
opening one restores the song and media into this browser's storage.

## Where things are kept in the browser

| Store | Contents |
| --- | --- |
| IndexedDB `cutr-songs` | Songs (Core's sample store), by SHA-256. |
| IndexedDB `cutr-media` | Footage, stills, patches and text as Blobs, by content hash. |
| IndexedDB `cutr` (key-value) | The autosave, recent projects, and the analysis cache (`analysis:<version>:<beats per bar>:<song hash>`). |
| IndexedDB `cutr-fridge`, `cutr-fridge-media` | The Fridge (see above). |
| localStorage | Window positions (`cutr.workspace.v1`), preferences (`cutr.prefs`), saved personalities (`cutr.personalities`), colour personalities (`cutr.colourPersonalities`), the picture-palette library (`cutr.palettes`), the Colour Lab STORE slot (`cutr.colourStore`) and saved rule sets (`cutr.rules`); interface palettes are kept by Core's palette library. |

The same file imported twice is stored once. A project opened where its media is missing marks
the items missing and offers to relink: a relinked file is accepted if its hash matches, and
with a confirmation if it does not.

## Compatibility

New optional fields may appear within a version; older CUTRs ignore them and fill missing ones
with defaults. A change that older readers would misread bumps `version` (version 2 added
`controls`: a version 1 CUTR refuses a version 2 file rather than showing it without its
colour and framing).
