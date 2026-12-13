# Project files

The authoritative definition is `src/project/schema.ts`; this page explains it.

## `.cutr`: the project

A UTF-8 JSON document:

```json
{
  "format": "cutr",
  "version": 1,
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
  "notes": { }
}
```

| Field | Meaning |
| --- | --- |
| `format`, `version` | Always `"cutr"` and the format version (1). A newer version than this CUTR knows is refused with a message, never guessed at. |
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
| localStorage | Window positions (`cutr.workspace.v1`), preferences (`cutr.prefs`), saved personalities (`cutr.personalities`); palettes are kept by Core's palette library. |

The same file imported twice is stored once. A project opened where its media is missing marks
the items missing and offers to relink: a relinked file is accepted if its hash matches, and
with a confirmation if it does not.

## Compatibility

New optional fields may appear within version 1; older CUTRs ignore them and fill missing ones
with defaults. A change that older readers would misread bumps `version`.
