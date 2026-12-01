#!/usr/bin/env node
// Checks the built app in Chromium (Playwright): a font that fails to load
// stays in its own slot and can be retried, the overlays draw, the history
// works, and the page is not blocked on the way.
//
//   pnpm --dir apps/main exec vite build
//   node apps/main/scripts/check.mjs [--dist apps/main/dist] [--fonts DIR] [--shots DIR]
//                                    [--cube no]  (a build with VITE_DISABLE_8_FONTS=1)
//
// Fonts are answered from --fonts (see serve.mjs). Exits non-zero on a failure.

import fs from 'node:fs'
import path from 'node:path'
import { loadPlaywright } from '../../../packages/font-morph/scripts/playwright.mjs'
import { defaultFontsDir, routeFonts, serveDist } from './serve.mjs'

const args = {}
const argv = process.argv.slice(2)
for (let i = 0; i < argv.length; i += 2) args[argv[i].slice(2)] = argv[i + 1]
const here = path.dirname(new URL(import.meta.url).pathname)
const dist = path.resolve(args.dist ?? path.join(here, '..', 'dist'))
const fontsDir = args.fonts ?? defaultFontsDir
const shots = args.shots ?? null
if (shots) fs.mkdirSync(shots, { recursive: true })

const { origin, close } = await serveDist(dist)
const { chromium } = await loadPlaywright()
const browser = await chromium.launch()
let failures = 0
const check = (name, ok, detail = '') => {
  if (!ok) failures += 1
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`)
}

async function open(query, { blocked = () => [] } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.addInitScript(() => {
    window.__longest = 0
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) window.__longest = Math.max(window.__longest, entry.duration)
      }).observe({ entryTypes: ['longtask'] })
    } catch { /* no longtask support */ }
  })
  await routeFonts(page, { fontsDir, delay: 60, blocked })
  await page.goto(`${origin}/?${query}`)
  return { page, context, errors }
}
const morph = (page) => page.locator('svg.morph-preview').getAttribute('data-morph')
const waitFor = (page, state) => page.waitForFunction((wanted) => document.querySelector('svg.morph-preview')?.getAttribute('data-morph') === wanted, state, { timeout: 60000 })
const shot = (page, name) => (shots ? page.screenshot({ path: path.join(shots, `${name}.png`) }) : null)

// ---- A font that fails to load, four fonts
{
  let blocked = ['roboto']
  const { page, context, errors } = await open('a=inter&b=playfair-display&fonts=4&a2=roboto&b2=merriweather&mix=50&mix2=50', { blocked: () => blocked })
  await waitFor(page, 'partial')
  await page.waitForTimeout(600)
  const alert = page.locator('.slot-failed [role="alert"]')
  check('four fonts, one blocked: its slot says so', await alert.count() === 1, await alert.first().textContent().catch(() => ''))
  check('the other three fonts show their samples', await page.locator('.slot-sample svg path').count() > 0 && await page.locator('.slot:not(.slot-failed) .slot-sample svg').count() === 3)
  check('the preview draws what it can', await page.locator('svg.morph-preview path[d]').count() > 0)
  check('the status names the font', /Roboto/.test(await page.locator('.status-line').textContent()))
  await shot(page, 'failed-font-four')
  // The rest of the app still works: move the puck, change the text.
  await page.getByRole('button', { name: 'Options, export and share' }).click()
  await page.locator('#preview-text').fill('Still works')
  await page.waitForTimeout(500)
  check('the text still changes', (await page.locator('svg.morph-preview').getAttribute('aria-label')).startsWith('Still works'))
  await page.keyboard.press('Escape')
  // Retry while it is still blocked: stays failed. Then unblock and retry.
  await page.getByRole('button', { name: /Retry loading font A2/ }).click()
  await page.waitForTimeout(700)
  check('retry while still blocked: still failed', await morph(page) === 'partial' && await alert.count() === 1)
  blocked = []
  await page.getByRole('button', { name: /Retry loading font A2/ }).click()
  await waitFor(page, 'ready')
  check('retry once it is reachable: the morph is built', await page.locator('.slot-failed').count() === 0)
  await shot(page, 'failed-font-four-retried')
  // The dice of a failed slot picks another font.
  blocked = ['merriweather']
  await page.evaluate(() => caches.keys().then((names) => Promise.all(names.map((name) => caches.delete(name)))))
  await page.goto(`${origin}/?a=inter&b=playfair-display&fonts=4&a2=roboto&b2=merriweather&mix=50&mix2=50`)
  await waitFor(page, 'partial')
  const before = new URL(page.url()).searchParams.get('b2')
  await page.getByRole('button', { name: 'Random font B2' }).click()
  await page.waitForTimeout(300)
  check('the dice of the failed slot picks another font', new URL(page.url()).searchParams.get('b2') !== before)
  check('no page errors', errors.length === 0, errors.join('; '))
  check('no long task', await page.evaluate(() => window.__longest) < 50, `${Math.round(await page.evaluate(() => window.__longest))} ms`)
  await context.close()
}

// ---- A font that fails to load, two fonts
{
  let blocked = ['playfairdisplay']
  const { page, context, errors } = await open('a=inter&b=playfair-display&mix=50', { blocked: () => blocked })
  await waitFor(page, 'partial')
  await page.waitForTimeout(400)
  check('two fonts, one blocked: the other is drawn', await page.locator('svg.morph-preview path[d]').count() > 0)
  check('its slot offers a retry', await page.getByRole('button', { name: /Retry loading font B/ }).count() === 1)
  await shot(page, 'failed-font-two')
  blocked = []
  await page.getByRole('button', { name: /Retry loading font B/ }).click()
  await waitFor(page, 'ready')
  check('after the retry the two fonts morph', await page.locator('svg.morph-preview path[mask], svg.morph-preview path:not(.plain-glyph)').count() > 0)
  check('no page errors', errors.length === 0, errors.join('; '))
  await context.close()
}

// ---- A second visit takes the fonts from the Cache API
{
  let blocked = []
  const { page, context, errors } = await open('a=inter&b=playfair-display&mix=50', { blocked: () => blocked })
  await waitFor(page, 'ready')
  blocked = ['inter', 'playfairdisplay']
  await page.reload()
  await waitFor(page, 'ready').catch(() => {})
  check('a reload with the network gone still has its fonts', await morph(page) === 'ready')
  check('no page errors', errors.length === 0, errors.join('; '))
  await context.close()
}

// ---- Overlays
for (const [name, query] of [
  ['overlay-two-anchors', 'a=inter&b=playfair-display&mix=50&overlay=anchors'],
  ['overlay-two-structure', 'a=inter&b=playfair-display&mix=50&overlay=structure'],
  ['overlay-two-parts', 'a=inter&b=playfair-display&mix=50&overlay=parts'],
  ['overlay-two-aligned', 'a=inter&b=playfair-display&mix=50&overlay=aligned&align=xo-yo-xs-ys'],
  ['overlay-three-skeleton', 'a=inter&b=playfair-display&fonts=3&c=roboto&mix=33&mix2=33&overlay=skeleton'],
  ['overlay-four-anchors', 'a=inter&b=playfair-display&fonts=4&a2=roboto&b2=merriweather&mix=50&mix2=50&overlay=anchors'],
  ['weight-corner', 'a=inter&b=playfair-display&fonts=4&a2=@700&b2=@900&mix=50&mix2=50']
]) {
  const { page, context, errors } = await open(query)
  await waitFor(page, 'ready')
  if (name.startsWith('overlay')) {
    await page.waitForFunction(() => document.querySelectorAll('svg.morph-preview .skeleton-overlay *').length > 2, null, { timeout: 30000 }).catch(() => {})
    check(`${name}: the overlay draws`, await page.locator('svg.morph-preview .skeleton-overlay *').count() > 2)
  } else {
    check(`${name}: builds`, await page.locator('svg.morph-preview path[d]').count() > 0, (await page.locator('.slot-name').allTextContents()).join(' / '))
  }
  check(`${name}: no page errors`, errors.length === 0, errors.join('; '))
  await page.waitForTimeout(300)
  await shot(page, name)
  await context.close()
}

// ---- Styles, presets and the eight-font cube
{
  const names = (page) => page.locator('.slot-name').allTextContents()
  // A slot with a style: the same file pinned at a weight, by a worker.
  const { page, context, errors } = await open('a=inter:300&b=playfair-display:800&mix=50')
  await waitFor(page, 'ready')
  check('slots with a weight build', await page.locator('svg.morph-preview path[d]').count() > 0, (await names(page)).join(' / '))
  check('and are named by their style', (await names(page)).join(' / ') === 'Inter Light / Playfair Display ExtraBold', (await names(page)).join(' / '))
  // A synthetic slant, and a weight: two axes from one file.
  await page.goto(`${origin}/?a=inter&b=inter:o&fonts=4&a2=inter:700&b2=inter:700o&mix=50&mix2=50`)
  await waitFor(page, 'ready')
  check('weight x slant of one family builds from one file', await page.locator('svg.morph-preview path[d]').count() > 0, (await names(page)).join(' / '))
  // A preset fills the slots.
  await page.goto(`${origin}/?a=inter&b=playfair-display&mix=50`)
  await waitFor(page, 'ready')
  await page.locator('.preset-button').click()
  await page.locator('.preset-item', { hasText: 'Weight range' }).click()
  await waitFor(page, 'ready')
  const preset = new URL(page.url()).searchParams
  check('a preset fills the slots with styles of one family', preset.get('a') === 'inter:100' && preset.get('b') === 'inter:900', `${preset.get('a')} -> ${preset.get('b')}`)
  // The variable font of a weight axis, through the pool.
  await page.getByRole('button', { name: 'Options, export and share' }).click()
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 120000 }),
    page.getByRole('button', { name: 'Variable font' }).click()
  ])
  const bytes = fs.readFileSync(await download.path())
  check('its variable font has a wght axis', bytes.includes(Buffer.from('wght')) && bytes.includes(Buffer.from('fvar')), `${bytes.length} bytes`)
  // An old link with the removed deep matcher opens with the default one.
  await page.goto(`${origin}/?a=inter&b=playfair-display&mix=50&text=Kerimoving&match=deep`)
  await waitFor(page, 'ready')
  check('an old match=deep link builds', await page.locator('svg.morph-preview path:not(.plain-glyph)').count() > 0)
  check('and drops match from the URL', new URL(page.url()).searchParams.get('match') === null)
  check('no page errors', errors.length === 0, errors.join('; '))
  check('no long task', await page.evaluate(() => window.__longest) < 50, `${Math.round(await page.evaluate(() => window.__longest))} ms`)
  await context.close()
}
{
  const cube = 'a=inter&b=inter:o&fonts=8&a2=inter:700&b2=inter:700o&az=roboto&bz=roboto:o&a2z=roboto:700&b2z=roboto:700o&mix=50&mix2=50&mix3=50'
  const { page, context, errors } = await open(cube)
  if (args.cube === 'no') {
    await waitFor(page, 'ready')
    check('without the cube, an eight-font link opens four fonts', await page.locator('.blend-8').count() === 0 && await page.getByRole('button', { name: '8 fonts' }).count() === 0)
    await page.locator('.preset-button').click()
    check('and no preset needs eight', await page.locator('.preset-item', { hasText: 'Weight × Italic × Fonts' }).count() === 0)
  } else {
    await waitFor(page, 'ready')
    check('the eight-font cube builds', await page.locator('svg.morph-preview path:not(.plain-glyph)').count() > 0 && await page.locator('.slot-name:visible').count() === 8)
    await shot(page, 'cube-eight')
    await page.getByRole('button', { name: 'Options, export and share' }).click()
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 180000 }),
      page.getByRole('button', { name: 'Variable font' }).click()
    ])
    const bytes = fs.readFileSync(await download.path())
    check('its variable font has three axes', ['wght', 'slnt', 'MRPH'].every((tag) => bytes.includes(Buffer.from(tag))), `${bytes.length} bytes, ${await page.locator('.menu-status').textContent()}`)
    check('no long task', await page.evaluate(() => window.__longest) < 50, `${Math.round(await page.evaluate(() => window.__longest))} ms`)
  }
  check('no page errors', errors.length === 0, errors.join('; '))
  await context.close()
}

// ---- The preview text of a link without one, and links from before
{
  const label = (page) => page.locator('svg.morph-preview').getAttribute('aria-label')
  const { page, context, errors } = await open('a=inter&b=playfair-display&mix=50')
  await waitFor(page, 'ready')
  check('a fresh load previews "Kerimov"', (await label(page)).startsWith('Kerimov:'), await label(page))
  check('and leaves the text out of the URL', new URL(page.url()).searchParams.get('text') === null)
  await page.goto(`${origin}/?a=inter&b=playfair-display&mix=50&text=Hello`)
  await waitFor(page, 'ready')
  check('a link with a text keeps it', (await label(page)).startsWith('Hello:'), await label(page))
  await page.getByRole('button', { name: 'Options, export and share' }).click()
  await page.locator('#preview-text').fill('')
  await waitFor(page, 'ready')
  check('an emptied text field previews "Kerimov" again', (await label(page)).startsWith('Kerimov:'), await label(page))
  await page.goto(`${origin}/?a=inter&b=playfair-display&mix=50&align=xo-ys&alignby=stem`)
  await waitFor(page, 'ready')
  await page.getByRole('button', { name: 'Options, export and share' }).click()
  const methods = await page.locator('.menu-row select').first().locator('option').allTextContents()
  check('there is no "Main stem" method', !methods.some((name) => /stem/i.test(name)), methods.join(', '))
  check('an old alignby=stem link uses the default method', await page.locator('.menu-row select').first().inputValue() === 'closest' && new URL(page.url()).searchParams.get('alignby') === null)
  check('no page errors', errors.length === 0, errors.join('; '))
  await context.close()
}

// ---- History: every change is an entry, quick ones are folded, Back restores
{
  const { page, context, errors } = await open('a=inter&b=playfair-display&mix=50')
  await waitFor(page, 'ready')
  const length = () => page.evaluate(() => window.history.length)
  const start = await length()
  await page.waitForTimeout(800)
  await page.getByRole('button', { name: '4 fonts' }).click()
  await page.waitForTimeout(900)
  check('a change makes a history entry', await length() === start + 1, `${start} -> ${await length()}`)
  await page.getByRole('button', { name: 'Options, export and share' }).click()
  await page.locator('#preview-text').click()
  await page.keyboard.type('Quick', { delay: 40 })
  await page.waitForTimeout(900)
  check('typing within 700 ms is one entry', await length() === start + 2, `${await length() - start} entries`)
  check('the text is in the URL', new URL(page.url()).searchParams.get('text') === 'Quick')
  await page.goBack()
  await page.waitForTimeout(400)
  check('Back restores the text', new URL(page.url()).searchParams.get('text') === null && new URL(page.url()).searchParams.get('fonts') === '4')
  await page.goBack()
  await page.waitForTimeout(400)
  check('Back again restores two fonts', new URL(page.url()).searchParams.get('fonts') === null && await page.locator('.blend-2').count() === 1)
  await page.goForward()
  await page.waitForTimeout(400)
  check('Forward restores four fonts', new URL(page.url()).searchParams.get('fonts') === '4' && await page.locator('.blend-4').count() === 1)
  await waitFor(page, 'ready')
  check('no page errors', errors.length === 0, errors.join('; '))
  await context.close()
}

// ---- Lines of text, the text presets and the looks
{
  const lines = async (page) => Number(await page.locator('svg.morph-preview').getAttribute('data-lines'))
  const { page, context, errors } = await open('a=inter&b=playfair-display&mix=50&text=One%0ATwo+three')
  await waitFor(page, 'ready')
  check('a newline in the link makes two lines', await lines(page) === 2, `${await lines(page)} lines`)
  check('and stays in the URL as %0A', page.url().includes('text=One%0ATwo+three'), page.url())
  await page.getByRole('button', { name: 'Options, export and share' }).click()
  check('the text field is a textarea with the two lines', await page.locator('textarea#preview-text').inputValue() === 'One\nTwo three')
  await page.locator('.text-presets .chip', { hasText: 'Quick brown fox' }).click()
  await waitFor(page, 'ready')
  check('a long text wraps onto several lines', await lines(page) > 1, `${await lines(page)} lines`)
  const top = await page.locator('svg.morph-preview').evaluate((svg) => {
    const boxes = [...svg.querySelectorAll('path[mask], path:not([mask])')].filter((path) => !path.closest('mask')).map((path) => path.getBoundingClientRect())
    return new Set(boxes.map((box) => Math.round(box.bottom / 40))).size
  })
  check('and its glyphs sit on more than one baseline', top > 1)
  await page.locator('.text-presets .chip').nth(1).click()
  await waitFor(page, 'ready')
  check('the character set is on four lines or more', await lines(page) >= 4, `${await lines(page)} lines`)
  check('with every character in the URL', (new URL(page.url()).searchParams.get('text') ?? '').replace(/\n/g, '').length === 94)
  const [svgFile] = await Promise.all([
    page.waitForEvent('download', { timeout: 30000 }),
    page.getByRole('button', { name: 'SVG' }).click()
  ])
  const svgText = fs.readFileSync(await svgFile.path(), 'utf8')
  const parsed = await page.evaluate((text) => {
    const doc = new DOMParser().parseFromString(text, 'image/svg+xml')
    return { broken: Boolean(doc.querySelector('parsererror')), paths: doc.querySelectorAll('path').length }
  }, svgText)
  check('its SVG export is well-formed and has the glyphs', !parsed.broken && parsed.paths > 80, `${parsed.paths} paths`)
  const [pngFile] = await Promise.all([
    page.waitForEvent('download', { timeout: 30000 }),
    page.getByRole('button', { name: 'PNG' }).click()
  ])
  check('its PNG export downloads', fs.statSync(await pngFile.path()).size > 5000)
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '4 fonts' }).click()
  await waitFor(page, 'ready')
  check('four fonts draw the same lines', await lines(page) >= 4 && await page.locator('svg.morph-preview path[d]').count() > 80, `${await lines(page)} lines`)
  const three = new URL(page.url())
  three.searchParams.set('fonts', '3')
  three.searchParams.set('c', 'roboto')
  await page.goto(three.href)
  await waitFor(page, 'ready')
  check('three fonts too', await lines(page) >= 4 && await page.locator('svg.morph-preview path[d]').count() > 80, `${await lines(page)} lines`)
  await shot(page, 'lines-three')
  // A look: opens as one history entry, Back returns.
  await page.goto(`${origin}/?a=inter&b=lora&mix=20&text=Before`)
  await waitFor(page, 'ready')
  await page.waitForTimeout(800)
  await page.locator('.look-button').click()
  await page.waitForFunction(() => [...document.querySelectorAll('.look-card img')].every((image) => image.complete))
  const thumbs = await page.locator('.look-card img').evaluateAll((images) => images.map((image) => image.naturalWidth > 0))
  check('every look has a thumbnail', thumbs.length >= 6 && thumbs.every(Boolean), `${thumbs.filter(Boolean).length} of ${thumbs.length}`)
  check('one of them is Negative Space', await page.locator('.look-card', { hasText: 'Negative Space' }).count() === 1)
  await shot(page, 'looks')
  await page.locator('.look-card', { hasText: 'Sans to serif' }).click()
  await waitFor(page, 'ready')
  const look = new URL(page.url()).searchParams
  check('a look sets fonts, colours and text', look.get('b') === 'playfair-display' && look.get('bg') === 'f3efe6' && look.get('text') === 'Typography', page.url())
  await page.locator('.look-button').click()
  check('and is marked in the gallery', await page.locator('.look-card.active', { hasText: 'Sans to serif' }).count() === 1)
  await page.keyboard.press('Escape')
  await page.goBack()
  await page.waitForTimeout(400)
  check('Back returns to what was there', new URL(page.url()).searchParams.get('text') === 'Before' && new URL(page.url()).searchParams.get('b') === 'lora', page.url())
  check('no page errors', errors.length === 0, errors.join('; '))
  await context.close()
}

// ---- A phone (iPhone 14 Pro, 393 x 852): nothing wider than the screen
for (const [name, query] of [
  ['phone-two', 'a=inter&b=playfair-display&mix=50'],
  ['phone-four', 'a=inter&b=playfair-display&fonts=4&a2=roboto&b2=merriweather&mix=50&mix2=50&overlay=skeleton'],
  ['phone-eight', 'a=inter&b=inter:o&fonts=8&a2=inter:700&b2=inter:700o&az=roboto&bz=roboto:o&a2z=roboto:700&b2z=roboto:700o&mix=50&mix2=50&mix3=50']
]) {
  if (name === 'phone-eight' && args.cube === 'no') continue
  const context = await browser.newContext({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true })
  const page = await context.newPage()
  await routeFonts(page, { fontsDir, delay: 60 })
  await page.goto(`${origin}/?${query}`)
  await waitFor(page, 'ready')
  const wide = () => page.evaluate(() => {
    const width = document.documentElement.clientWidth
    const outside = [...document.querySelectorAll('body *')].filter((element) => {
      const box = element.getBoundingClientRect()
      return box.width > 0 && !element.closest('svg') && (box.right > width + 0.5 || box.left < -0.5)
    })
    return { scroll: document.documentElement.scrollWidth - width, outside: outside.map((element) => element.className || element.tagName).slice(0, 4) }
  })
  let found = await wide()
  check(`${name}: fits the width of the screen`, found.scroll <= 0 && !found.outside.length, found.outside.join(', '))
  const names = await page.locator('.slot-name:visible').evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().height))
  check(`${name}: names and dice are large enough to tap`, names.every((height) => height >= 30) && await page.locator('.slot-dice:visible').count() === names.length)
  for (const button of ['.look-button', '.preset-button', 'button[aria-label="Options, export and share"]']) {
    await page.locator(button).tap()
    await page.waitForTimeout(150)
    found = await wide()
    check(`${name}: ${button} opens within the screen`, await page.locator('.menu').count() === 1 && found.scroll <= 0 && !found.outside.length, found.outside.join(', '))
    await page.locator(button).tap()
  }
  await page.locator('.slot-name:visible').last().tap()
  await page.waitForTimeout(150)
  found = await wide()
  check(`${name}: a font picker opens within the screen`, await page.locator('.picker').count() === 1 && found.scroll <= 0 && !found.outside.length, found.outside.join(', '))
  await shot(page, name)
  await context.close()
}

await browser.close()
close()
console.log(failures ? `${failures} check(s) failed` : 'all checks passed')
process.exit(failures ? 1 : 0)
