# Proposed changes to standalone BENDR (not made)

The creative-control update needed **no** change to the BENDR repository: SEND TO BENDR writes
BENDR's existing patch and performance format, and the browser tests load the output in the
unmodified vendored BENDR. The items below would make the handoff more complete. They are
proposals only, recorded so they can be approved or rejected; nothing here has been changed in
<https://github.com/clickysteve/bendr>.

## 1. Source changes in a performance take

**Today:** `perfRec` records `perfFlat()`, which covers channel and master parameters, bends
and mixer globals, but not which source each channel plays. A CUTR region with cuts therefore
plays back in BENDR with every cut's controls but the first shot's source.

**Proposal:** allow an optional `src` entry in a take keyframe (`{t, v, src: {A: <source>}}`)
that `updatePerf` applies with BENDR's existing source loaders, and that the recorder writes
when a source changes during recording. Old takes have no `src` and play as before.

## 2. A post-colour stage

**Today:** CUTR's Colour Lab and Frame Control run as a pass after BENDR's frame, so a patch
cannot carry them (the SEND dialog says so, and RENDERED CLIP bakes them in).

**Proposal:** an optional, off-by-default `post` block in the patch format, read by BENDR as
a final colour stage, so a CUTR look could travel as a patch with its grade.

Either change would be made in the BENDR repository by its owner, or with their approval.
