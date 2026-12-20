import { vi } from 'vitest'

// A window whose width the test sets. jsdom has no layout and answers no media query, so `matchMedia` is
// replaced by one that reads the width out of the query and tells its listeners when the answer changes.

interface FakeQuery extends EventTarget {
  media: string
  matches: boolean
}

export function fakeViewport(width: number) {
  const queries: FakeQuery[] = []
  let current = width
  const answer = (query: string) => {
    const limits = [...query.matchAll(/\((min|max)-width:\s*([\d.]+)px\)/g)]
    return limits.length > 0 && limits.every(([, side, px]) => (side === 'min' ? current >= +px : current <= +px))
  }
  vi.spyOn(window, 'matchMedia').mockImplementation((media) => {
    const query = Object.assign(new EventTarget(), { media, matches: answer(media) })
    queries.push(query)
    return query as unknown as MediaQueryList
  })
  // Before the media queries, as in a browser.
  function resize(next: number) {
    current = next
    window.dispatchEvent(new Event('resize'))
  }
  function answerQueries() {
    // As in a browser: every answer is new before the first listener hears about it.
    const changed = queries.filter((query) => query.matches !== answer(query.media))
    for (const query of changed) query.matches = !query.matches
    for (const query of changed) query.dispatchEvent(Object.assign(new Event('change'), { matches: query.matches }))
  }
  return {
    resizeTo(next: number) {
      resize(next)
      answerQueries()
    },
    /** The two steps apart, for what happens between them: a browser runs all microtasks after every listener. */
    resize,
    answerQueries,
  }
}
