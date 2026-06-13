import React, { useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Check, Copy, RefreshCw, Shuffle, SwatchBook } from 'lucide-react'
import {
  createPalette,
  toCssVariables,
  toHex,
  toRgbCss,
  toRgbParts
} from '@kerimov/palette'
import './styles.css'

const initialPalette = {
  bg: [0, 0, 0],
  text: [244, 244, 240],
  contrast: 19.09,
  bgLuminance: 0,
  textLuminance: 0.904
}

const samplePalettes = [
  createPalette(),
  createPalette(),
  createPalette()
]

const namedColors = [
  ['Black', [0, 0, 0]],
  ['Charcoal', [54, 69, 79]],
  ['Slate', [112, 128, 144]],
  ['Gray', [128, 128, 128]],
  ['Silver', [192, 192, 192]],
  ['White', [255, 255, 255]],
  ['Off White', [244, 244, 240]],
  ['Cream', [255, 253, 208]],
  ['Ivory', [255, 255, 240]],
  ['Beige', [245, 245, 220]],
  ['Tan', [210, 180, 140]],
  ['Brown', [139, 69, 19]],
  ['Chocolate', [123, 63, 0]],
  ['Maroon', [128, 0, 0]],
  ['Red', [255, 0, 0]],
  ['Crimson', [220, 20, 60]],
  ['Coral', [255, 127, 80]],
  ['Orange', [255, 165, 0]],
  ['Gold', [255, 215, 0]],
  ['Yellow', [255, 255, 0]],
  ['Olive', [128, 128, 0]],
  ['Lime', [0, 255, 0]],
  ['Green', [0, 128, 0]],
  ['Forest Green', [34, 139, 34]],
  ['Mint', [152, 255, 152]],
  ['Teal', [0, 128, 128]],
  ['Cyan', [0, 255, 255]],
  ['Sky Blue', [135, 206, 235]],
  ['Blue', [0, 0, 255]],
  ['Navy', [0, 0, 128]],
  ['Indigo', [75, 0, 130]],
  ['Purple', [128, 0, 128]],
  ['Violet', [238, 130, 238]],
  ['Magenta', [255, 0, 255]],
  ['Pink', [255, 192, 203]],
  ['Rose', [255, 0, 127]]
]

const colorDistance = (a, b) => {
  const [r1, g1, b1] = a
  const [r2, g2, b2] = b

  return ((r1 - r2) ** 2) + ((g1 - g2) ** 2) + ((b1 - b2) ** 2)
}

const closestColorName = (rgb) => namedColors.reduce((closest, color) => {
  const distance = colorDistance(rgb, color[1])

  return distance < closest.distance
    ? { name: color[0], distance }
    : closest
}, { name: namedColors[0][0], distance: Infinity }).name

function ColorReadout({ label, rgb }) {
  const hex = toHex(rgb)

  return (
    <div className="readout">
      <span className="readout-swatch" style={{ backgroundColor: toRgbCss(rgb) }} />
      <div>
        <span>{label}</span>
        <strong>{hex}</strong>
        <code>{toRgbParts(rgb)}</code>
      </div>
    </div>
  )
}

function CopyButton({ value }) {
  const [copied, setCopied] = useState(false)

  const copy = async () => {
    await navigator.clipboard.writeText(value)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1200)
  }

  return (
    <button className="icon-button" type="button" onClick={copy} aria-label="Copy CSS variables">
      {copied ? <Check size={18} /> : <Copy size={18} />}
      <span>{copied ? 'Copied' : 'Copy CSS'}</span>
    </button>
  )
}

function App() {
  const [palette, setPalette] = useState(initialPalette)
  const [history, setHistory] = useState(samplePalettes)
  const cssVariables = useMemo(() => toCssVariables(palette), [palette])
  const paletteName = useMemo(
    () => `${closestColorName(palette.bg)} & ${closestColorName(palette.text)}`,
    [palette]
  )

  const generate = () => {
    const nextPalette = createPalette()
    setPalette(nextPalette)
    setHistory((items) => [nextPalette, ...items].slice(0, 6))
  }

  return (
    <main
      className="app"
      style={{
        '--preview-bg': toRgbCss(palette.bg),
        '--preview-text': toRgbCss(palette.text)
      }}
    >
      <section className="preview">
        <div className="preview-toolbar">
          <div className="brand">
            <SwatchBook size={20} />
            <span>Kerimov Palette</span>
          </div>
          <button className="icon-button" type="button" onClick={generate}>
            <RefreshCw size={18} />
            <span>Generate</span>
          </button>
        </div>

        <div className="preview-copy">
          <span>{toHex(palette.bg)} / {toHex(palette.text)}</span>
          <h1>{paletteName}</h1>
        </div>

        <div className="preview-strip" aria-label="Palette preview">
          <span style={{ backgroundColor: toRgbCss(palette.bg) }} />
          <span style={{ backgroundColor: toRgbCss(palette.text) }} />
        </div>
      </section>

      <aside className="panel">
        <div className="panel-section">
          <span className="eyebrow">Active Pair</span>
          <div className="score">
            <strong>{palette.contrast.toFixed(2)}</strong>
            <span>contrast ratio</span>
          </div>
          <ColorReadout label="Background" rgb={palette.bg} />
          <ColorReadout label="Text" rgb={palette.text} />
        </div>

        <div className="panel-section">
          <div className="section-title">
            <span className="eyebrow">CSS Tokens</span>
            <CopyButton value={cssVariables} />
          </div>
          <pre>{cssVariables}</pre>
        </div>

        <div className="panel-section">
          <div className="section-title">
            <span className="eyebrow">Recent</span>
            <button className="icon-only" type="button" onClick={generate} aria-label="Generate another palette">
              <Shuffle size={18} />
            </button>
          </div>
          <div className="history">
            {history.map((item) => (
              <button
                type="button"
                key={`${toHex(item.bg)}-${toHex(item.text)}`}
                onClick={() => setPalette(item)}
                aria-label={`Use palette ${toHex(item.bg)} and ${toHex(item.text)}`}
              >
                <span style={{ backgroundColor: toRgbCss(item.bg) }} />
                <span style={{ backgroundColor: toRgbCss(item.text) }} />
              </button>
            ))}
          </div>
        </div>
      </aside>
    </main>
  )
}

createRoot(document.getElementById('root')).render(<App />)
