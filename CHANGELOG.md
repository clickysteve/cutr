# Changelog

## Unreleased

### Added

- **Send to BENDR > SCENE AS PATCH** (the default choice) and **SAVE AS PATCH…** in the SHOT
  window: one shot, on its own on BENDR's channel A, as a patch BENDR's LOAD opens. A shot with
  footage is saved as a `.zip` with the file beside the patch.

### Changed

- EDIT IN BENDR loads the shot without the events or title that overlap its start, and now
  brings shader and feed sources across too (`src/bendr/shotPatch.ts`, shared with SCENE AS
  PATCH). CLEAR HAND EDITS in the SHOT window is now labelled CLEAR EDITS.

## 0.2.0: Creative control (project format 2)

Makes the parts of a generated video independently controllable, keeps happy accidents, and
makes every creative decision reversible. See [docs/CREATIVE-CONTROL.md](docs/CREATIVE-CONTROL.md).

### Added

- **Frame Control**: FREE, PROTECTED and STRICT modes, twenty per-feature switches and five
  edge fills (BLACK, OVERSCAN, MIRROR, WRAP, CLAMP), for the project, a scene or a shot, with
  RESET, BYPASS and COMPARE. Applied last, identically in the preview, stills and exports.
- **Colour Lab**: a resizable window with correction (saturation 0 to 2.5 and twelve more
  controls), COLOUR DAMAGE (nineteen effects), MASTER, SCENE, SHOT and REGION scopes, APPLY,
  RESET, BYPASS, COMPARE, RANDOM, MUTATE, STORE and RECALL. Runs as a finishing pass after
  BENDR's frame.
- **Colour personalities**: fifteen built in, plus your own with save, rename, duplicate,
  delete, import and export.
- **Palette from Image**: local OKLab extraction of 2 to 32 colours (DOMINANT, VIBRANT, MUTED,
  BALANCED) in a worker, palette editing with locks and re-extraction, and five ways to apply it
  (GUIDE, MAP, RESTRICT, DITHER, TINT). Project and personal palette libraries.
- **Colour Choreography**: a COLOUR lane on the timeline with keys, seven templates (BLOOM,
  CHORUS COLOUR, DRAIN, SPECTRUM, SECTION PALETTES, BASS COLOUR, CHROMATIC DRIFT), audio
  reaction, sync and smoothing that rules out flashing.
- **The Fridge**: grab shots, regions, loops, BENDR patches, stills and looks (`G` grabs the
  shot) with thumbnails rendered by BENDR; tags, favourites, search, grid and list, drag to the
  timeline, apply, mutate, breed, director ingredients, personalities from favourites, relink,
  and portable `.cutr-fridge.zip` export and import. Kept in IndexedDB with content-addressed
  media, independent of projects.
- **Send to BENDR**: the current look as a BENDR patch, a shot or region as a BENDR performance
  in BENDR's own take format, a rendered clip with or without the song, a still, or a package.
  Every patch is verified by loading it into BENDR before saving; the dialog lists what BENDR
  cannot reproduce.
- **Director Rules**: 26 families at OFF, LOW, NORMAL or HIGH with ceilings, ALL ON, ALL OFF,
  INVERT, RESET, RANDOMISE, saved rule sets, an ADVANCED per-ingredient view and eleven
  presets; for future generation and, reversibly, for the existing arrangement.
- **Rerolls**: COLOUR, FX, CUT and SOURCE REROLL, each changing one domain of the selection,
  respecting locks, hand edits and holds, one undo step each, with a seed counter per domain.
- **Breed**: two parents, BALANCE, MUTATION and five categories; rendered offspring preview;
  BREED, AGAIN, STORE and APPLY. Deterministic; the parents are never changed.
- **Hold**: carry a shot for 1 to 16 bars, to the end of the section or song, over a region or
  for a number of seconds, as CONTINUE, LOOP, EVOLVE or FIXED LOOK, with a choice of what
  happens when footage runs out. Shown on the timeline; RELEASE gives back what was there.
- Menus: DIRECT (Director Rules…, the rerolls, Breed…, Hold…, Release Hold), BENDR (Edit
  Current Shot…, the grabs, Send to BENDR…, Export BENDR Patch…), a new COLOUR menu, and VIEW
  entries for the new windows. A right-click menu on the timeline for shots, scenes, regions
  and empty time. Fridge cards can be dragged onto timeline shots.
- Documentation: [docs/CREATIVE-CONTROL.md](docs/CREATIVE-CONTROL.md),
  [docs/BENDR-CHANGES-PROPOSED.md](docs/BENDR-CHANGES-PROPOSED.md) and this changelog.

### Changed

- Project format version 2 adds `controls` (see [docs/PROJECT-FORMAT.md](docs/PROJECT-FORMAT.md)).
  Version 1 projects open with Frame Control FREE and nothing else, so they look exactly as they
  did, and are saved as version 2. New projects start PROTECTED.
- The BENDR bridge offers `setFinish` (the finishing pass) and `perfFlat` (BENDR's performance
  state). Standalone BENDR and Slop Factory Core are unchanged.
- The exporter can leave the soundtrack out (for clips sent to BENDR).

### Tests

- Unit tests for the new controls round-trip and the version 1 to 2 migration.
- Browser tests on the real app and real BENDR: every new window opens from the menus; each
  reroll changes only its domain, respects locks and is one undo step; holds play the held shot
  and release cleanly; a Fridge grab has a real rendered thumbnail, applies, exports, imports
  and outlives the project; a performance exported for BENDR loads and plays in the vendored
  standalone `bendr.html`; breeding is deterministic and leaves the parents alone; a palette
  from a dropped image restricts the rendered picture to its colours; BLOOM opens colour up
  over the song without jumps; and an exported MP4 and a still are monochrome when the Colour
  Lab says saturation 0, decoded with ffmpeg.

## 0.1.0

The first release: song analysis, the director and its twelve personalities, the timeline,
BENDR running inside CUTR, the picture check, offline export, and GitHub Pages deployment.
