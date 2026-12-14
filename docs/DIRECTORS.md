# The director

The director (`src/director/director.ts`) turns a song, a media pool, a personality and the
fourteen controls into a video: scenes, shots, transitions, automation, events and titles. It
never touches pixels. It writes a project, and BENDR renders the project.

## Three levels

| Level | What it decides |
| --- | --- |
| **Arrangement** | One scene per section. Each scene gets a *look family* (a set of BENDR ingredients and a hue) and a master treatment. Sections in the same repetition group (A, B, A, B) reuse and vary the same family, more or less according to VARIATION. The song's energy arc and RESTRAINT decide where the heaviest looks go. |
| **Editing** | Where the cuts land and how long shots are. On a tempo grid cuts fall on beats, bars and phrases (SYNC decides how strictly); in free time they follow onsets and phrases. Shot lengths shorten through builds and land on drops. Each cut gets a transition (cut, dissolve, wipe, slide, stretch, key, melt or blend) and a length in beats. |
| **Performance** | Automation lanes that tie BENDR parameters to the music (bass, mid, high, loudness, centroid, onsets, kicks, hats, beats, bars, LFOs, ramps) and events on the moments that earn them: BENDR bends, stutters, freezes, punches, shakes, flashes, strobes and inversions. |

A *look* is built from **ingredients** (`src/director/ingredients.ts`): small recipes over
BENDR's own parameters, such as FEEDBACK TUNNEL, WORN TAPE, BAD RECEPTION, SYNC LOSS, BLOCK
DECAY, PIXEL SORT, KALEIDOSCOPE, CONTOUR MAP, SCAN PROCESSOR, COLOUR WASH, EDGE TRACE, SLIT
SCAN, TIME DISPLACE and twenty more, plus a master **treatment** (CLEAN, CRT, FILM PRINT,
STUDIO MONITOR, LCD PANEL, WIDESCREEN). Ingredients carry tags (digital, feedback, motion,
colour, weight) that the controls push for or against, and clash lists so incompatible ones
are not stacked.

## Determinism

Every choice comes from `Rng.from(seed, GENERATOR_VERSION, <what is being decided>)`: the
section's start, the shot's start, its take number. So:

- the same song, sections, controls, personality, media, generator version and seed give the
  same video;
- RETAKE re-rolls one shot (its take number changes, nothing else does);
- RESHOOT re-rolls one scene; DIRECT with a region regenerates only that region;
- MUTATE, REMIX, EVOLVE and SURPRISE ME count their presses in the project, so each press is a
  new result and each result is reproducible;
- locked shots and scenes, and shots edited by hand, survive every regeneration.

`GENERATOR_VERSION` (in `src/project/schema.ts`) is bumped whenever the director's choices
change for the same inputs. Projects record the version that made them.

## The picture check

The director chooses looks without seeing them, and some combinations collapse on some sources:
a feedback loop that settles to black, a solarised wash that clips to white, a key that keys
everything out. After every command (except LOCK) CUTR renders the shots the command made, from
each shot's onset at a small raster (180 lines; it only looks at a 64 x 36 copy), measures two
frames of each (after the transition into it, early and later in the shot, and before the
transition into the next shot begins, so the next shot cannot vouch for this one) and retakes
the shots that are:

- **black**: mean luma under 3%, or 97% of pixels under 4%;
- **blown out**: mean luma over 93%, or 75% of pixels over 96%;
- **featureless**: luma standard deviation under 1.2% (one flat colour);
- **the same as the shot before**: a 16 x 9 colour thumbnail within 2% of the previous shot's,
  so the cut would not be seen.

A shot is only faulted when every probe of it is faulty, so a flash, a strobe or a deliberate
drop to black inside a shot is left alone. It runs up to three rounds. Locked and hand-edited
shots are reported, never changed. The retakes become part of the command's undo step. The check
stops as soon as you play, render or edit; DIRECT > Check Picture runs it by hand (on the
selected shots, or all of them), and DIRECT > Check Picture After Each Command turns the
automatic run off. Because it measures rendered frames, which retakes it makes can differ
between graphics cards; the takes are saved in the project, so a saved project always plays
back the same.

## The fourteen controls

They are inputs to generation, not live effect knobs: change them and press DIRECT (the button
pulses when the settings have changed since the last generation). Double-click or right-click a
control's label to put it back to the personality's value.

| Control | Low | High |
| --- | --- | --- |
| CUT RATE | shots held for phrases | cuts on beats and half-beats |
| INTENSITY | light processing | heavy feedback, distortion, processing |
| CHAOS | regular, on the grid | uneven lengths, off-grid cuts, parameter jumps |
| SYNC | drifts free of the grid | cuts and movement locked to beats and onsets |
| CONTINUITY | channel hopping | consecutive shots share sources and looks |
| VARIATION | every chorus looks the same | each repeat reinvented |
| MOTION | still frames | zooms, drifts, rotation, source speed |
| FEEDBACK | no recursion | tunnels, trails, recursion |
| DECAY | reactions snap back | trails and smears that linger |
| DIGITAL | analogue tape and broadcast faults | digital glitch, blocks, sorting |
| COLOUR | monochrome | saturated, shifting colour |
| RESTRAINT | effects everywhere | big looks saved for drops and choruses |
| DYNAMICS | the same all the way through | quiet sections calm, loud sections wild |
| SURPRISE | the personality's habits | wildcard shots and rare looks |

## Personalities

A personality is data, not code (`src/director/personalities.ts`): preferred ingredients and
treatments, sources, patterns, generator shapes, waves and colour modes, transitions and their
lengths, wipe patterns, events and bends, hue range, shot lengths in beats, how often titles
appear, which musical features drive automation, and default control positions. DIRECT >
Personalities… saves, edits (as JSON), exports, imports and deletes your own; they are kept in
the browser and inside projects that use them. Loading validates every field and falls back to
a built-in base for anything missing.

The first three are the most developed and are listed first.

| Personality | Character |
| --- | --- |
| **PUBLIC ACCESS** | Late-night cable access. Wipes and box transitions, worn tape, bad reception, captions, test patterns between segments. Earnest, wobbly, warm. |
| **FEEDBACK LOOP** | Camera pointed at its own monitor. Tunnels, trails and recursion that bloom on the downbeat and breathe with the bass. Long dissolves. |
| **MACHINE MUSIC** | Clinical, quantised, digital. Scanned grids and cells, block artefacts and sorted pixels, hard cuts on sixteenths that lock to every hit. |
| VIDEO NASTY | Third-generation horror rental. Crushed blacks, red casts, negatives on the hits, tracking that gives out when the music does. |
| TEST CARD | Broadcast engineering. Bars, tones, grids and oscillator patterns cut exactly on the grid, with clean faults and measured restraint. |
| DEAD CHANNEL | Between stations. Snow, rolling sync, negative flashes, the picture barely holding. |
| RAVE TAPE | Bootleg rave VHS. Kaleidoscopes, plasma and colour wash, strobing on the drops. |
| ART SCHOOL | Gallery video piece. Contours, edge traces, halftones and scan lines; long considered shots; fragments of text. |
| MEMORY LOSS | Home movies left in the sun. Warm monochrome, smears and trails, slow dissolves. |
| SLOW CINEMA | Patience. Phrase-length shots, slow drifts, widescreen grain. |
| DATA ROT | Corrupted files. Blocks, sorted rows, slit scans and time displacement; cuts that land a little wrong on purpose. |
| CLEAN CUT | A straight edit. Footage or simple generators cut on the bar, light grading. |

### Writing one

Start from DIRECT > Personalities… > Save As New, then Edit. A personality file is JSON; any
field you leave out comes from `base` (a built-in id). For example:

```json
{
  "name": "NIGHT BUS",
  "base": "memory-loss",
  "blurb": "Sodium light through a wet window.",
  "controls": { "cutRate": 0.3, "colour": 0.7, "decay": 0.8 },
  "ingredients": { "trails": 3, "wash": 2, "glow": 1.5, "drift": 1 },
  "transitions": { "mix": 3, "melt": 1, "cut": 0.5 },
  "hue": [0.08, 0.15],
  "shotBeats": [8, 16]
}
```

## Director Rules

DIRECT > Director Rules… sets what the director may use, in 26 families (feedback, re-entry,
synthesis, colour damage, analogue, digital, VHS, CRT, geometry, scan, kaleido, mirror, sort,
datamosh, compression, text, freeze, strobe, noise, grain, blur, RGB separation, posterise,
signal loss, mixing, transitions). Each family is OFF, LOW, NORMAL or HIGH, with a ceiling on
the intensity of its parameters. ADVANCED switches individual ingredients off.

- **ALL ON, ALL OFF, INVERT, RESET, RANDOMISE**, and saved rule sets (SAVE, LOAD, DUPLICATE,
  DELETE). Eleven presets: ANYTHING GOES, CLEAN FRAME, ANALOGUE ONLY, DIGITAL ONLY, COLOUR
  ONLY, FEEDBACK ONLY, NO CRT, NO GEOMETRY, NO GLITCH, MINIMAL and SYNTH ONLY.
- **USE FOR FUTURE GENERATION** (default): DIRECT and every other generator only use what the
  rules allow. **APPLY TO EXISTING ARRANGEMENT**: the rules are also laid over what is already
  there, at evaluation time, without changing the generated shots; switching it off gives the
  arrangement back.
- When the rules allow nothing at all for a shot, it falls back cleanly to its source with no
  effects rather than failing.

Rules are stored in the project (`controls.rules`, see [PROJECT-FORMAT.md](PROJECT-FORMAT.md)).

## Rerolls: one domain at a time

DIRECT > COLOUR REROLL, FX REROLL, CUT REROLL and SOURCE REROLL (also on the timeline's
right-click menu and in the DIRECTOR window) each change one part of the video and leave the
rest exactly as it was:

| Reroll | Changes | Keeps |
| --- | --- | --- |
| COLOUR | Hue and saturation in the looks and the synth sources' own colour, plus a generated colour treatment per shot. A treatment you made yourself is never replaced. | Cuts, sources, effects, automation, transitions. |
| FX | The effect looks and their automation (colour parameters and colour automation stay). | Cuts, sources, colour, transitions. |
| CUT | Where the cuts fall, inside each affected scene; the same looks are dealt out again in order. | The looks and sources themselves. |
| SOURCE | Which source each shot plays (a different one each time). | Looks, cuts, colour, transitions. |

The scope is the selection (shots, scenes or a region), or everything when nothing is
selected. Locked scenes and shots, hand-edited shots and held shots are skipped. Each reroll is
one undo step. Each domain has its own counter (`controls.seeds`), so rerolling FX never moves
the colour stream; with the generator version they make every reroll repeatable.

## Breeding

DIRECT > Breed… takes two parents (shots on the timeline or items in The Fridge), a BALANCE
between them, a MUTATION amount and five categories (SOURCE, FX, COLOUR, MOTION, TRANSITION;
an unticked category comes from parent A). BREED shows a rendered offspring; AGAIN tries the
next seed; STORE keeps it in the Fridge; APPLY puts it on the selected shot as one undo step.
The same parents, settings and seed always give the same child, the parents are never changed,
and the child obeys the Director Rules and is framed by Frame Control like everything else.

## Holding a shot

DIRECT > Hold… (or right-click a shot) carries one shot's idea across 1, 2, 4, 8 or 16 bars, to
the end of the section, to the end of the song, over a region, or for a number of seconds. The
behaviour is CONTINUE (the shot just keeps going), LOOP (its first stretch repeats), EVOLVE
(it keeps drifting) or FIXED LOOK (no automation). When footage runs out it loops, ping-pongs,
holds its last frame or moves on to another clip. Holds sit over the arrangement (the shots
underneath are kept), show as bars on the timeline, are protected from rerolls by default, and
DIRECT > Release Hold gives back exactly what was there.

## Ingredients from The Fridge

INGREDIENT in The Fridge copies an item's look into the project as a director ingredient with
a weight. DIRECT then bases some scene looks on it (more often the heavier the weights). The
project keeps its own copy, so it never depends on the Fridge.

## Reduced flashing

On by default, per project. The director limits hard cuts, flashes, strobes and inversions to
three a second (`MAX_FLASHES_PER_SECOND`), and the status line warns when the controls make
rapid flashing likely, more strongly when reduced flashing is off.
