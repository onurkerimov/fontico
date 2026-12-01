// Build-time switches, read from Vite's env (import.meta.env).
//
// VITE_DISABLE_8_FONTS: set to 1 / true / yes to hide the eight-font (three
// axis) mode, e.g. in production. It is on when the variable is absent.
export function eightFontsEnabled(env = {}) {
  const value = String(env.VITE_DISABLE_8_FONTS ?? '').trim().toLowerCase()
  return !['1', 'true', 'yes', 'on'].includes(value)
}
