import { describe, expect, it } from 'vitest'
import { contrastOf, readableTextOn, relativeLuminance } from './contrast'

const contrast = (a: string, b: string) => contrastOf(relativeLuminance(a)!, relativeLuminance(b)!)

describe('contrast', () => {
  it('matches the published WCAG values', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 5)
    expect(contrast('#ffffff', '#ffffff')).toBe(1)
    expect(contrast('#767676', '#ffffff')).toBeCloseTo(4.54, 2)
    expect(contrast('#888888', '#ffffff')).toBeCloseTo(3.54, 2)
    expect(contrast('#2aabd2', '#ffffff')).toBeCloseTo(2.67, 2)
    expect(contrast('#FFF', '#000')).toBeCloseTo(21, 5)
  })

  it.each(['', 'red', '#12', '#1234', '#12345g', 'rgb(0,0,0)'])('has no luminance for "%s"', (colour) => {
    expect(relativeLuminance(colour)).toBeNull()
    expect(readableTextOn(colour)).toBeNull()
  })

  it('chooses the better of black and white', () => {
    expect(readableTextOn('#888888')).toBe('#000000')
    expect(readableTextOn('#2aabd2')).toBe('#000000')
    expect(readableTextOn('#1e7a97')).toBe('#ffffff')
    expect(readableTextOn('#ffffff')).toBe('#000000')
    expect(readableTextOn('#000000')).toBe('#ffffff')
  })

  it('reaches 4.5:1 on every colour', () => {
    // Every grey, the boundary between black and white text included, and a cube of all hues.
    const steps = ['00', '33', '66', '77', '99', 'cc', 'ff']
    const cube = steps.flatMap((r) => steps.flatMap((g) => steps.map((b) => `#${r}${g}${b}`)))
    const greys = Array.from({ length: 256 }, (_, v) => `#${v.toString(16).padStart(2, '0').repeat(3)}`)
    const worst = Math.min(...[...cube, ...greys].map((c) => contrast(c, readableTextOn(c)!)))
    expect(worst).toBeGreaterThanOrEqual(4.5)
  })
})
