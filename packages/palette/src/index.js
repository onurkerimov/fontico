const RED_COEFFICIENT = 0.2126
const GREEN_COEFFICIENT = 0.7152
const BLUE_COEFFICIENT = 0.0722
const LOW_GAMMA_COEFFICIENT = 1 / 12.92

const clampChannel = (value) => Math.max(0, Math.min(255, Math.round(value)))

export const normalizeRgb = (rgb) => rgb.slice(0, 3).map(clampChannel)

export const relativeLuminance = (rgb) => {
  const [r, g, b] = normalizeRgb(rgb).map((value) => {
    const channel = value / 255
    return channel <= 0.03928
      ? channel * LOW_GAMMA_COEFFICIENT
      : Math.pow((channel + 0.055) / 1.055, 2.4)
  })

  return r * RED_COEFFICIENT + g * GREEN_COEFFICIENT + b * BLUE_COEFFICIENT
}

export const contrastRatio = (a, b) => {
  const lighter = Math.max(relativeLuminance(a), relativeLuminance(b))
  const darker = Math.min(relativeLuminance(a), relativeLuminance(b))

  return (lighter + 0.05) / (darker + 0.05)
}

export const isAccessible = (a, b, minContrast = 4.5) => contrastRatio(a, b) > minContrast

export const randomChannel = (random = Math.random) => Math.floor(random() * 255)

export const randomColor = (random = Math.random) => [
  randomChannel(random),
  randomChannel(random),
  randomChannel(random)
]

export const createColorPair = ({
  pinnedColor,
  minContrast = 4.5,
  random = Math.random,
  maxAttempts = 160
} = {}) => {
  const colorA = pinnedColor ? normalizeRgb(pinnedColor) : randomColor(random)
  let colorB = randomColor(random)
  let bestColorB = colorB
  let bestContrast = contrastRatio(colorA, colorB)
  let attempts = 0

  while (!isAccessible(colorA, colorB, minContrast) && attempts < maxAttempts) {
    colorB = randomColor(random)
    const nextContrast = contrastRatio(colorA, colorB)
    if (nextContrast > bestContrast) {
      bestColorB = colorB
      bestContrast = nextContrast
    }
    attempts += 1
  }

  return [colorA, isAccessible(colorA, colorB, minContrast) ? colorB : bestColorB]
}

export const createPalette = ({
  minContrast = 4.5,
  preferDarkBackground = true,
  pinnedColor,
  random = Math.random,
  maxAttempts
} = {}) => {
  let [bg, text] = createColorPair({ pinnedColor, minContrast, random, maxAttempts })

  if (preferDarkBackground && relativeLuminance(bg) > relativeLuminance(text)) {
    ;[bg, text] = [text, bg]
  }

  return {
    bg,
    text,
    contrast: contrastRatio(bg, text),
    bgLuminance: relativeLuminance(bg),
    textLuminance: relativeLuminance(text)
  }
}

export const toRgbCss = (rgb) => `rgb(${normalizeRgb(rgb).join(', ')})`

export const toRgbParts = (rgb) => normalizeRgb(rgb).join(', ')

export const toHex = (rgb) => `#${normalizeRgb(rgb)
  .map((value) => value.toString(16).padStart(2, '0'))
  .join('')}`

export const toCssVariables = (palette) => {
  const bg = toRgbParts(palette.bg)
  const text = toRgbParts(palette.text)

  return `:root {
  --pageBG: rgb(${bg});
  --pageBG-rgb: ${bg};
  --pageText: rgb(${text});
  --pageText-rgb: ${text};
}`
}
