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
