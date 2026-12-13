# CUTR

**LOAD SONG. PRESS DIRECT. GET A MUSIC VIDEO.**

CUTR is a generative music video director for the browser. Give it a song and it listens
(tempo, beats, bars, sections, energy, onsets), then directs a whole video for it: scenes for
the song's sections, shots cut to the grid, transitions, effects that move with the music,
titles from the lyrics. Every picture is made by **BENDR**, the real BENDR video processor,
running inside CUTR. Then you push it around: REDIRECT, MUTATE, REMIX, RETAKE, LOCK what you
like, edit shots by hand on the timeline, open any shot in BENDR itself, and RENDER the result
with the original soundtrack.

It is not a spectrum visualiser and not a conventional editor. It is a director with opinions
(twelve of them, as personalities) and fourteen controls for how far to trust them.

![CUTR with a directed video](docs/images/cutr.png)

**Live:** <https://clickysteve.github.io/cutr/> (GitHub Pages; the custom domain
cutr.allmyfriendsaresynths.com is not set up yet) · Part of the All My Friends Are Synths / Slop Factory family with ANVIL,
DOWNBEAT, The Breakery and BENDR.

## What it does

- **Works from audio alone.** With no footage CUTR uses BENDR's generators, patterns and
  typography. Drop in video, stills, GIFs or BENDR patches and the director mixes them in.
- **Listens properly.** Spectral features, onsets, tempo with octave candidates, beat tracking,
  downbeats, phrase-aware section boundaries and repetition groups, run in a worker. Section
  kinds (intro, verse, chorus, drop, breakdown, outro) are guessed with a confidence; anything
  unsure is a neutral A/B/C section. Experimental, ambient and arrhythmic music falls back to
  detected beats or free time, where cuts follow onsets and phrases instead of bars.
- **You can correct it.** BPM (typed or tapped), beats per bar, downbeat, a nudge in
  milliseconds, GRID / BEATS / FREE timing, section boundaries, splits, merges and kinds.
- **Directs at three levels.** Arrangement (one scene per section, recurring looks for
  repeated sections, the energy arc), editing (cut placement and shot lengths, transitions)
  and performance (automation lanes tying BENDR parameters to bass, kicks, hats, loudness,
  bars; events like bends, stutters, punches and flashes on the moments that earn them).
- **Controlled unpredictability.** Every choice comes from a seeded generator keyed by what is
  being decided, so the same song, settings, generator version and seed give the same video,
  and re-rolling one shot changes only that shot. Undo covers every command.
- **Checks its own picture.** After each command CUTR renders the new shots, looks at them,
  and retakes any that came out black, blown out, featureless or the same as the shot before.
- **Renders offline.** Every frame is rendered through BENDR in order (never screen-recorded),
  encoded with WebCodecs and muxed with the untouched original audio into MP4 (H.264 + AAC) or
  WebM (VP9/VP8 + Opus). 720p, 1080p or 4K; 24 to 60 fps; 16:9, 9:16, 1:1 or 4:3. Large files
  stream straight to disk.

## Using it

1. Drop a song (WAV, MP3, FLAC, AAC/M4A or OGG) anywhere on the window, or SONG > Load Song….
2. Optionally drop footage, stills, GIFs, BENDR patches, text or lyrics into the MEDIA window.
3. Choose a personality in the DIRECTOR window and set the controls, or don't.
4. Press **DIRECT** (or `D`). Press SPACE to watch.
5. Keep what you like (LOCK), change what you don't (RETAKE a shot, RESHOOT a scene, MUTATE,
   REMIX, MORE, LESS, EVOLVE, REDIRECT, SURPRISE ME), or edit on the timeline.
6. **RENDER…** in the status bar.

### Commands

| Command | Key | What it does |
| --- | --- | --- |
| DIRECT | D | Generate the whole video (or the selected region). |
| REDIRECT | | A new seed: a different video from the same settings. Locked work is kept. |
| MUTATE | M | Nudge the looks of the selection (or everything), keep the edit. |
| REMIX | | Re-cut the selection, keep its looks. |
| RETAKE | R | Re-roll the selected shots only. |
| RESHOOT | S | Re-roll the selected scenes. |
| LOCK | K | Protect the selection from every regeneration. |
| MORE / LESS | | Push a scene's intensity, cut rate and events up or down. |
| EVOLVE | | Rebuild so each scene grows out of the one before it. |
| SURPRISE ME | | A new personality, controls and seed. |

### Keys

SPACE play/pause · HOME to start · LEFT/RIGHT one frame · SHIFT+LEFT/RIGHT one beat ·
L loop region · D direct · M mutate · R retake · S reshoot · K lock · F fit timeline ·
+/- zoom · DELETE delete shot · ESC clear selection · CTRL/CMD+Z undo · CTRL/CMD+SHIFT+Z redo ·
CTRL/CMD+S save. Shortcuts never fire while you are typing in a field.

### Safety

**Reduced flashing is on by default**: flashes, strobes, inversions and very fast cuts are
limited to three a second. Turning it off, or pushing CUT RATE, CHAOS and INTENSITY together,
shows a warning. OPTIONS also has reduced motion for the interface.

## Documentation

| | |
| --- | --- |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | How CUTR is put together, and the Phase 0 assumptions. |
| [docs/BENDR-INTEGRATION.md](docs/BENDR-INTEGRATION.md) | How the real BENDR engine runs inside CUTR, determinism, updating BENDR. |
| [docs/DIRECTORS.md](docs/DIRECTORS.md) | The director, the fourteen controls and the twelve personalities. |
| [docs/PROJECT-FORMAT.md](docs/PROJECT-FORMAT.md) | `.cutr` and `.cutr.zip` files. |
| [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) | Development, build, tests and deployment. |
| [docs/LIMITATIONS.md](docs/LIMITATIONS.md) | Browser requirements and known limitations. |
| [THIRD-PARTY-LICENSES.md](THIRD-PARTY-LICENSES.md) | BENDR, Slop Factory Core, The Breakery, muxers, fonts. |

## Quick start for developers

```bash
npm install
```

```bash
npm run dev
```

Then open <http://localhost:5219>. `npm run check` runs the type check, unit tests, production
build and browser tests. See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## Licence

MIT. See [LICENSE](LICENSE). BENDR is included under its own MIT licence
([vendor/bendr/LICENSE](vendor/bendr/LICENSE)).
