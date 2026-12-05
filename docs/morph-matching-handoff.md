# Handoff: font-morph point matching (stroke ends, the lowercase a, open cases)

Written 2026-12-05. Engine: `packages/font-morph/src`. All links point at the dev
server (`pnpm dev`, port 5174 in these links; the root script runs `apps/main`).

## State of the repo

- `main` is 2 commits ahead of `origin/main` (not pushed, not deployed):
  - `d475c50` fix: zero-length curves no longer stand in for the next curve
  - `d2731d9` feat: one stroke-end model instead of serif gates
- Staged but **not committed** (in `stroke-match.js` and `skeleton-corners.js`):
  - the `t` fix (a spur that carries on in the stroke's own direction, within
    45°, is the stroke continuing past a crossing, not a serif; `spursAt`)
  - a first "tail lands on the stroke's end" rule in `tailAnchors` (the a; only
    partly works, see below)
  - pinch anchors tolerance tightened from 3% to 0.4% of the glyph size
  Tests pass (122/122) with these.
- Unapplied experiment for the a: `/tmp/fm-b/tail-sides-experiment.patch`
  (92 lines, `tailAnchors` only). `/tmp` may be cleared by a reboot; copy it
  somewhere if you want to keep it.

Production (`https://fontico.keri.mov`) has neither of the two local commits.

## How the engine pairs two glyphs (short map)

- `index.js`: parses, flattens and unions contours (paper.js), analyses both
  glyphs, picks a mapping per contour (`buildPointInterpolator`, with
  `keepClearOfCounters` as a counter-crossing guard), builds masters. The app
  calls `buildGlyph` → `buildGlyphMasters` (2 fonts) / `buildGlyphMastersGrid`
  (3+ fonts). Synthetic slants (`:o` slots, `slantFont`) are matched upright and
  re-sheared afterwards (`shearOf` / `uprightFont` / `reslant`).
- `skeleton-corners.js`: centre line (`buildSkeleton`, `pruneGraph`), corner
  features, `matchFeatures` (now restricted to the stretches between strong
  anchors: `sameStretch`), `alignContours`, `pinchAnchors`, loop cutting for
  g / e / a counters (`planStructure`, `planUnmatchedHole`, `cutAtJunction`,
  `openLoop`, `cutContour`), `mergeCurveAlignments`.
- `stroke-match.js`: stroke pairing (`matchStrokes`), outline anchors:
  `sideAnchors`, `junctionAnchors`, `tailAnchors` (strokes with no partner grow
  or retract along their own length), `endAnchors` (the stroke-end model).
- `contour-join.js`: letters drawn in separate pieces (join reach 12%).

**The stroke-end model** (`endAnchors`, replaced the old `capAnchors` and its
gates): an end is the outline past the stroke's last plain station (where both
sides still run alongside the centre line at the stroke's width). Ends beyond
the same matched stretch pair. Each end has five landmarks (L / R where the
outline leaves the sides, TL / TR the supports in the diagonal direction, M
where the axis exits), mapped landmark to landmark, so a serif grows out of a
plain end as a small copy of itself in any stroke direction. Remaining
constants: `END_GAP` 0.006, `ALONGSIDE` 25°, `DEPARTURE` 0.12, `TAIL_MINIMUM`.

## Open task 1: the lowercase a (single-storey ↔ double-storey)

Goal (from the user): when one font has a single-storey a (an o with a stem on
its right) and the other a double-storey a (bowl below, an arch curling over
from the stem on top), the arch must **grow out of the stem top along its own
length**, like a plant or a snake (analogy only, no organic animation): at full
stroke thickness from the start, evenly over the morph (about half grown at
50%), with no flap, plate, blob or fold, in both directions and in 3/4-font
grids. It currently grows by scaling or swells out of the wrong place.

The 0% / 100% masters are faithful (they overlay the fonts' own glyphs
exactly); these are morph-path failures.

| Pair | Link | Problem | Cause found |
|---|---|---|---|
| Momo Trust Sans → Brawler | http://localhost:5174/?a=momo-trust-sans:o&b=brawler&text=a&mix=76 | Arch grows as a thin flap / flat plate at the stem top, 50–75% | The tail lands only on the stem's flat top edge: both sides of the arch start on one line, so it starts at zero thickness |
| Fredoka → Noto Serif Khmer | http://localhost:5174/?a=fredoka:o&b=noto-serif-khmer&text=a&mix=69 (also mix=100) | Arch stays a tiny hook until late, then appears quickly | Same as above: length grows linearly but thickness with it, so area grows ~quadratically |
| Noto Sans Lepcha → Cormorant Upright | http://localhost:5174/?a=noto-sans-lepcha:o&b=cormorant-upright&text=ay&mix=0 | Double → single: a dark blob / flag on the stem top at 38–88% | Cormorant's a is one closed loop plus a foot; its stem top is a corner of the loop, not a centre-line end. The arch's root is matched to Cormorant's foot branch, the tail-at-end rule never fires, the stroke mapping folds and is set aside for the corner-only one |
| Denk One → Unna | http://localhost:5174/?a=denk-one:o&b=unna&text=Sphinx+of+black+quartz%2C+judge+my+vow&mix=50 | Keep clean (it was fixed) | |

Also test: fredoka → inter, fredoka → merriweather, roboto → fredoka,
cormorant-upright → roboto, and at least one geometric or italic single-storey a.

What works (from the experiment patch): lay the arch's **tip on the stem's end**
and its **two sides on the stem's two sides a stroke width or two down from the
end, proportionally along the arch**. The arch then starts short but already
thick. On Fredoka → Khmer that gives even, thick growth (a small nick at 30%).
Still broken with it:
- Momo → Brawler: a white notch / fold near the top at 30–50% (suspected:
  Brawler's arch tip has its own terminal corners forced onto the middle of
  Momo's flat top; not confirmed).
- Lepcha → Cormorant: unchanged (needs the arch's root paired to the stem,
  not the foot; the experiment's "corner as end" part, treating a sharp convex
  corner ahead of the root as the stroke's end, makes Cormorant → Roboto land
  right but adds a fold sliver at 15–30%).

Known limit: with two linear masters the arch mid-morph is a shorter, tighter
copy of itself; the tip does not travel along the final path. That would need
intermediate masters (or cutting the arch into pieces).

## Open task 2: g crossing its counter

- Actor (slanted) → Libre Caslon Display:
  http://localhost:5174/?a=actor:o&b=libre-caslon-display&text=Sphinx+of+black+quartz%2C+judge+my+vow&mix=68
  The outline crosses the g's counter mid-morph.
- Cause: on the outer contour only 2 of ~20 counter-side anchors survive the
  merge (corner anchors are never displaced by ordinary stroke anchors), so the
  corner-only mapping wins; `keepClearOfCounters` can't help because its only
  alternative is the same crippled stroke mapping. Making side anchors fixed
  like the ends stopped the crossing but folded the lower loop (not cut open for
  this pair). Needs both: side anchors fixed and the loop-cut plan covering this
  pair.

## Open task 3: z bottom bar tilt

- Monomaniac One (slanted) → Slabo 27px:
  http://localhost:5174/?a=monomaniac-one:o&b=slabo-27px&text=Sphinx+of+black+quartz%2C+judge+my+vow&mix=93
- Much better than before, but no end anchors fire (Monomaniac's bars are too
  short and heavy to have a plain station). Slabo's serif inner corner pairs
  with a twin corner at Monomaniac's crotch, so the bottom bar's upper edge
  tilts slightly mid-morph.

## Open task 4: folds

- Artifact sweep fold count: 360 before the stroke-end model, 376 after it,
  365 now. The excess is in the 4-font grid merge only: grid1 `&` (fold cells
  42 → 63, but the worst fold area fell from 7860 to 776) and grid2 `6`
  (27 → 35). The same glyphs as two-font pairs don't fold more. Skipping pinch
  anchors at loop-cut seams made it worse (424).

## Regression set (must stay clean)

Fixed cases (check across mix values, not only the linked one):

- f — http://localhost:5174/?a=share-tech:o&b=scheherazade-new&text=Sphinx+of+black+quartz%2C+judge+my+vow&mix=100
- K and k — http://localhost:5174/?a=afacad-flux&b=noto-serif-kannada&mix=100 (K; use text=k for the k)
- l — http://localhost:5174/?a=public-sans:o&b=scope-one&text=Sphinx+of+black+quartz%2C+judge+my+vow&mix=66
- g — http://localhost:5174/?a=monomaniac-one:o&b=merriweather&text=Sphinx+of+black+quartz%2C+judge+my+vow&mix=0
- u, m, r — http://localhost:5174/?a=smooch-sans:o&b=bree-serif&text=Sphinx+of+black+quartz%2C+judge+my+vow&mix=12 (and mix=83)
- x — http://localhost:5174/?a=mona-sans:o&b=rokkitt&text=Sphinx+of+black+quartz%2C+judge+my+vow&mix=100
- x — http://localhost:5174/?a=noto-sans-oriya:o&b=judson&text=Sphinx+of+black+quartz%2C+judge+my+vow&mix=52
- x — http://localhost:5174/?a=amiko:o&b=gloock&text=Sphinx+of+black+quartz%2C+judge+my+vow&mix=45
- a — http://localhost:5174/?a=denk-one:o&b=unna&text=Sphinx+of+black+quartz%2C+judge+my+vow&mix=58
- t — http://localhost:5174/?a=aldrich:o&b=ruwudu&text=Sphinx+of+black+quartz%2C+judge+my+vow&mix=53
- t — http://localhost:5174/?a=noto-sans-vai:o&b=libertinus-serif&text=Sphinx+of+black+quartz%2C+judge+my+vow&mix=58
- r — http://localhost:5174/?a=stack-sans-headline:o&b=playfair&text=Sphinx+of+black+quartz%2C+judge+my+vow&mix=100
- p — http://localhost:5174/?a=bricolage-grotesque:o&b=manuale&text=p&mix=90
- k — http://localhost:5174/?a=afacad-flux&b=noto-serif-kannada&text=k&mix=50
- e (counter opening) — http://localhost:5174/?a=lexend&b=mate-sc&mix=64
- g pairs — http://localhost:5174/?a=noto-sans-oriya&b=noto-serif-sc&text=Gregorian&mix=65 ,
  http://localhost:5174/?a=noto-sans-inscriptional-parthian&b=gulzar&text=Gregorian&mix=74 ,
  http://localhost:5174/?a=hind-mysuru&b=libre-caslon-text&text=Gregorian&mix=85 (smoothness)
- K (two-piece join) — http://localhost:5174/?a=athiti&b=quando&mix=71 ,
  http://localhost:5174/?a=sansita&b=sorts-mill-goudy&mix=50
- serifs from round ends — http://localhost:5174/?a=kodchasan&b=crete-round&text=iKr&mix=50
- standard sans → serif: inter → playfair-display, roboto → merriweather

Known weak spots, not fixed: Athiti → Quando K bar thins into a strand with a
tooth at ~71% (http://localhost:5174/?a=athiti&b=quando&mix=71); R ↔ r against
small caps leaves a slit at the stem top (lexend → mate-sc, text=r); the two
marks of `"` collapse into one in sansita → sorts-mill-goudy.

## Tools

All in `packages/font-morph/scripts` (read their header comments):

- `render-sheet.mjs --ids a,b --chars ... --steps 9 --out DIR` — blend sheet
  through the app path (`--at N` one big frame with outline; `--src DIR`
  renders with another engine copy, for before / after).
- `match-debug.mjs --ids a,b --chars ... --out DIR` — numbered point-to-point
  map of both glyphs as the app builds them, stroke ends listed on stdout.
- `stroke-debug.mjs --ids a,b --char c --out file.png` — centre lines, stroke
  parts, anchors, morph at 25/50/75 (text path).
- `detect-artifacts.mjs --out report.json [--compare before.json]` — artifact
  sweep over 7 standard 2- and 4-font jobs (fold / outside / seam / stray /
  jump per glyph). About 2.5 minutes.
- `dump-outlines.mjs` — outline hashes per glyph (byte-level change check).

Font specs as the app's slots write them: `id`, `id:400` (pins wght — the app
instances variable fonts at wght 400, which can differ a lot from the file's
default, e.g. Playfair), `id:i`, `id:o` (synthetic slant). Fonts are read from
`~/.cache/fontico-fonts/<id>.ttf`; download missing ones from
`https://raw.githubusercontent.com/google/fonts/main/ofl/<dir>/<file>` (list a
family's files with `gh api repos/google/fonts/contents/ofl/<dir>`; take the
Regular, not the first file alphabetically).

Before / after baseline:

```sh
rm -rf /tmp/fm-base && mkdir -p /tmp/fm-base \
  && git archive HEAD packages/font-morph | tar -x -C /tmp/fm-base \
  && ln -s "$PWD/packages/font-morph/node_modules" /tmp/fm-base/packages/font-morph/node_modules
```

(HEAD excludes the staged changes; snapshot the working tree instead if you
want them in the baseline.)

## How to verify (lessons from this round)

- Check every case **across the whole morph** (e.g. 0, 15, 30, 50, 70, 85, 100)
  and in the app itself, not just one frame or one pair.
- Check the 0% / 100% masters against the fonts' own glyphs before blaming the
  morph (overlay the master on the glyph's own path).
- Tests (`node --test test/*.test.js` in `packages/font-morph`) and the
  artifact sweep: no more folds than the baseline.
- Prefer one coherent rule over per-pair gates; the user asked explicitly for
  no ad-hoc solutions (letter-specific techniques like the g / a / e ones are
  fine on top of a correct foundation).
- The dev server hot-reloads the working tree: experiment in a copy (`/tmp`) so
  half-done changes don't show up.
