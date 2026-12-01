// Looks: whole states of the app (fonts, colours, text, mode and position)
// to open with one click, and texts to preview.
//
// A look is a link: `query` is what the address bar would hold (see
// encodeState in main.jsx). Its thumbnail is the app's own drawing of that
// state, saved as public/looks/<id>.svg by scripts/look-thumbs.mjs; run that
// again after changing a look. `thumb` overrides parameters for the thumbnail
// only (a look that opens at one end of the slider shows the other end).
// Fonts: families under ofl/ in google/fonts that are in the bundled catalog.
export const looks = [
  {
    id: 'negative-space',
    label: 'Negative Space',
    note: 'Zilla Slab ↔ Zilla Slab Highlight',
    query: 'bg=000000&fg=ededed&a=zilla-slab&b=zilla-slab-highlight&text=Negative+Space&mix=0&ac=Serif',
    thumb: { mix: '100' }
  },
  {
    id: 'serif-sans',
    label: 'Sans to serif',
    note: 'Inter ↔ Playfair Display',
    query: 'bg=f3efe6&fg=1b1a17&a=inter&b=playfair-display&text=Typography&mix=50'
  },
  {
    id: 'weight-italic',
    label: 'Weight × Italic',
    note: 'One family on a pad: Lora',
    query: 'bg=0d1b2a&fg=f2d8a7&a=lora&b=lora:i&text=Handgloves&mix=60&fonts=4&a2=lora:700&b2=lora:700i&mix2=65&ac=Serif'
  },
  {
    id: 'script-sans',
    label: 'Script to sans',
    note: 'Kaushan Script ↔ Poppins',
    query: 'bg=ffd9e0&fg=7a0b2e&a=kaushan-script&b=poppins&text=Hello&mix=50&ac=Handwriting&bc=Sans+Serif'
  },
  {
    id: 'thin-black',
    label: 'Thin to Black',
    note: 'Montserrat 100 ↔ 900',
    query: 'bg=ffe14d&fg=141414&a=montserrat:100&b=montserrat:900&text=Heavy&mix=55&bc=Sans+Serif'
  },
  {
    id: 'triangle',
    label: 'Three voices',
    note: 'Triangle: Inter, Lora, Space Mono',
    query: 'bg=10241b&fg=bdf0c9&a=inter&b=lora&text=Three&mix=33&fonts=3&c=space-mono&mix2=33&bc=all&cc=Monospace'
  },
  {
    id: 'four-corners',
    label: 'Four corners',
    note: 'Pad: Work Sans, Lora, Oswald, DM Serif Display',
    query: 'bg=1d1147&fg=ffb199&a=work-sans&b=lora&text=Blend&mix=50&fonts=4&a2=oswald&b2=dm-serif-display&mix2=50'
  },
  {
    id: 'pangram',
    label: 'Pangram',
    note: 'Bodoni Moda ↔ Space Grotesk, wrapped',
    query: 'bg=efe9ff&fg=2a1a5e&a=space-grotesk&b=bodoni-moda&text=Sphinx+of+black+quartz%2C+judge+my+vow&mix=50'
  },
  {
    id: 'mono-grotesk',
    label: 'Mono to grotesk',
    note: 'Space Mono ↔ Space Grotesk, two lines',
    query: 'bg=e8e4d8&fg=7c2d12&a=space-mono&b=space-grotesk&text=Mono+%2F+Grotesk%0A0123456789&mix=50&ac=Monospace&bc=Sans+Serif'
  }
]

export const lookThumb = (look) => `${import.meta.env.BASE_URL}looks/${look.id}.svg`

// The query the thumbnail of a look is drawn from.
export function lookThumbQuery(look) {
  const params = new URLSearchParams(look.query)
  for (const [name, value] of Object.entries(look.thumb ?? {})) params.set(name, value)
  return params.toString().replace(/%3A/gi, ':')
}

// Texts for the preview. '' is the default text. Long lines are broken by the
// preview where there is no room for them.
export const textPresets = [
  { id: 'default', label: 'Kerimov', text: '' },
  {
    id: 'characters',
    label: 'A–Z a–z 0–9 !?&',
    title: 'Every primary character: capitals, lowercase, figures and the ASCII symbols',
    text: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ\nabcdefghijklmnopqrstuvwxyz\n0123456789\n!?.,:;\'"()[]{}&@#$%*\n+-=/\\<>^_~|`'
  },
  { id: 'fox', label: 'Quick brown fox', text: 'The quick brown fox jumps over the lazy dog' },
  { id: 'sphinx', label: 'Sphinx', text: 'Sphinx of black quartz, judge my vow' },
  {
    id: 'lorem',
    label: 'Lorem ipsum',
    text: 'Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.'
  },
  { id: 'hamburg', label: 'Hamburgefonstiv', text: 'Hamburgefonstiv' },
  { id: 'kerning', label: 'Kerning', title: 'Pairs that need kerning', text: 'AVATAR Typography WAVE' },
  { id: 'numerals', label: 'Numerals', text: '0123456789\n$1,234.50 + 67% = 8/9' },
  { id: 'punctuation', label: 'Punctuation', text: 'Wait, what?! (Yes: "it" works; #1 & @home.)' }
]
