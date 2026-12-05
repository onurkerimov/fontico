# Handoff: font-morph point matching (stroke ends, the lowercase a, open cases)

Written 2026-12-05. Engine: `packages/font-morph/src`. All links point at the dev
server (`pnpm dev`, port 5174 in these links; the root script runs `apps/main`).

## State of the repo

- Committed: the lowercase-a work (task 1) and the first junction pairing for
  crossing strokes.
- Working tree, **not committed**: the stroke graph in `stroke-match.js`, the
  cut-lip fix in `skeleton-corners.js` (`cutAtJunction`, `loopOpeningAnchors`)
  and two tests in `test/stroke-match.test.js`; see "Design: stroke
  correspondence first". Tests pass (123/123).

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
grids. Before this work it grew by scaling or swelled out of the wrong place.

The 0% / 100% masters are faithful (they overlay the fonts' own glyphs
exactly); these are morph-path failures.

| Pair | Link | Problem (before the fix) | Cause found |
|---|---|---|---|
| Momo Trust Sans → Brawler | http://localhost:5174/?a=momo-trust-sans:o&b=brawler&text=a&mix=76 | Arch grows as a thin flap / flat plate at the stem top, 50–75% | The tail lands only on the stem's flat top edge: both sides of the arch start on one line, so it starts at zero thickness |
| Fredoka → Noto Serif Khmer | http://localhost:5174/?a=fredoka:o&b=noto-serif-khmer&text=a&mix=69 (also mix=100) | Arch stays a tiny hook until late, then appears quickly | Same as above: length grows linearly but thickness with it, so area grows ~quadratically |
| Noto Sans Lepcha → Cormorant Upright | http://localhost:5174/?a=noto-sans-lepcha:o&b=cormorant-upright&text=ay&mix=0 | Double → single: a dark blob / flag on the stem top at 38–88% | Cormorant's a is one closed loop plus a foot; its stem top is a corner of the loop, not a centre-line end. The arch's root is matched to Cormorant's foot branch, the tail-at-end rule never fires, the stroke mapping folds and is set aside for the corner-only one |
| Denk One → Unna | http://localhost:5174/?a=denk-one:o&b=unna&text=Sphinx+of+black+quartz%2C+judge+my+vow&mix=50 | Keep clean (it was fixed) | |

Also test: fredoka → inter, fredoka → merriweather, roboto → fredoka,
cormorant-upright → roboto, and at least one geometric or italic single-storey a.

### What was done (uncommitted, `stroke-match.js`, `tailAnchors`)

One rule: **a tail that goes on past the end of a stroke lands on that stroke's
top, not on its end face.**

1. *Sides on sides.* The two sides of the arch where it leaves the stem land
   on the stem's two sides, equally far down (up to two stroke half-widths,
   `reachDown` / `common`, and no further than the stem runs free). The stem
   top itself is then the arch at its shortest, already as thick as the stroke.
2. *End on end.* The arch's end maps to the stem's end landmark by landmark
   (`pairLandmarks`, shared with `endAnchors`; `tailEndStation` finds the
   arch's last plain station), so a terminal starts as a small copy of itself.
3. *Turned-back parts are squeezed.* Where the arch heads more than 120° away
   from the way the stem runs into its end, that part starts as a tiny copy of
   itself in one point of the stem's end (the landmark or corner it turns
   towards, `squeeze`). Laid along the end it would have to turn over while
   growing, which a linear blend can only do by folding.
4. *The stroke that is there.* When the stroke the root was matched to stops
   at a junction within 2.5 r (Cormorant's stem runs on round the counter, the
   root gets matched to the foot), the root is re-picked on the stroke the
   tail actually grows from (`nearestSample`).
5. *A corner can be the end.* A sharp convex corner ahead of the root (aside
   ≤ 2 r, ahead ≤ 6 r) stands in for a centre-line end the stroke doesn't have
   (`cornerEnd`: the stem top of a one-loop a).
6. *Crotch on crotch.* If the arch's side leaves the glyph in a concave corner
   (within 3 r outside the root station) and the stem side it lands on ends in
   a concave corner too (within 1 r of where the walk down stopped), the two
   corners pair and the tied stretch is extended to them. Without it the two
   crotches sat a stroke width away from the tied points and passed each
   other as a kink (Lepcha → Cormorant at 40–50%). Among the 33 pairs checked
   it changes only the a of Lepcha → Cormorant and Cormorant → Roboto.

Checked: tests 123/123; artifact sweep 365 → 361 folds (grid4 `a` 4 fold cells
→ 0, nothing worse); all pairs of the table above plus fredoka → inter /
merriweather, roboto → fredoka, cormorant-upright → roboto, mona-sans →
rokkitt, poppins ↔ libre-baskerville, 4-font grid poppins / libre-baskerville
/ fredoka / inter; Denk One → Unna byte-identical. Outside the a, the only
outlines that changed against HEAD in the regression set are the `4` of
share-tech → scheherazade-new, smooch-sans → bree-serif, athiti → quando and
the `&` of cormorant-upright → roboto (all the same or better).

Regression test: `a stroke going on past the end of a stem grows out of the
stem top at full thickness` in `test/stroke-match.test.js` (a square stem with
an arm going on from its top; fails on HEAD, where every tail anchor lands on
the flat top and the arm is 30 units thick at 25% instead of 90 of 120). The
squeeze, the root re-pick, the corner end and the crotch rule have no
synthetic test; they are covered by the font pairs above only.

### Still open for the a

- **Squeezed terminals are tiny early on** (Momo → Brawler at 10–20%;
  Cormorant → Roboto at 10%, where the copy also shows a hairline bow-tie):
  the turned-back part is a uniformly scaled copy, so at 15% it is 15% of its
  size while the rest of the arch is already at stroke thickness. This is the
  two-master limit, not a matching error: a linear blend between "one point"
  and "a terminal facing the other way" passes through small copies, and
  anything that starts it larger has to rotate it, which folds. Needs
  intermediate masters (or the arch cut into pieces that travel).
- A square hook (an arm that turns down again, all right angles) still folds
  at 25% as a synthetic shape: no end rule fires for it and it falls back to
  the plain tip anchor. No real font case found.
- The 4-font grid noto-sans-lepcha / cormorant-upright / fredoka / roboto has
  2 fold cells of 81 on the a (same before and after the crotch rule).

Known limit: with two linear masters the arch mid-morph is a shorter, tighter
copy of itself; the tip does not travel along the final path. That would need
intermediate masters (or cutting the arch into pieces).

## Strokes that cross mid-morph (y, g): junctions paired stroke by stroke

Cases (both uncommitted work, `stroke-match.js`):

- http://localhost:5174/?a=lexend-giga&b=aref-ruqaa&text=y&mix=49
- http://localhost:5174/?a=huninn&b=trirong&text=g&mix=36

Root cause, the same in both: **strokes were only paired by place**, sample by
sample (`coverRuns`: the nearest centre-line sample of the other glyph that
runs roughly the same way). Nothing said "this stroke is that stroke", and
for strokes that are not round a counter the place pairing made no outline
anchors at all (`sideAnchors` only fires round paired counters), so the
outline between stroke ends was mapped by the corner matching, corner to
nearest corner.

- **y** (Lexend Giga: a v with a straight tail; Aref Ruqaa: a cup into a stem
  with a hooked tail). Same three strokes at one junction in both, but the
  left arm leaves it another way, so the crotch between the arms is in the
  middle of one glyph and at the stem of the other. The corner matching tied
  Lexend's crotch to the *bottom of Aref's cup* and Aref's crotch to a point
  up Lexend's right arm: the two arms swept through each other.
- **g** (Huninn one-storey, Trirong two-storey). The place pairing had it
  right both ways (tail ↔ lower loop, bowl ↔ bowl), but `junctionAnchors`
  (the rule for a neck that leaves its bowl elsewhere) was vetoed by
  `matchBranches`, which pairs centre-line branches greedily by position and
  had paired Huninn's tail with half of Trirong's bowl. Without those
  anchors the stem's right side was mapped onto the notch at the far side of
  Trirong's bowl.

What was done (one rule: **a junction both glyphs have is tied stroke to
stroke**):

1. `pairStrokes`: which stroke is which. The place pairing votes with the
   length of its matched stretches in both directions; two strokes that are
   each other's first choice are a pair (and which end is which comes from
   the same votes).
2. `pairedJunctions`: a junction of one glyph and one of the other where the
   same strokes meet, stroke for stroke, in the same order round it (a turn,
   never a mirror image; a closed stroke is taken whichever way round keeps
   the order). One stroke left over on each side goes with the other, unless
   it retracts (a tail), both are stubs shorter than `TAIL_MINIMUM`, or
   `matchBranches` pairs either of them with something else.
3. `crotchAnchors`: at such a junction, if one of its strokes leaves it more
   than 45° another way in the two glyphs (measured over `DEPARTURE`, in the
   common frame), the outline between each two neighbouring strokes is tied:
   the one inward corner there to the one inward corner there (strong), or,
   where there is no such corner on both sides, the sides of the two strokes
   just clear of the junction. Junctions whose strokes lie on each other
   keep the corner matching as it was.
4. `junctionAnchors` takes its graph veto from `matchBranches` *corrected by
   `pairStrokes`* (the place pairing's mutual first choices win).

Results: both reported glyphs are free of crossings in both directions and
in the 4-font grid lexend-giga / aref-ruqaa / huninn / trirong (fold cells y
16 → 0, g 27 → 0). Also fixed by the same rule: y of noto-sans-lepcha →
cormorant-upright, cormorant-upright → roboto, smooch-sans → bree-serif,
kodchasan → crete-round; g of sansita → sorts-mill-goudy. Other outlines
that changed in the regression set (m, n, r, u, 3 in a few pairs) look the
same. Every a is byte-identical. Artifact sweep unchanged (361 folds).

Test: `strokes that meet at a junction in both glyphs are tied stroke to
stroke, crotch to crotch` (fails before the change).

The vote-based `pairStrokes` / `pairedJunctions` described above have since
been replaced by the stroke graph (next section); the crotch rule itself
stays.

## Design: stroke correspondence first (the stroke graph)

Before this, which stroke is which was read off a point-level pairing
(`coverRuns`: every centre-line sample takes the nearest sample of the other
glyph; `pairStrokes` then counted votes). It depended on which glyph came
first, and a stroke could be laid on three different strokes piece by piece.
Now the strokes are paired first, and everything else follows from that.

**Graph model** (`strokeGraph`). One graph per glyph: the strokes (the
branches of the centre line) are the edges; junctions and free ends are the
nodes. A junction is the cluster of branch ends that meet in one place, with
its ends in order of the angle they leave by. Each stroke is described in
its own glyph's box (the glyph's own frame, not the placement of one glyph
over the other, so the description of a glyph never depends on its partner):
eight points along it, its length, its weight relative to the glyph's usual
stroke, and what each end is (free or a junction).

**Pairing** (`matchStrokeGraphs`): the assignment of strokes to strokes that
costs least, found by exhaustive search with pruning (glyph graphs have a
handful of edges; a budget caps pathological ones).

- A pair costs: how far apart the two strokes lie (mean distance between
  their points; beyond `FAR` of the box it counts three times), half of how
  differently they are shaped (the same after moving one onto the other),
  `DIRECTION` × how far their end-to-end directions differ (scaled down for
  strokes that curl), `LENGTH` × the difference of their lengths,
  `END_MISMATCH` for an end that is free in one glyph and a junction in the
  other, and a little for a different weight. Both orientations are tried;
  the pairing says which end is which.
- **A stroke that runs through a junction.** One stroke of one glyph may be
  two of the other that meet at a junction, taken as one (the two bowls of a
  "3" with a spur between them against a "3" drawn in one stroke), for
  `THROUGH` extra. Both parts must be strokes in their own right
  (`TAIL_MINIMUM`), the junction they run through goes to no junction, and
  nothing else with a counterpart ends at it (what leaves a stroke on its way
  is a spur or a tail of that stroke).
- A stroke without a partner costs `UNPAIRED.base + UNPAIRED.length × its
  length`: a long stroke wants a partner badly, a spur hardly.
- Hard rules: strokes that meet at a junction go to strokes that meet at
  *one* junction (junction to junction, one to one), and in the **same order
  round it** — a turn of it, never its mirror image. Two ends closer than
  `ORDER_SLACK` (35°) may stand in either order (a tail that leaves its bowl
  along the bowl's own side has no order worth the name).
- The cost and the rules are symmetric, so A → B pairs the same strokes as
  B → A.

**Counters.** Strokes round paired counters are not assigned one by one: a
bowl is one closed stroke in one glyph and two or three arcs between
junctions in another. They stay with the counter pairing (laid on each other
by angle round the counter, as before). They do take part in the order round
a junction, each as "the way round counter N it leaves by".

**Tails, spurs, serifs.** A stroke the pairing leaves without a partner is a
stroke only one glyph has: `tailsOf` decides as before whether it retracts
(a tail) or is short enough to be left to the corner matching and the end
model. A serif spur usually pairs with the serif spur in the same place, or
stays alone at little cost; the direction term keeps a spur from pairing with
a stroke stub that happens to sit there (the top of a stem above a junction
against a serif leaving sideways). A spur whose partner is a real stroke is
a stroke: the crossbar of a "t" whose stem stops at it is the crossbar, not
the slab its stem ends in (`endAnchors`).

**What follows from the pairing.**

- *Place pairing* (`coverRuns`): a stroke with a counterpart is laid on that
  stroke (or the two it is in the other glyph) and no other; only strokes without one may lie on any stroke (that
  is how a tail finds the stroke it grows from).
- *Stroke ends* (`endAnchors`): a spur the pairing gives a real stroke for a
  partner is a stroke, and the stroke it leaves does not end there. So the
  top of a stem that goes on through its crossbar is never paired with "the
  slab" a stem that stops at its crossbar ends in.
- *Junctions* (`crotchAnchors`): the paired junctions come straight from the
  graph, with which stroke end is which. A junction is tied when every
  stroke at it has its counterpart at the other.
- *Necks* (`junctionAnchors`): vetoed only when the graph pairs either
  stroke with another.

**Replaced:** `pairStrokes` (votes), `pairedJunctions` and its elimination
rule, the `matchBranches` vetoes inside `stroke-match.js`, the "two stubs"
rule. **Kept:** the stroke-end model, tails and the squeeze, the crotch
rules, counter pairing by angle, and `coverRuns` as the registration along a
pair (no longer as the judge of which stroke is which).

### Outcome (working tree, not committed)

Switched over: `strokeGraph`, `strokeUnit`, `strokePairCost`, `sameOrder`,
`matchStrokeGraphs` in `stroke-match.js`; `matchStrokes` returns the pairing
as `match.graph` (`pairs`, `partners`, `junctions`).

| Case | Before | After |
|---|---|---|
| Synthetic vee ↔ cup y | junction tied one way only | same pairing and the same anchors both ways |
| Lexend Giga ↔ Aref Ruqaa y, Huninn ↔ Trirong g, Sansita → Sorts Mill Goudy g | clean (junction rule) | same |
| y of Lepcha → Cormorant, Cormorant → Roboto, Smooch → Bree, Kodchasan → Crete | clean | same |
| Noto Sans Old North Arabian ↔ Prata t | crossbar doubled from 13% to 88% | clean both ways, as at d475c50 |
| Miranda Sans ↔ Caladea g | lower loop a solid blob from 13% to 88% | loop unrolls cleanly both ways |
| Afacad Flux → Noto Serif Kannada 4 | bar splits off and doubles | one bar (the stem top shows through as a small tab) |
| Public Sans → Scope One G | 7 of 19 steps cross | 0 |
| every a of the regression set | | byte-identical |

Tests 123/123. Artifact sweep: 358 folds (361 before), 1729 flagged cells
(1732); no glyph has more folds; three glyphs are slightly worse on other
counts (grid2 `m` seams 11 → 14, pair2 `$` seams 0 → 1, pair2 `*` outside
6 → 7). Regression set (41 pairs × 64 glyphs): 564 → 549 steps with a
crossing; the only glyph with more is the 4 above (2 → 5 steps, the tab).

**The t** (root cause): Prata's stem stops at its crossbar, so the end model
saw the crossbar as the slab the stem ends in, and paired "that end" with
the top of Noto's stem, which goes on through its bar. Noto's own bar was
then left with nothing and a second bar grew. Now the graph pairs bar with
bar; a spur whose partner is a real stroke is a stroke, and the stem does
not end there.

**The Miranda g** (root cause, `skeleton-corners.js`): since d3ec40e the cut
that opens the lower loop is moved along the loop to the junction with the
link (`cutAtJunction`), so that the whole loop unrolls into the tail. But
`loopOpeningAnchors` still chose which lip of the cut is the stroke's end by
comparing the outline's heading at the cut with the heading of the other
glyph's tail tip, and after the move the loop has turned a quarter away from
that: it took the wrong lip, the tail's tip was tied to the start of the
loop, and the whole counter was squeezed onto the tip. The moved cut now
carries the heading of the stroke where it is (`op.heading`). d3ec40e's own
test still passes.

Tests added: `the stroke pairing does not depend on which glyph comes first`
and `strokes keep their order round a junction` (an invariant check: it does
not fail if the order rule is taken out, because no synthetic shape was
found where the cheapest pairing is a mirrored one).

Still open:

- **`matchBranches` is still used outside `stroke-match.js`**: the corner
  matching's cost (`featureCost`, `alignContours`), `unmatchedStrokeEnds`
  (which strokes may retract) and the overlay in `index.js`. Feeding them the
  graph needs the graph built before `alignContours` runs (or moved into its
  own module, which `skeleton-corners.js` can import).
- **The 45° applicability test of the crotch rule is still there.** Tying
  every paired junction was measured again with the graph: the regression set
  gets better (549 → 541 steps with a crossing), but the sweep gets worse
  (359 folds, grid2 `K` gains one; seams of `k` 1 → 9 in grid1 and 19 → 36 in
  grid2, 1333 → 1356 in all). The anchors just clear of a junction disturb
  joins the corner matching already has right; that is what has to be solved
  before the threshold can go.
- **One-to-two only.** A stroke can be two strokes of the other glyph, not
  three or more (Playfair's "&" is one stroke where Inter's is five), and a
  counter cut open is still planned before the graph, not by it.
- The cost weights (`UNPAIRED`, `DIRECTION`, `LENGTH`, `FAR`, `THROUGH`,
  `END_MISMATCH`) were set on about a dozen glyphs. Two of them sit close to
  a decision: the short arm of Cormorant's y against a long one, and the two
  bowls of a "3" taken as one.
- The cost is measured in each glyph's own box. Two glyphs whose strokes sit
  in very different places of their boxes pair worse than they would after a
  fit; a symmetric fit would be the fix.
- No synthetic test for the Miranda g (checked on the font pair only).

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
  365 at HEAD, 361 with the uncommitted a work. The excess is in the 4-font grid merge only: grid1 `&` (fold cells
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
