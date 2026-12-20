import type { Locator } from '@playwright/test'

export interface TextContrast {
  /** The `data-example` the text belongs to, or '' for the gallery page itself. */
  example: string
  text: string
  ratio: number
  /** How to find the element: its tag and classes. */
  element: string
  /** The selectors, of those passed in, that match the element. */
  matches: string[]
}

/**
 * The WCAG contrast of every visible piece of text below `root`, placeholders, field values
 * and words a stylesheet adds included. Text in disabled controls is left out, as WCAG does.
 *
 * Colours are resolved by the browser and blended through every translucent background and opacity
 * up to the page, so `color-mix()` and faded rows give the ratio a reader sees. Text laid over an
 * element that is not its ancestor is measured against its own ancestors.
 */
export function measureContrast(root: Locator, selectors: string[] = []): Promise<TextContrast[]> {
  return measure(root, { selectors, of: 'text' })
}

/**
 * The contrast of every stroke and fill drawn by the visible icons below `root`, measured the same way;
 * `text` is the property. Separate from the text, because an icon may be decoration, which needs no
 * contrast, so only a caller that knows what its icons mean can ask for a minimum.
 */
export function measureIconContrast(root: Locator): Promise<TextContrast[]> {
  return measure(root, { selectors: [], of: 'icons' })
}

function measure(root: Locator, options: { selectors: string[]; of: 'text' | 'icons' }): Promise<TextContrast[]> {
  return root.evaluate(async (rootElement, { selectors: candidates, of }) => {
    type Colour = [r: number, g: number, b: number, a: number]

    // A colour read half-way through a fade is not one the reader is left with. Endless animations
    // (spinners) never finish and are not waited for.
    await Promise.all(
      document
        .getAnimations()
        .filter((animation) => Number.isFinite(animation.effect?.getComputedTiming().endTime as number))
        .map((animation) => animation.finished.catch(() => undefined)),
    )

    const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
    const cache = new Map<string, Colour>()
    const parse = (css: string): Colour => {
      let colour = cache.get(css)
      if (!colour) {
        canvas.clearRect(0, 0, 1, 1)
        canvas.fillStyle = css
        canvas.fillRect(0, 0, 1, 1)
        const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data
        colour = [r, g, b, a / 255]
        cache.set(css, colour)
      }
      return colour
    }
    const over = (top: Colour, below: Colour): Colour => {
      const alpha = top[3] + below[3] * (1 - top[3])
      if (alpha === 0) return [0, 0, 0, 0]
      const mix = (i: 0 | 1 | 2) => (top[i] * top[3] + below[i] * below[3] * (1 - top[3])) / alpha
      return [mix(0), mix(1), mix(2), alpha]
    }
    const luminance = (colour: Colour) => {
      const [r, g, b] = colour.slice(0, 3).map((channel) => {
        const c = channel / 255
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
      })
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const ratioOf = (element: Element, css: string) => {
      let text = parse(css)
      let background: Colour = [0, 0, 0, 0]
      for (let node: Element | null = element; node; node = node.parentElement) {
        const style = getComputedStyle(node)
        const own = parse(style.backgroundColor)
        const opacity = Number(style.opacity)
        text = over(text, own)
        background = over(background, own)
        text = [text[0], text[1], text[2], text[3] * opacity]
        background = [background[0], background[1], background[2], background[3] * opacity]
      }
      const page: Colour = [255, 255, 255, 1]
      const [light, dark] = [luminance(over(text, page)), luminance(over(background, page))].sort((a, b) => b - a)
      return (light + 0.05) / (dark + 0.05)
    }

    const results: TextContrast[] = []
    const add = (element: Element, text: string, css: string, sized = element) => {
      const box = sized.getBoundingClientRect()
      if (box.width <= 1 || box.height <= 1 || !element.checkVisibility({ visibilityProperty: true })) return
      // Kept for screen readers, in a box of one pixel.
      if (element.closest('.p-hidden-accessible')) return
      if (!/[\p{L}\p{N}]/u.test(text) || element.closest('[disabled], [aria-disabled="true"], .p-disabled')) return
      results.push({
        example: element.closest<HTMLElement>('[data-example]')?.dataset.example ?? '',
        text: text.trim().slice(0, 40),
        ratio: Math.floor(ratioOf(element, css) * 100) / 100,
        element: [element.localName, ...Array.from(element.classList)].join('.'),
        matches: candidates.filter((selector) => element.matches(selector)),
      })
    }

    for (const element of [rootElement, ...Array.from(rootElement.querySelectorAll('*'))]) {
      if (of === 'icons') {
        // Groups and definitions pass their paint on without drawing it themselves.
        if (!(element instanceof SVGGeometryElement) || element.closest('defs, clipPath, mask')) continue
        const { stroke, fill } = getComputedStyle(element)
        // The size is the icon's, because the box of a horizontal line has no height.
        const icon = element.ownerSVGElement!
        if (stroke !== 'none') add(element, 'stroke', stroke, icon)
        // A line has no inside to fill, whatever its computed fill says.
        if (fill !== 'none' && !(element instanceof SVGLineElement)) add(element, 'fill', fill, icon)
        continue
      }
      if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
        // Its value is not drawn.
        if (['checkbox', 'radio', 'file', 'hidden'].includes(element.type)) continue
        if (element.value) add(element, element.value, getComputedStyle(element).color)
        else add(element, element.placeholder, getComputedStyle(element, '::placeholder').color)
        continue
      }
      const text = Array.from(element.childNodes)
        .filter((node) => node.nodeType === Node.TEXT_NODE)
        .map((node) => node.textContent)
        .join('')
      if (text.trim()) add(element, text, getComputedStyle(element).color)
      for (const pseudo of ['::before', '::after']) {
        const { content, color } = getComputedStyle(element, pseudo)
        // Only a plain string: a counter or an image is computed to its notation, not to what is drawn.
        if (/^"[^"]*"$/.test(content)) add(element, content.slice(1, -1), color)
      }
    }
    return results
  }, options)
}

export const MINIMUM_RATIO = 4.5
/** Room for rounding between two runs, far below a change anyone could see. */
const TOLERANCE = 0.05

export interface ListedText {
  example: string
  selector: string
}

export interface AcceptedContrast extends ListedText {
  measured: number
}

const isListed = ({ example, selector }: ListedText) => (text: TextContrast) =>
  text.example === example && text.matches.includes(selector)

/** The listed texts that were not measured: a text that is not there cannot be called readable. */
export function notMeasured(texts: TextContrast[], listed: ListedText[]): string[] {
  return listed.filter((entry) => !texts.some(isListed(entry))).map(({ example, selector }) => `${example} "${selector}"`)
}

/**
 * Compares measured text with the accepted exceptions.
 *
 * An exception accepts only text with the ratio it names, and it is itself wrong when its selector
 * also matches other text: a readable element it matches could lose its contrast without a failure.
 *
 * @returns what is wrong, in words; empty when every text is readable or accepted
 */
export function judgeContrast(texts: TextContrast[], accepted: AcceptedContrast[]): string[] {
  const describe = ({ example, element, text, ratio }: TextContrast) => `${ratio} ${example} <${element}> "${text}"`
  const matched = (exception: AcceptedContrast) => texts.filter(isListed(exception))
  const fits = (exception: AcceptedContrast, { ratio }: TextContrast) =>
    ratio < MINIMUM_RATIO && Math.abs(ratio - exception.measured) <= TOLERANCE

  const explained = new Set(accepted.flatMap((exception) => matched(exception).filter((text) => fits(exception, text))))
  const problems = texts
    .filter((text) => text.ratio < MINIMUM_RATIO && !explained.has(text))
    .map((text) => `below ${MINIMUM_RATIO}: ${describe(text)}`)
  for (const exception of accepted) {
    const name = `${exception.example} "${exception.selector}" (${exception.measured})`
    const found = matched(exception)
    if (!found.length) problems.push(`exception without a text: ${name}`)
    for (const text of found) {
      if (!fits(exception, text)) problems.push(`exception ${name} also matches ${describe(text)}`)
    }
  }
  return [...new Set(problems)]
}
