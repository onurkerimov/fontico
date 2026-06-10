# Fontico

Fontico is a browser-first font interpolation playground built with Vite, React, TypeScript, and pnpm.

Users can choose two Google Fonts, pick a glyph, and move a slider to preview a visual SVG path interpolation between the two glyph outlines. The original glyphs remain visible on the left and right for comparison.

Custom font uploads are still available for local TTF, OTF, and WOFF files.

## Morph Modes

- **Union contours**: default mode. Touching or overlapping outer contours are boolean-unioned before morphing, while contained counters are preserved as holes. This helps when a glyph is encoded as several subpaths in one font and fewer subpaths in another.
- **Raw paths**: sends the extracted glyph paths directly to the morphing step. This is useful for comparison and debugging.

Holes are matched separately from outer shapes. When multiple holes exist, Fontico pairs them by center position and relative area. If one side has an extra hole, the unmatched hole morphs from or into a tiny ghost counter so it can appear or disappear smoothly.

## Google Fonts Flow

The app ships with a curated Google Fonts list and fetches parseable TTF files from the public `google/fonts` repository. This avoids requiring a Google Fonts Developer API key and avoids the WOFF2 parsing limitation of the CSS API.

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
