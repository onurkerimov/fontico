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

// ---- Styles, presets, the deep matcher and the eight-font cube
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
  // The deep matcher is its own build (and its own cache entry).
  await page.goto(`${origin}/?a=inter&b=playfair-display&mix=50&text=Kerimoving&match=deep`)
  await waitFor(page, 'ready')
  check('match=deep builds', await page.locator('svg.morph-preview path:not(.plain-glyph)').count() > 0)
  await page.getByRole('button', { name: 'Options, export and share' }).click()
  check('and shows in the menu', (await page.locator('.menu select').evaluateAll((list) => list.map((item) => item.value))).includes('deep'))
  await page.locator('.menu select').filter({ hasText: 'Deep (script)' }).selectOption('default')
  await waitFor(page, 'ready')
  check('switching the matcher off drops it from the URL', new URL(page.url()).searchParams.get('match') === null)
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

await browser.close()
close()
console.log(failures ? `${failures} check(s) failed` : 'all checks passed')
process.exit(failures ? 1 : 0)
