import assert from 'node:assert/strict'
import { test } from 'node:test'
import { eightFontsEnabled } from '../../../apps/main/src/features.js'

test('the eight-font mode is on unless VITE_DISABLE_8_FONTS turns it off', () => {
  assert.equal(eightFontsEnabled({}), true)
  assert.equal(eightFontsEnabled(), true)
  assert.equal(eightFontsEnabled({ VITE_DISABLE_8_FONTS: '' }), true)
  assert.equal(eightFontsEnabled({ VITE_DISABLE_8_FONTS: '0' }), true)
  assert.equal(eightFontsEnabled({ VITE_DISABLE_8_FONTS: 'false' }), true)
  for (const value of ['1', 'true', 'TRUE', 'yes', 'on', ' 1 ']) {
    assert.equal(eightFontsEnabled({ VITE_DISABLE_8_FONTS: value }), false, value)
  }
})
