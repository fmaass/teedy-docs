// The gallery's stand-in for the backend: a fixed answer per API call the gallery is known to make.
// The development server asks it before its own proxy does (vite.config.ts), so images and the
// requests the app makes while it starts are covered as well as the components' own calls.
import * as fixtures from './fixtures'

export interface FixtureAnswer {
  status: number
  type: string
  body: string
}

const json = (data: unknown, status = 200): FixtureAnswer => ({
  status,
  type: 'application/json',
  body: JSON.stringify(data),
})
const text = (type: string, body: string): FixtureAnswer => ({ status: 200, type, body })
const image = (shape: string) =>
  text('image/svg+xml', `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 90">${shape}</svg>`)
const ok = () => json({ status: 'ok' })
const missing = () => json({ type: 'NotFound' }, 404)

type Route = [method: string, path: RegExp, answer: (id: string) => FixtureAnswer]

const ROUTES: Route[] = [
  ['GET', /^\/user$/, () => json(fixtures.user)],
  ['GET', /^\/theme$/, () => json(fixtures.theme)],
  ['GET', /^\/theme\/stylesheet$/, () => text('text/css', '')],
  ['GET', /^\/theme\/image\/favicon$/, () => image('<circle cx="60" cy="45" r="40" fill="#2aabd2"/>')],
  ['GET', /^\/tag\/list$/, () => json({ tags: fixtures.tags })],
  ['GET', /^\/tag\/stats$/, () => json({ stats: fixtures.tagCounts, subtree_stats: fixtures.subtreeCounts })],
  [
    'GET',
    /^\/tag\/facets$/,
    () => json({ facets: fixtures.tagCounts, subtree_facets: fixtures.subtreeCounts, total: 3 }),
  ],
  ['GET', /^\/tag\/icon$/, () => json({ icons: fixtures.tagIcons })],
  [
    'GET',
    /^\/tag\/icon\/([^/]+)\/data$/,
    (id) =>
      id === fixtures.missingId
        ? missing()
        : image(id === fixtures.tagIcons[0].id ? '<circle cx="60" cy="45" r="40"/>' : '<path d="M20 5h80v80H20z"/>'),
  ],
  [
    'GET',
    /^\/file\/([^/]+)\/data$/,
    () => image('<path d="M0 0h120v90H0z" fill="#cbd5e1"/><path d="M15 20h90M15 40h90M15 60h60" stroke="#475569"/>'),
  ],
  ['GET', /^\/acl\/target\/search$/, () => json(fixtures.aclTargets)],
  ['PUT', /^\/acl$/, ok],
  ['DELETE', /^\/acl\/.+$/, ok],
  ['PUT', /^\/favorite\/([^/]+)$/, favorite],
  ['DELETE', /^\/favorite\/([^/]+)$/, favorite],
]

function favorite(id: string): FixtureAnswer {
  return id === fixtures.refusedDocumentId ? json({ type: 'UnknownError' }, 500) : ok()
}

/**
 * The answer to one API call, or null for a call the gallery is not known to make.
 *
 * @param path the request path below `/api`, with or without a query
 */
export function answerFixture(method: string, path: string): FixtureAnswer | null {
  const pathname = path.split('?')[0]
  for (const [routeMethod, pattern, answer] of ROUTES) {
    const match = routeMethod === method ? pattern.exec(pathname) : null
    if (match) return answer(match[1])
  }
  return null
}
