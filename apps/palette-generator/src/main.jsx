import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Check,
  Copy,
  Download,
  Dices,
  ImageDown,
  Link,
  Palette,
  RefreshCw,
  Share2,
  Shuffle,
  SlidersHorizontal,
  Sparkles,
  Type
} from 'lucide-react'
import { createPalette, contrastRatio, toHex, toRgbCss } from '@kerimov/palette'
import {
  buildTextInterpolator,
  morphFrameHasPaths,
  morphFramePaths,
  morphFrameToSvg,
  parseFont,
  pointMappingOptions,
  textPath
} from '@kerimov/font-morph'
import { bundledGoogleFonts } from '../../../src/google-fonts-catalog'
import './styles.css'

const compositionMarks = [0, 25, 50, 75, 100]
const categoryOrder = ['Sans Serif', 'Serif', 'Display', 'Handwriting', 'Monospace']
const traitOptions = [
  { value: 'any', label: 'Any trait' },
  { value: 'popular', label: 'Popular' },
  { value: 'variable', label: 'Variable' },
  { value: 'latin-ext', label: 'Latin Ext' },
  { value: 'condensed', label: 'Condensed' },
  { value: 'mono', label: 'Mono feel' }
]
const morphModeOptions = [
  { value: 'union', label: 'Union contours' },
  { value: 'raw', label: 'Raw contours' }
]
const defaultState = {
  palette: createPalette({ minContrast: 6, preferDarkBackground: false }),
  fontA: 'inter',
  fontB: 'playfair-display',
  composition: 50,
  pointMapping: 'flubber',
  morphMode: 'union',
  constraints: {
    A: { category: 'Sans Serif', trait: 'any' },
    B: { category: 'Serif', trait: 'any' }
  }
}

const fontMap = new Map(bundledGoogleFonts.map((font) => [font.id, font]))
const fallbackFonts = [
  { id: 'inter', family: 'Inter', category: 'Sans Serif', directory: 'inter', fileName: 'Inter[opsz,wght].ttf', popularity: 1, subsets: ['latin'], axes: ['opsz', 'wght'] },
  { id: 'playfair-display', family: 'Playfair Display', category: 'Serif', directory: 'playfairdisplay', fileName: 'PlayfairDisplay[wght].ttf', popularity: 31, subsets: ['latin'], axes: ['wght'] },
  { id: 'space-mono', family: 'Space Mono', category: 'Monospace', directory: 'spacemono', fileName: 'SpaceMono-Regular.ttf', popularity: 99, subsets: ['latin'] },
  { id: 'oswald', family: 'Oswald', category: 'Display', directory: 'oswald', fileName: 'Oswald[wght].ttf', popularity: 18, subsets: ['latin'], axes: ['wght'] }
]
const fontCache = new Map()

for (const font of fallbackFonts) {
  if (!fontMap.has(font.id)) fontMap.set(font.id, font)
}

const fonts = [...fontMap.values()].sort((a, b) => {
  const categoryDelta = categoryRank(a.category) - categoryRank(b.category)
  if (categoryDelta) return categoryDelta
  return (a.popularity ?? 9999) - (b.popularity ?? 9999)
})

function categoryRank(category) {
  const index = categoryOrder.indexOf(category)
  return index === -1 ? categoryOrder.length : index
}

function randomItem(items) {
  return items[Math.floor(Math.random() * items.length)]
}

function randomComposition() {
  return Math.floor(Math.random() * 101)
}

function googleFontDirectory(family) {
  return family.toLowerCase().replace(/[^a-z0-9]+/g, '')
}

function fallbackGoogleFontFileName(option) {
  const stem = option.family.replace(/[^a-z0-9]+/gi, '')
  const axes = option.axes?.filter((axis) => axis !== 'ital') ?? []
  if (axes.length) return `${stem}[${axes.join(',')}].ttf`
  return `${stem}-Regular.ttf`
}

function googleFontRawUrl(option, license = 'ofl') {
  if (!option.directory || !option.fileName) return null
  return `https://raw.githubusercontent.com/google/fonts/main/${license}/${option.directory}/${encodeURIComponent(option.fileName)}`
}

async function fetchGoogleFontFile(option) {
  const resolved = {
    ...option,
    directory: option.directory ?? googleFontDirectory(option.family),
    fileName: option.fileName ?? fallbackGoogleFontFileName(option)
  }
  const licenses = option.license ? [option.license] : ['ofl', 'apache', 'ufl']

  for (const license of licenses) {
    const url = googleFontRawUrl(resolved, license)
    if (!url) continue

    try {
      const response = await fetch(url)
      if (!response.ok) continue
      return { buffer: await response.arrayBuffer(), fileName: resolved.fileName }
    } catch {
      // Try the next known google/fonts license bucket.
    }
  }

  throw new Error(`No parseable TTF found for ${option.family}`)
}

async function loadGoogleFont(option) {
  if (fontCache.has(option.id)) return fontCache.get(option.id)

  const loaded = fetchGoogleFontFile(option)
    .then(({ buffer, fileName }) => ({
      id: option.id,
      family: option.family,
      fileName,
      category: option.category,
      font: parseFont(buffer)
    }))
    .catch((error) => {
      fontCache.delete(option.id)
      throw error
    })
  fontCache.set(option.id, loaded)
  return loaded
}

function readableTextColor(bg) {
  const black = [16, 17, 19]
  const white = [250, 250, 247]
  return contrastRatio(bg, black) >= contrastRatio(bg, white) ? black : white
}

function textPalette(palette) {
  const background = palette.bg
  const foreground = contrastRatio(background, palette.text) >= 4.5
    ? palette.text
    : readableTextColor(background)

  return { background, foreground }
}

function matchesTrait(font, trait) {
  const family = font.family.toLowerCase()
  if (trait === 'any') return true
  if (trait === 'popular') return (font.popularity ?? 9999) <= 250
  if (trait === 'variable') return Boolean(font.axes?.length)
  if (trait === 'latin-ext') return font.subsets?.includes('latin-ext')
  if (trait === 'condensed') return /condensed|narrow|sans condensed/.test(family)
  if (trait === 'mono') return font.category === 'Monospace' || /mono|code/.test(family)
  return true
}

function constrainedFonts(constraint) {
  const filtered = fonts.filter((font) => {
    const matchesCategory = constraint.category === 'all' || font.category === constraint.category
    return matchesCategory && matchesTrait(font, constraint.trait)
  })

  return filtered.length ? filtered : fonts
}

function createRandomPalette() {
  return createPalette({
    minContrast: 5.5,
    preferDarkBackground: Math.random() > 0.45
  })
}

function randomizeAll(constraints) {
  const fontA = randomItem(constrainedFonts(constraints.A))
  const fontBOptions = constrainedFonts(constraints.B).filter((font) => font.id !== fontA.id)
  const fontB = randomItem(fontBOptions.length ? fontBOptions : constrainedFonts(constraints.B))

  return {
    palette: createRandomPalette(),
    fontA: fontA.id,
    fontB: fontB.id,
    composition: randomComposition()
  }
}

function encodeState({ palette, fontA, fontB, composition, constraints, pointMapping, morphMode }) {
  const params = new URLSearchParams()
  params.set('bg', toHex(palette.bg).slice(1))
  params.set('fg', toHex(palette.text).slice(1))
  params.set('a', fontA)
  params.set('b', fontB)
  params.set('mix', String(composition))
  params.set('mapper', pointMapping)
  params.set('mode', morphMode)
  params.set('ac', constraints.A.category)
  params.set('at', constraints.A.trait)
  params.set('bc', constraints.B.category)
  params.set('bt', constraints.B.trait)
  return params.toString()
}

function decodeHexColor(value) {
  if (!/^[0-9a-f]{6}$/i.test(value ?? '')) return null
  return [
    Number.parseInt(value.slice(0, 2), 16),
    Number.parseInt(value.slice(2, 4), 16),
    Number.parseInt(value.slice(4, 6), 16)
  ]
}

function decodeCategory(value, fallback) {
  return ['all', ...categoryOrder].includes(value) ? value : fallback
}

function decodeTrait(value, fallback) {
  return traitOptions.some((trait) => trait.value === value) ? value : fallback
}

function decodeComposition(value, fallback) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.max(0, Math.min(100, Math.round(parsed)))
}

function clampComposition(value) {
  return Math.max(0, Math.min(100, Math.round(Number(value) || 0)))
}

function decodeOption(value, options, fallback) {
  return options.some((option) => option.value === value) ? value : fallback
}

function decodeInitialState() {
  const params = new URLSearchParams(window.location.search)
  const bg = decodeHexColor(params.get('bg'))
  const text = decodeHexColor(params.get('fg'))
  const fontA = fontMap.has(params.get('a')) ? params.get('a') : defaultState.fontA
  const fontB = fontMap.has(params.get('b')) ? params.get('b') : defaultState.fontB
  const composition = decodeComposition(params.get('mix'), defaultState.composition)

  return {
    palette: bg && text
      ? {
          bg,
          text,
          contrast: contrastRatio(bg, text),
          bgLuminance: 0,
          textLuminance: 0
        }
      : defaultState.palette,
    fontA,
    fontB,
    composition,
    pointMapping: decodeOption(params.get('mapper'), pointMappingOptions, defaultState.pointMapping),
    morphMode: decodeOption(params.get('mode'), morphModeOptions, defaultState.morphMode),
    constraints: {
      A: {
        category: decodeCategory(params.get('ac'), defaultState.constraints.A.category),
        trait: decodeTrait(params.get('at'), defaultState.constraints.A.trait)
      },
      B: {
        category: decodeCategory(params.get('bc'), defaultState.constraints.B.category),
        trait: decodeTrait(params.get('bt'), defaultState.constraints.B.trait)
      }
    }
  }
}

function safeFileName(value) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '')
}

async function copyText(value, onDone) {
  await navigator.clipboard.writeText(value)
  onDone(true)
  window.setTimeout(() => onDone(false), 1200)
}

function svgDataUrl(svg) {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

async function svgToImage(svg) {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = reject
    image.src = svgDataUrl(svg)
  })
}

async function makeShareImage({ palette, frame, activeFontA, activeFontB, composition, pointMapping }) {
  if (!frame) return ''

  const { background, foreground } = textPalette(palette)
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  const width = 1200
  const height = 630
  const svg = morphFrameToSvg(frame, {
    fill: toHex(foreground),
    background: toHex(background),
    title: `${composition}% ${activeFontA.family} / ${100 - composition}% ${activeFontB.family}`
  })
  const image = await svgToImage(svg)

  canvas.width = width
  canvas.height = height
  ctx.fillStyle = toRgbCss(background)
  ctx.fillRect(0, 0, width, height)
  ctx.drawImage(image, 0, 0, height, height)
  ctx.fillStyle = toRgbCss(foreground)
  ctx.globalAlpha = 0.24
  ctx.fillRect(690, 88, 1, height - 176)
  ctx.globalAlpha = 1
  ctx.font = '700 24px Inter, ui-sans-serif, system-ui, sans-serif'
  ctx.fillText('Fontico interpolation', 740, 138)
  ctx.font = '800 58px Inter, ui-sans-serif, system-ui, sans-serif'
  ctx.fillText(`${composition}% ${activeFontA.family}`, 740, 282)
  ctx.fillText(`${100 - composition}% ${activeFontB.family}`, 740, 352)
  ctx.font = '700 22px Inter, ui-sans-serif, system-ui, sans-serif'
  ctx.fillText(`${pointMapping} / ${toHex(background)} / ${toHex(foreground)}`, 740, 520)

  return canvas.toDataURL('image/png')
}

function FontSelect({ label, slot, value, constraint, onSelect, onConstraint, onRandomize, loading }) {
  const selectedFont = fontMap.get(value)
  const constrainedOptions = constrainedFonts(constraint)
  const options = selectedFont && !constrainedOptions.some((font) => font.id === selectedFont.id)
    ? [selectedFont, ...constrainedOptions.slice(0, 179)]
    : constrainedOptions.slice(0, 180)

  return (
    <section className="control-group">
      <div className="group-heading">
        <span>{label}</span>
        <button className="icon-button" type="button" onClick={onRandomize} aria-label={`Randomize ${label}`}>
          <Shuffle size={16} />
        </button>
      </div>
      <label>
        <span>Category</span>
        <select
          value={constraint.category}
          onChange={(event) => onConstraint(slot, { ...constraint, category: event.target.value })}
        >
          <option value="all">All categories</option>
          {categoryOrder.map((category) => (
            <option key={category} value={category}>{category}</option>
          ))}
        </select>
      </label>
      <label>
        <span>Trait</span>
        <select
          value={constraint.trait}
          onChange={(event) => onConstraint(slot, { ...constraint, trait: event.target.value })}
        >
          {traitOptions.map((trait) => (
            <option key={trait.value} value={trait.value}>{trait.label}</option>
          ))}
        </select>
      </label>
      <label>
        <span>{loading ? 'Loading outline...' : 'Font'}</span>
        <select value={value} onChange={(event) => onSelect(event.target.value)}>
          {options.map((font) => (
            <option key={font.id} value={font.id}>
              {font.family} - {font.category}
            </option>
          ))}
        </select>
      </label>
    </section>
  )
}

function ActionButton({ copied, icon, copiedIcon = <Check size={16} />, children, ...props }) {
  return (
    <button className="action-button" type="button" {...props}>
      {copied ? copiedIcon : icon}
      <span>{copied ? 'Copied' : children}</span>
    </button>
  )
}

function App() {
  const initial = useMemo(decodeInitialState, [])
  const [palette, setPalette] = useState(initial.palette)
  const [fontA, setFontA] = useState(initial.fontA)
  const [fontB, setFontB] = useState(initial.fontB)
  const [composition, setComposition] = useState(initial.composition)
  const [liveComposition, setLiveComposition] = useState(initial.composition)
  const [isScrubbing, setIsScrubbing] = useState(false)
  const [pointMapping, setPointMapping] = useState(initial.pointMapping)
  const [morphMode, setMorphMode] = useState(initial.morphMode)
  const [constraints, setConstraints] = useState(initial.constraints)
  const [loadedA, setLoadedA] = useState(null)
  const [loadedB, setLoadedB] = useState(null)
  const [loading, setLoading] = useState({ A: false, B: false })
  const [morphState, setMorphState] = useState({
    frame: null,
    paths: [],
    diagnostics: null,
    busy: true,
    error: ''
  })
  const [messages, setMessages] = useState([])
  const [copiedLink, setCopiedLink] = useState(false)
  const [copiedCss, setCopiedCss] = useState(false)
  const [imageUrl, setImageUrl] = useState('')
  const downloadRef = useRef(null)
  const liveCompositionRef = useRef(initial.composition)
  const isScrubbingRef = useRef(false)

  const activeFontA = fontMap.get(fontA) ?? fontMap.get(defaultState.fontA)
  const activeFontB = fontMap.get(fontB) ?? fontMap.get(defaultState.fontB)
  const previewPalette = textPalette(palette)
  const morphAmount = 100 - liveComposition
  const compositionText = `${composition}% ${activeFontA.family}\n${100 - composition}% ${activeFontB.family}`
  const shareUrl = `${window.location.origin}${window.location.pathname}?${encodeState({
    palette,
    fontA,
    fontB,
    composition,
    constraints,
    pointMapping,
    morphMode
  })}`
  const css = `--composition-bg: ${toHex(previewPalette.background)};
--composition-text: ${toHex(previewPalette.foreground)};
--composition-font-a: "${activeFontA.family}";
--composition-font-b: "${activeFontB.family}";
--composition-a-percent: ${composition};
--composition-b-percent: ${100 - composition};
--composition-morph-amount: ${100 - composition};
--composition-mapper: ${pointMapping};`
  const tweetText = `${composition}% ${activeFontA.family} / ${100 - composition}% ${activeFontB.family}`
  const twitterUrl = `https://twitter.com/intent/tweet?${new URLSearchParams({
    text: tweetText,
    url: shareUrl
  }).toString()}`

  useEffect(() => {
    let cancelled = false
    setLoadedA(null)
    setLoading((current) => ({ ...current, A: true }))
    setMessages([])

    loadGoogleFont(activeFontA)
      .then((font) => {
        if (!cancelled) setLoadedA(font)
      })
      .catch(() => {
        if (!cancelled) setMessages([`Could not load ${activeFontA.family} from Google Fonts.`])
      })
      .finally(() => {
        if (!cancelled) setLoading((current) => ({ ...current, A: false }))
      })

    return () => {
      cancelled = true
    }
  }, [activeFontA])

  useEffect(() => {
    let cancelled = false
    setLoadedB(null)
    setLoading((current) => ({ ...current, B: true }))
    setMessages([])

    loadGoogleFont(activeFontB)
      .then((font) => {
        if (!cancelled) setLoadedB(font)
      })
      .catch(() => {
        if (!cancelled) setMessages([`Could not load ${activeFontB.family} from Google Fonts.`])
      })
      .finally(() => {
        if (!cancelled) setLoading((current) => ({ ...current, B: false }))
      })

    return () => {
      cancelled = true
    }
  }, [activeFontB])

  useEffect(() => {
    const nextUrl = `${window.location.pathname}?${encodeState({
      palette,
      fontA,
      fontB,
      composition,
      constraints,
      pointMapping,
      morphMode
    })}`
    window.history.replaceState(null, '', nextUrl)
  }, [palette, fontA, fontB, composition, constraints, pointMapping, morphMode])

  useEffect(() => {
    let cancelled = false
    const canBuild = loadedA?.id === fontA && loadedB?.id === fontB && loadedA?.font && loadedB?.font

    if (!canBuild) {
      setMorphState({
        frame: null,
        paths: [],
        diagnostics: null,
        busy: loading.A || loading.B,
        error: ''
      })
      return () => {
        cancelled = true
      }
    }

    setMorphState((current) => ({ ...current, busy: true, error: '' }))

    const timer = window.setTimeout(() => {
      try {
        const pathA = textPath(loadedA.font, compositionText)
        const pathB = textPath(loadedB.font, compositionText)

        if (!pathA || !pathB) {
          if (!cancelled) {
            setMorphState({
              frame: null,
              paths: [],
              diagnostics: null,
              busy: false,
              error: 'Could not create text outlines for this composition.'
            })
          }
          return
        }

        const interpolator = buildTextInterpolator(pathA, pathB, morphMode, pointMapping)
        const frame = interpolator.interpolate(morphAmount)

        if (!cancelled) {
          setMorphState({
            frame,
            paths: morphFramePaths(frame),
            diagnostics: interpolator.diagnostics,
            busy: false,
            error: ''
          })
        }
      } catch {
        if (!cancelled) {
          setMorphState({
            frame: null,
            paths: [],
            diagnostics: null,
            busy: false,
            error: 'This font pair could not be interpolated with the selected mapper.'
          })
        }
      }
    }, 0)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [compositionText, fontA, fontB, loadedA, loadedB, loading.A, loading.B, morphAmount, morphMode, pointMapping])

  const morph = morphState.frame
  const morphPaths = morphState.paths
  const hasMorph = morphFrameHasPaths(morph)
  const statusMessage = useMemo(() => {
    if (messages.length) return messages[0]
    if (loading.A || loading.B) return 'Loading font outlines...'
    if (morphState.error) return morphState.error
    if (morphState.busy || !hasMorph) return 'Building interpolation...'
    return `${morphState.diagnostics?.mapper ?? pointMapping} interpolation ready`
  }, [hasMorph, loading, messages, morphState, pointMapping])

  useEffect(() => {
    let cancelled = false

    if (!hasMorph) {
      setImageUrl('')
      return () => {
        cancelled = true
      }
    }

    if (isScrubbing) {
      return () => {
        cancelled = true
      }
    }

    makeShareImage({
      palette,
      frame: morph,
      activeFontA,
      activeFontB,
      composition,
      pointMapping
    }).then((url) => {
      if (!cancelled) setImageUrl(url)
    }).catch(() => {
      if (!cancelled) setImageUrl('')
    })

    return () => {
      cancelled = true
    }
  }, [activeFontA, activeFontB, composition, hasMorph, isScrubbing, morph, palette, pointMapping])

  useEffect(() => {
    if (!isScrubbing) return undefined

    const stopScrubbing = () => {
      isScrubbingRef.current = false
      setIsScrubbing(false)
      setComposition(liveCompositionRef.current)
    }

    window.addEventListener('pointerup', stopScrubbing)
    window.addEventListener('blur', stopScrubbing)

    return () => {
      window.removeEventListener('pointerup', stopScrubbing)
      window.removeEventListener('blur', stopScrubbing)
    }
  }, [isScrubbing])

  function updateLiveComposition(value) {
    const next = clampComposition(value)
    liveCompositionRef.current = next
    setLiveComposition(next)
    return next
  }

  function commitComposition(value = liveCompositionRef.current) {
    const next = updateLiveComposition(value)
    isScrubbingRef.current = false
    setIsScrubbing(false)
    setComposition(next)
  }

  function startScrubbing() {
    isScrubbingRef.current = true
    setIsScrubbing(true)
  }

  function updateConstraint(slot, nextConstraint) {
    setConstraints((current) => ({ ...current, [slot]: nextConstraint }))
  }

  function randomizeFont(slot) {
    const options = constrainedFonts(constraints[slot])
    const next = randomItem(options)
    if (slot === 'A') setFontA(next.id)
    if (slot === 'B') setFontB(next.id)
  }

  function randomizeEverything() {
    const next = randomizeAll(constraints)
    setPalette(next.palette)
    setFontA(next.fontA)
    setFontB(next.fontB)
    commitComposition(next.composition)
  }

  function downloadImage() {
    if (!imageUrl || !downloadRef.current) return
    downloadRef.current.href = imageUrl
    downloadRef.current.download = `fontico-${composition}-${safeFileName(activeFontA.family)}-${safeFileName(activeFontB.family)}.png`
    downloadRef.current.click()
  }

  function downloadSvg() {
    if (!morph || !downloadRef.current) return
    const svg = morphFrameToSvg(morph, {
      fill: toHex(previewPalette.foreground),
      background: toHex(previewPalette.background),
      title: compositionText.replace('\n', ' / ')
    })
    const blob = new Blob([svg], { type: 'image/svg+xml' })
    const url = URL.createObjectURL(blob)
    downloadRef.current.href = url
    downloadRef.current.download = `fontico-${composition}-${safeFileName(activeFontA.family)}-${safeFileName(activeFontB.family)}.svg`
    downloadRef.current.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 0)
  }

  return (
    <main
      className="app"
      style={{
        '--preview-bg': toRgbCss(previewPalette.background),
        '--preview-text': toRgbCss(previewPalette.foreground),
        '--slider-progress': `${liveComposition}%`
      }}
    >
      <section className="composition-stage" aria-label="Interpolated font composition preview">
        <header className="stage-header">
          <div className="brand">
            <Sparkles size={20} />
            <span>Fontico Palette</span>
          </div>
          <button className="stage-randomize" type="button" onClick={randomizeEverything}>
            <Dices size={18} />
            <span>Randomize all</span>
          </button>
        </header>

        <div className="composition-card">
          <svg className="morph-preview" viewBox="0 0 1000 1000" role="img" aria-label={compositionText}>
            {morphPaths.map((glyph) => (
              <path
                key={glyph.id}
                d={glyph.hasHoles ? `${glyph.fillPath} ${glyph.holePath}` : glyph.fillPath}
                fill="currentColor"
                fillRule={glyph.hasHoles ? 'evenodd' : 'nonzero'}
                clipRule={glyph.hasHoles ? 'evenodd' : 'nonzero'}
              />
            ))}
          </svg>
          {!hasMorph ? <div className="stage-status">{statusMessage}</div> : null}
        </div>

        <footer className="stage-footer">
          <span>{composition}% {activeFontA.family}</span>
          <span>{100 - composition}% {activeFontB.family}</span>
          <span>{pointMapping} / {morphMode}</span>
        </footer>
      </section>

      <aside className="sidebar" aria-label="Composition controls">
        <div className="sidebar-title">
          <Type size={18} />
          <h1>Composition</h1>
        </div>

        <section className="quick-actions">
          <button type="button" onClick={() => setPalette(createRandomPalette())}>
            <Palette size={16} />
            <span>Color</span>
          </button>
          <button type="button" onClick={() => commitComposition(randomComposition())}>
            <RefreshCw size={16} />
            <span>Mix</span>
          </button>
        </section>

        <section className="control-group">
          <div className="group-heading">
            <span>Font Composition</span>
            <strong>{liveComposition}/{100 - liveComposition}</strong>
          </div>
          <label className="range-field">
            <span>{liveComposition}% {activeFontA.family}</span>
            <input
              type="range"
              min="0"
              max="100"
              step="1"
              value={liveComposition}
              onPointerDown={startScrubbing}
              onPointerUp={() => commitComposition()}
              onPointerCancel={() => commitComposition()}
              onChange={(event) => {
                const next = updateLiveComposition(event.target.value)
                if (!isScrubbingRef.current) setComposition(next)
              }}
              onBlur={() => commitComposition()}
            />
          </label>
          <div className="tick-row" aria-hidden="true">
            {compositionMarks.map((step) => (
              <button
                key={step}
                type="button"
                className={liveComposition === step ? 'active' : ''}
                onClick={() => commitComposition(step)}
                tabIndex="-1"
              >
                {step}
              </button>
            ))}
          </div>
        </section>

        <section className="control-group">
          <div className="group-heading">
            <span>Interpolation</span>
            <SlidersHorizontal size={16} />
          </div>
          <div className="mapper-field">
            <span>Point Mappers</span>
            <div className="mapper-grid" role="listbox" aria-label="Point mapper">
              {pointMappingOptions.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className={pointMapping === option.value ? 'active' : ''}
                  onClick={() => setPointMapping(option.value)}
                  aria-selected={pointMapping === option.value}
                  role="option"
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
          <label>
            <span>Contour Mode</span>
            <select value={morphMode} onChange={(event) => setMorphMode(event.target.value)}>
              {morphModeOptions.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </label>
          <p className="status-line">{statusMessage}</p>
        </section>

        <FontSelect
          label="First Font"
          slot="A"
          value={fontA}
          constraint={constraints.A}
          loading={loading.A}
          onSelect={setFontA}
          onConstraint={updateConstraint}
          onRandomize={() => randomizeFont('A')}
        />

        <FontSelect
          label="Second Font"
          slot="B"
          value={fontB}
          constraint={constraints.B}
          loading={loading.B}
          onSelect={setFontB}
          onConstraint={updateConstraint}
          onRandomize={() => randomizeFont('B')}
        />

        <section className="control-group">
          <div className="group-heading">
            <span>Share Assets</span>
            <button className="icon-button" type="button" onClick={downloadImage} aria-label="Download generated image">
              <ImageDown size={16} />
            </button>
          </div>
          <div className="og-preview" style={{ backgroundImage: imageUrl ? `url(${imageUrl})` : undefined }} />
          <div className="action-grid">
            <ActionButton icon={<Download size={16} />} onClick={downloadImage}>
              PNG
            </ActionButton>
            <ActionButton icon={<Download size={16} />} onClick={downloadSvg}>
              SVG
            </ActionButton>
            <ActionButton
              copied={copiedLink}
              icon={<Link size={16} />}
              onClick={() => copyText(shareUrl, setCopiedLink)}
            >
              Link
            </ActionButton>
            <ActionButton
              copied={copiedCss}
              icon={<Copy size={16} />}
              onClick={() => copyText(css, setCopiedCss)}
            >
              CSS
            </ActionButton>
            <a className="action-button wide" href={twitterUrl} target="_blank" rel="noreferrer">
              <Share2 size={16} />
              <span>Twitter</span>
            </a>
          </div>
          <a ref={downloadRef} className="hidden-download" aria-hidden="true" tabIndex="-1" />
        </section>
      </aside>
    </main>
  )
}

createRoot(document.getElementById('root')).render(<App />)
