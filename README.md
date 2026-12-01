# Fontico

Fontico is a browser-first font interpolation playground built with Vite, React, TypeScript, and pnpm.

Users can choose two Google Fonts, enter text, and move a slider to preview a visual SVG path interpolation between the two text outlines. Text 2 is optional; when it is empty, it falls back to Text 1. The original text remains visible on the left and right for comparison.

Custom font uploads are still available for local TTF, OTF, and WOFF files.

Text morphing is handled per drawable character. Fontico lays out each side's effective text in its selected font, preserves spaces through font advances, normalizes each full text block into the preview canvas, and morphs corresponding character outlines by index. If one side has extra drawable characters, those characters morph from or into a tiny ghost glyph at the matching position.

The preview also has display-only controls for text size and the ghost outlines. Scaling is applied as an SVG transform after morph geometry is computed, so changing the preview size or hiding outlines does not rebuild font paths.

## Morph Modes

- **Union contours**: default mode. Touching or overlapping outer contours are boolean-unioned before morphing, while contained counters are preserved as holes. This helps when a glyph is encoded as several subpaths in one font and fewer subpaths in another.
- **Raw paths**: sends the extracted glyph paths directly to the morphing step. This is useful for comparison and debugging.

Holes are matched separately from outer shapes. When multiple holes exist, Fontico pairs them by center position and relative area. If one side has an extra hole, the unmatched hole morphs from or into a tiny ghost counter so it can appear or disappear smoothly.

The live interpolated preview does not use one global `evenodd` compound path for the whole word. Each morphed glyph renders as its own local compound path, so counters stay visible while unrelated glyphs or shapes do not invert each other into accidental holes.

## Point Mapping

- **Flubber**: baseline morphing through Flubber's built-in shape matching.
- **Arc-length**: samples each matched contour into 96 evenly spaced points, then searches both directions and all cyclic start offsets for the lowest travel cost.
- **Feature anchors**: detects prominent pointy/corner/extreme points on both contours, pairs those anchors first, then resamples the spans between anchors. This is intended to map typographic landmarks rather than just nearest/shortest-travel points.
- **Curvature peaks**: detects high-curvature points only, pairs those peaks, then resamples between them.
- **Extrema lock**: locks left, right, top, and bottom extrema before resampling spans.
- **Procrustes**: scores cyclic mappings after normalizing each contour by centroid and average radius, which reduces proportion/scale bias.
- **Dynamic warp**: uses dynamic time warping along the contour so uneven point distributions can stretch/compress while preserving order.
- **Hybrid score**: combines normalized distance, feature score, and tangent direction into one correspondence score.

Flubber exposes useful settings like `maxSegmentLength`, plus helpers for splitting, combining, and separating shapes, but it does not expose a broad set of point-correspondence algorithms. Fontico keeps Flubber as the baseline because it usually behaves best, then adds custom point mappers for font-specific experimentation.

## Google Fonts Flow

The app ships with a bundled Google Fonts metadata catalog generated from `fonts.google.com/metadata/fonts`, currently covering 1,936 families. Each font panel includes a searchable combobox with grouped results, plus category filtering for Sans Serif, Serif, Display, Handwriting, and Monospace families.

When a family is selected, Fontico resolves a parseable TTF file on demand from the public `google/fonts` repository. This avoids requiring a Google Fonts Developer API key and avoids the WOFF2 parsing limitation of the CSS API.

## Styles, Axes and Presets

Every font slot (an end of the slider, a vertex of the triangle, a corner of the pad or cube) is a family plus a style: a weight and upright or italic. The picker under a font's name lists the weights the family offers and its italic. Weights of a variable family are instances of its variable file (`wght`); a static family's weights are its own files. Italic comes from the family's italic file, or from an `ital` / `slnt` axis. Families without an italic say so; for them the picker offers **Slanted (synthetic)**, the upright sheared 12°, labelled as such everywhere.

What each family offers comes from `src/google-fonts-styles.ts`, generated from the `METADATA.pb` files of `google/fonts`:

```bash
NODE_USE_ENV_PROXY=1 node scripts/build-google-fonts-styles.mjs
```

What an axis is follows from its corners: when both ends of every edge along it are the same family and differ only in weight it is a weight axis, only in italic an italic axis, otherwise a font axis. The pad is labelled accordingly ("Weight →" up the side means up is bolder), and the exported variable font uses the registered `wght` / `ital` / `slnt` tags with the real values (e.g. `wght` 400–700) and named instances such as Regular, Bold, Italic, Bold Italic. Font-to-font axes keep the custom `MRPH` / `MRP2` / `MRP3` tags.

The **Axes** button next to the font count holds presets that fill the slots from the fonts already chosen: Weight (Regular → Bold), Weight range (lightest → heaviest), Italic, Weight × Italic (x italic, y weight), Crossfade, Fonts × Weight, Fonts × Italic, Three fonts (triangle at one weight), Four fonts, and Weight × Italic × Fonts (the eight-font cube). Presets are shortcuts: any slot can still be set to any font and style. The dice keeps styles: re-rolling a slot gives a new family in the same style, and changes every slot of that family together.

URLs write a slot as `inter`, `inter:700`, `inter:700i` or `oswald:400o` (synthetic slant). Old links (`a2=@700`, meaning font A at 700) still open.

## Eight Fonts (three axes)

With eight fonts the pad gets a third axis: the four corners of the pad at the start of the third axis and four more at its end, with a slider under the pad for the third axis. Building it pairs each font with one reference font, so it costs about 7/3 of four fonts (measured with `packages/font-morph/scripts/grid-timing.mjs`: "Kerimov" 1.6 s for four corners, 4.0 s for eight).

The mode is on by default. To hide it (for example in production), build with:

```bash
VITE_DISABLE_8_FONTS=1 pnpm --dir apps/main exec vite build
```

`1`, `true`, `yes` or `on` turn it off; links with `fonts=8` then open the front four corners. The switch is read in `apps/main/src/features.js`.

## Supported Formats

Google Fonts:

- Curated TTF files from `google/fonts`

Custom uploads:

- TTF
- OTF
- WOFF

WOFF2 is intentionally not listed for custom uploads because the current `opentype.js` pipeline does not parse WOFF2 directly.

## Development

```bash
pnpm install
pnpm dev
```

## Build

```bash
pnpm build
```
