# Browser requirements and known limitations

## Browser requirements

CUTR is built for **desktop Chrome or Edge** (current versions). It needs:

| Feature | For | Without it |
| --- | --- | --- |
| WebGL 2 | BENDR (every picture) | CUTR cannot run; it says so on start. |
| Web Audio | decoding, analysis, playback | CUTR cannot run. |
| IndexedDB | songs, media, autosave | Projects still work for the session but are not kept. |
| Web Workers | song analysis off the main thread | CUTR cannot run. |
| WebCodecs (`VideoEncoder`, `AudioEncoder`) | RENDER | Preview works; RENDER explains that this browser cannot export. |
| File System Access API (`showSaveFilePicker`) | streaming renders straight to disk | Renders are built in memory and downloaded at the end (fragmented MP4 above 400 MB to keep memory down). |

HELP > Browser Requirements… lists anything missing in the browser you are using. Firefox and
Safari may preview but may not export. Phones and tablets are not a target.

**Codecs.** CUTR asks the browser which encoders it has and picks the first that works at the
chosen size and rate: MP4 with H.264 (High profile, level from the frame size and rate) and
AAC, else WebM with VP9 or VP8 and Opus. Some Chromium builds (including the open-source
Chromium used for the automated tests here) have no H.264 or AAC encoder, so they produce WebM.
The RENDER dialog shows which plan it will use before you start.

## Known limitations

### Picture and determinism

- **Preview seeks are approximate for long feedback shots.** Rendering from a shot's onset is
  exact, and RENDER always does that. When the preview jumps into the middle of a shot it
  pre-rolls only a bounded stretch (OPTIONS > Seek Accuracy: 0.5, 1 or 4 seconds), so a seek
  deep into a long feedback or trail shot can look different from the render until playback
  passes the next shot onset. Playing from the start, or from a shot boundary, matches.
- **Preview may drop frames.** Playback keeps the audio clock as master and skips frames it
  cannot render in time (the monitor shows FPS and DROP). Lower the preview quality (the
  monitor's selector, 180 to 540 lines) on slower machines. Renders never drop frames.
- **CODEC MOSH is not frame-exact.** BENDR's codec mosh runs the picture through a real video
  encoder and decoder, asynchronously, a frame or two late. The director never uses it, but a
  BENDR patch applied to a shot can switch it on; such a shot can differ slightly between
  renders.
- **Frame ring length depends on resolution.** BENDR sizes its frame-history ring (used by
  delays, stutter and slit scans) from the raster size, so a time-displacement effect can reach
  a little further back at render resolution than in the preview.
- **BENDR shader date uniform.** GLSL sources in BENDR can read the wall-clock date; CUTR's
  director never writes such shaders, but a pasted one would not reproduce.
- **The picture check measures rendered frames.** Which shots it retakes can differ between
  graphics cards; the resulting takes are saved in the project, so a saved project reproduces.
- **Footage plays through the browser's decoder.** Exact frame positioning relies on video
  seeking; a file with sparse keyframes renders correctly but slowly. Variable-frame-rate phone
  footage is seeked by time, not by frame index.

### Audio and analysis

- Songs up to 30 minutes and 1 GB. The decoded audio is held in memory for playback and render.
- The soundtrack is the original audio, never processed. It is resampled only if the encoder
  needs a different sample rate (Opus is always 48 kHz), and trimmed for region renders.
- Section kinds are guesses with a confidence; below the threshold CUTR shows neutral letters
  (A, B, C) and the director treats them evenly. Correct them in the SONG window.
- Tempo changes are followed with BEATS timing (the tracked beats) rather than a tempo map with
  ramps. There is no tempo map editor beyond BPM, downbeat, nudge and timing mode.
- No online lyric transcription, by design. Lyrics are imported as plain text (spread across
  the sections) or as timestamped LRC.

### Not built yet

These are planned (Phases 2 to 3) and are not presented in the interface as working:

- Stems as analysis and modulation sources. The project format has a place for them; the
  interface does not offer them yet.
- Footage analysis (brightness, motion and cut detection inside imported clips) to guide the
  director. Footage is used, weighted, treated (in point, speed, reverse, freeze, loop) and
  framed (size, position, rotation), but not analysed.
- A separate crop rectangle for footage. Cropping is done by raising SIZE and moving X and Y.
- The director choosing looks from BENDR patches in the media pool. Patches can be applied to a
  shot by hand (BENDR > Apply Patch from Pool to Shot uses the first patch in the pool).
- Moving shots to a different place on the timeline (split, resize by dragging a cut,
  duplicate, delete, replace source, edit transition, lock, regenerate and undo all work).
- Editing titles by hand. Titles come from the lyrics, the song name or text items in the pool,
  and are regenerated with their scene.

### Storage

Everything lives in this browser's storage (IndexedDB): songs, media, autosaves and recent
projects. FILE > Storage… shows what is used and how much the browser allows. Clearing site
data removes it; save projects as `.cutr.zip` (FILE > Save Portable (.cutr.zip)…) to keep them elsewhere.
A `.cutr` file references media by content hash, so opening it in another browser asks you to
relink the files (MEDIA > Relink Missing…, SONG > Relink Song…).
