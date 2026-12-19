/** The WCAG relative luminance of a `#rgb` or `#rrggbb` colour, or null for anything else. */
export function relativeLuminance(colour: string): number | null {
  const digits = /^#(?:([0-9a-f]{3})|([0-9a-f]{6}))$/i.exec(colour)
  if (!digits) return null
  const hex = digits[2] ?? digits[1].replace(/./g, '$&$&')
  const [r, g, b] = [0, 2, 4].map((at) => {
    const channel = parseInt(hex.slice(at, at + 2), 16) / 255
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** The WCAG contrast of two luminances, 1 to 21. */
export function contrastOf(a: number, b: number): number {
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

/** Black or white, whichever stands out more; one of the two always reaches 4.58:1. */
export function readableTextOn(background: string): string | null {
  const luminance = relativeLuminance(background)
  if (luminance === null) return null
  return contrastOf(luminance, 0) >= contrastOf(luminance, 1) ? '#000000' : '#ffffff'
}
