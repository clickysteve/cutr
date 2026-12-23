# Changes to BENDR for CUTR (made)

This page first recorded two changes to standalone BENDR that would make SEND TO BENDR more
complete, as proposals only. With the owner's approval they have now been made in
<https://github.com/clickysteve/bendr> (branch `claude/cutr-interchange`, BENDR v39), along
with what a two-way workflow needed. CUTR pins the exact tested commit and verifies the vendored
files by SHA-256 (`vendor/bendr/UPSTREAM.json`).

BENDR owns every format involved. Its API, formats and compatibility guarantees are documented
in BENDR's own `docs/API.md`, which assumes no particular app on the other side.

## 1. Source changes in a performance take (was proposal 1)

**Before:** a take recorded controls, not sources, so a CUTR region with cuts played every
cut's controls over the first shot's source.

**Now:** take version 2. A keyframe may carry `src` (a channel's new source, by index into the
patch's `perfSources`) and `reset` (channels whose memory starts again), applied by BENDR's own
source loaders at the keyframe's exact time. The recorder writes them when a source changes
during recording. Version 1 takes have neither and play exactly as before.

## 2. A post-colour stage (was proposal 2)

**Before:** the Colour Lab and Frame Control were CUTR's alone, after BENDR's frame, so a patch
could not carry them.

**Now:** two master sections in BENDR. **GRADE** (corrections, colour damage, palette mapping,
restriction, dithering, hue cycling) and **FRAME GUARD** (FREE, PROTECTED, STRICT, per-feature
permissions, per-channel overrides, edge fill). Both are neutral by default, so older patches
look as they did, and both work with modulation, MIDI Learn, recording, snapshots, morphing and
offline render. RANDOMIZE ALL leaves GRADE alone; GRADE has its own randomise, bypass and
reset. CUTR's tests prove the mapping is exact (see
[BENDR-INTEGRATION.md](BENDR-INTEGRATION.md#cutrs-finishing-pass-and-bendr-grade--frame-guard)).

## 3. Also needed, and made

- **One serialiser for SAVE**, which fixed SAVE dropping MIDI mappings, audio taps, stems and
  processing resolution, with regression tests.
- **Performance editing**: take over one control while playing, overdub, release, clear or
  restore one lane, loop a passage, named marks.
- **A media bin** keyed by content hash (the same hash CUTR uses), with relink by content and a
  clear list of what a loaded patch is missing.
- **`BENDR_API`** (parameter discovery, capabilities, transport, takes, media, rendering) and
  the interchange module `bendr-interchange.mjs`, built from the same source BENDR runs.
- **The live link** (`bendr-link/1`), with strict origin, window and session checks, and a
  RETURN button.
- **Test-only CI** for BENDR, and stale files removed after checking nothing used them.
