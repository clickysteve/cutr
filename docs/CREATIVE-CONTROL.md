# Creative control

How to use the controls added in format 2. Each one is in the menus (and most are on the
timeline's right-click menu), so none needs a shortcut. All of them are undoable, and none of
them rewrites what the director generated: they sit over it until you change it on purpose.

| Feature | Where |
| --- | --- |
| Frame Control | VIEW > Frame Control |
| Colour Lab | COLOUR > Colour Lab… (or VIEW > Colour Lab) |
| Colour personalities | COLOUR > Colour Personalities… (the Colour Lab's LOOKS tab) |
| Palette from Image | COLOUR > Palette from Image… (the PALETTE tab) |
| Colour Choreography | COLOUR > Colour Choreography… (the LANE tab) |
| Colour Reroll, Bypass Colour Processing | COLOUR menu |
| The Fridge | VIEW > The Fridge; BENDR > Grab Patch / Shot / Region / Loop / Still, Store Look; `G` |
| Send to BENDR, and back | BENDR > Send to BENDR…, Open in BENDR (Live Link)…, Export BENDR Patch…, Return from BENDR File…, Performances…; TO BENDR… in The Fridge |
| Director Rules | DIRECT > Director Rules… (or VIEW > Director Rules) |
| Rerolls | DIRECT > COLOUR / FX / CUT / SOURCE REROLL; the DIRECTOR window's REROLL row |
| Breed | DIRECT > Breed… (or VIEW > Breed); BREED AS A / B in The Fridge |
| Hold | DIRECT > Hold…, Release Hold; right-click a shot |

## Frame Control

Some of BENDR's effects move the edge of the picture: CRT curvature, rounded corners, bezels,
perspective, rotation, zooming out, letterboxing, vignettes and so on, twenty features in all.
Frame Control decides which of them may.

- **FREE**: everything allowed, as CUTR always did. Projects made before format 2 open as FREE,
  so they look exactly as they did.
- **PROTECTED** (new projects): the outer frame stays filled; effects inside the picture are
  untouched. Each feature has its own switch to let it back in.
- **STRICT**: nothing may touch the frame.
- **EDGE FILL**: what fills the raster when an allowed transform uncovers it: BLACK, OVERSCAN
  (zoom in just enough), MIRROR, WRAP or CLAMP.

The scope selector sets it for the whole project, the selected scene or the selected shot
(INHERIT removes an override). RESET goes back to the defaults; BYPASS turns Frame Control off
and is saved with the project; COMPARE shows the picture without it while it is on (it is not
saved). Frame Control
is applied last, after every effect and colour, and is the same in the preview, stills and
exports.

## Colour Lab

A window with five tabs. The header on each tab chooses the **scope** (MASTER, SCENE, SHOT,
REGION) and has APPLY, RESET, BYPASS, COMPARE, RANDOM, MUTATE, STORE and RECALL, an AMOUNT
slider and a swatch.

- **CORRECT**: saturation 0 to 2.5 (0 is monochrome), hue rotate, contrast, brightness, gamma,
  exposure, black and white levels, red, green and blue gains, warmth, tint and vibrance.
- **DAMAGE**: rainbow map, luma to hue, false colour, gradient map, contour colour, RGB
  separation, chroma bleed, smearing, colour feedback, quantisation, posterise, solarise,
  negative, threshold, channel swap, channel isolation, hue cycling, palette restriction and
  dithering.
- **LOOKS**: fifteen colour personalities (ACID BATH, PHOTOCOPIER, DEAD VHS, INFRARED,
  TECHNICOLOR, CHEAP FILM, NEGATIVE, PHOSPHOR, ULTRAVIOLET, BUBBLEGUM, TOXIC, 8 BIT, XEROX PUNK,
  PETROL, BRUTALIST) and your own: SAVE AS, RENAME, DUPLICATE, DELETE, IMPORT and EXPORT
  (`.cutr-colours.json`).
- **PALETTE** and **LANE**: below.

Scopes stack: master, then scene, region and shot. Every slider drag is one undo step. BYPASS
COLOUR PROCESSING in the COLOUR menu turns the whole layer off.

## Palette from Image

Drop a picture on the PALETTE tab (or CHOOSE…). It is decoded and analysed in this browser and
never uploaded. Choose the size (2, 3, 4, 5, 8, 16 or 32), the character (DOMINANT, VIBRANT,
MUTED, BALANCED) and whether to include or ignore black, white and transparency. Then edit:
click the picture to sample a colour, LOCK colours and EXTRACT again around them, move, add,
edit or remove chips, and shift the palette's saturation and brightness.

APPLY PALETTE puts it on the picture at the current scope:

| Method | What it does |
| --- | --- |
| GUIDE | Pulls each colour's hue towards the nearest palette colour, keeping its light. |
| MAP | Maps dark to light onto the palette as a gradient (SMOOTH 0 gives hard bands). |
| RESTRICT | Every pixel becomes its nearest palette colour. |
| DITHER | RESTRICT with ordered dithering (Bayer 2, 4, 8 or noise). |
| TINT | Tints the picture with the palette's average colour. |

Save palettes in the project (each scene can have its own through the SCENE scope) or in your
own library, and import or export them. These picture palettes are separate from the interface
palettes in OPTIONS.

## Colour Choreography

The LANE tab drives the timeline's COLOUR lane. Pick a template and press APPLY:

| Template | Movement |
| --- | --- |
| BLOOM | Grey at the start, full colour by the end. |
| CHORUS COLOUR | Muted verses, vivid choruses and drops. |
| DRAIN | Colour drains away to monochrome. |
| SPECTRUM | The hue travels round the wheel with the bars. |
| SECTION PALETTES | Each kind of section gets its own personality, recalled when it returns. |
| BASS COLOUR | The bass swells saturation and light. |
| CHROMATIC DRIFT | A slow hue drift with a little colour separation. |

Then adjust STRENGTH, SPEED, SMOOTHING, HUE CYCLE, what it REACTS TO (bass, mids, highs,
level, onsets, kick, drums, vocals) and how much, and the SYNC of new keys (FREE, BEAT, BAR,
SECTION). Add keys at the playhead from the current look or a personality, switch a key
between SMOOTH and STEP, go to it, delete it, or clear the lane. Changes are smoothed (never
under a quarter second with reduced flashing on), so the lane cannot flash, and it is
computed from the song, not the clock, so it renders the same every time.

## The Fridge

A store of things worth keeping, outside every project.

- **GRAB**: SHOT (the selected shot, with its colour and framing; `G`), REGION, LOOP (the region
  or one bar), PATCH (BENDR's whole state at the playhead), STILL (a PNG at output size), and
  STORE LOOK (the look without its source). Each gets a thumbnail rendered by BENDR.
- **Find**: search names and tags, filter by kind or favourites, GRID or LIST.
- **Use**: APPLY (to the selected shot, one undo step), or drag a card onto a timeline shot;
  MUTATE (a new nudged copy), BREED AS A / B, TO BENDR…, INGREDIENT (the director uses its
  look), PERSONALITY… (a director personality from your favourites).
- **Keep tidy**: FAVOURITE, RENAME…, DUPLICATE, DELETE… (asks first), tags, RELINK… for
  footage that has gone missing.
- **Move**: EXPORT… and EXPORT ALL… write a `.cutr-fridge.zip` with the media; IMPORT… (or drop
  the zip on the window) adds its items with new ids, so nothing is overwritten.

Projects copy what they take from the Fridge, so deleting a Fridge item never breaks a project
and deleting a project never touches the Fridge.

## Send to BENDR

BENDR > Send to BENDR… chooses OPEN IN BENDR (LIVE LINK), CURRENT LOOK (a patch), SHOT or
REGION (a patch with a recorded performance), RENDERED CLIP (with the song if ticked), STILL or
PACKAGE (a zip of the patch, media, thumbnail and notes). For a performance the dialog shows,
area by area, what is carried exactly and what is only approximate; the Colour Lab travels as
BENDR GRADE and Frame Control as BENDR FRAME GUARD. Patches are loaded into a hidden BENDR and
checked before they are saved. Open a file in standalone BENDR with its LOAD, and press PLAY in
its performance section for a performance; with the live link BENDR opens with it loaded.

Edits come back with RETURN in BENDR (or BENDR > Return from BENDR File…): replace the passage,
lay it over as a performance you can switch off, merge the compatible changes into the shots,
or keep it in The Fridge. BENDR > Performances… and Compare: Bypass Performances manage what
came back. See [BENDR-INTEGRATION.md](BENDR-INTEGRATION.md#send-to-bendr).

## Director Rules, rerolls, Breed and Hold

See [DIRECTORS.md](DIRECTORS.md#director-rules).
