import type { DocumentListItem } from '../api/document'

// The document part of the API, kept in memory, in the place of `api/client`. It stores what it is told, so
// that a test can read back what a click has changed and not only which calls it made.

interface Config {
  params?: Record<string, unknown>
  signal?: AbortSignal
}

const TAGS = [
  { id: 'x', name: 'Xylophone', color: '#884422', parent: null },
  { id: 'y', name: 'Yoga', color: '#224488', parent: null, synonyms: ['stretching'] },
]

const server = {
  documents: [] as DocumentListItem[],
  deleted: [] as string[],
  /** Every request, as "GET /document/list", with its parameters. */
  requests: [] as Array<{ call: string; params: Record<string, unknown>; body?: unknown; signal?: AbortSignal }>,
  /** Answers with an error as long as it returns true. */
  refuses: (_call: string): boolean => false,
  /** What somebody in between answers instead, such as the page of a proxy. The server never hears of the call. */
  intercepts: (_call: string): unknown => undefined,
  /** Waits before it answers. */
  pause: (_call: string): Promise<void> | undefined => undefined,

  reset(titles: string[] = []) {
    server.documents = titles.map(makeDocument)
    server.deleted = []
    server.requests = []
    server.refuses = () => false
    server.intercepts = () => undefined
    server.pause = () => undefined
  },
  listRequests: () => server.requests.filter(({ call }) => call === 'GET /document/list').map(({ params }) => params),
  calls: (verb: string) => server.requests.map(({ call }) => call).filter((call) => call.startsWith(verb)),
  tagsOf: (id: string) => server.documents.find((document) => document.id === id)!.tags.map((tag) => tag.id),
}
export { server as documentServer }

function makeDocument(title: string, index: number): DocumentListItem {
  return {
    id: `doc-${index}`,
    title,
    description: null,
    create_date: Date.UTC(2026, 0, 1 + index),
    update_date: Date.UTC(2026, 0, 1 + index),
    language: 'deu',
    file_id: null,
    file_count: index + 1,
    tags: [],
    shared: false,
  } as unknown as DocumentListItem
}

function list(params: Record<string, unknown>) {
  const words = String(params.search ?? '')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
  const found = server.documents
    .filter((document) => params.favorites !== 'me' || document.favorite)
    .filter((document) =>
      words.every((word) =>
        /^!?tag:/.test(word)
          ? document.tags.some((tag) => word.endsWith(`tag:${tag.name.toLowerCase()}`)) !== word.startsWith('!')
          : document.title.toLowerCase().split(/\s+/).some((part) => part.startsWith(word)),
      ),
    )
    .sort((a, b) => (params.sort_column === 1 ? a.title.localeCompare(b.title) : a.create_date - b.create_date))
  if (!params.asc) found.reverse()
  const offset = Number(params.offset ?? 0)
  return { total: found.length, documents: found.slice(offset, offset + Number(params.limit ?? 10)) }
}

/** Here the tag x is the parent of y, so a document with both does not need it. */
function reduce(form: URLSearchParams) {
  const affected = server.documents.filter(
    ({ id, tags }) => form.getAll('documents').includes(id) && ['x', 'y'].every((tag) => tags.some((own) => own.id === tag)),
  )
  if (form.get('dryRun') !== 'true') {
    server.documents = server.documents.map((document) =>
      affected.includes(document) ? { ...document, tags: document.tags.filter(({ id }) => id !== 'x') } : document,
    )
  }
  const documents = affected.map(({ id }) => ({ id, tags: [{ id: 'x', name: 'Xylophone', path: 'Xylophone' }] }))
  return { documents, skipped: [], count: documents.length }
}

function answer(verb: string, url: string, body: unknown, params: Record<string, unknown>): unknown {
  if (url === '/document/list') return list(params)
  if (url === '/tag/list') return { tags: TAGS }
  if (url === '/tag/stats') return { stats: { x: 2, y: 1 }, subtree_stats: {} }
  if (url === '/tag/facets') return { facets: { y: 1 }, subtree_facets: {}, total: 1 }
  if (url === '/tag/reduce') return reduce(body as URLSearchParams)
  if (url === '/savedfilter') return { saved_filters: [], published_filters: [] }
  if (url === '/file/list') {
    const { file_count: count = 0 } = server.documents.find(({ id }) => id === params.id) ?? {}
    return { files: Array.from({ length: count }, (_, i) => ({ id: `${params.id}-file-${i}`, name: `${i}.pdf`, size: 100 })) }
  }
  if (url === '/file/zip') return new Blob(['zip'])

  const [, id, action] = /^\/document\/([^/]+)(?:\/(\w+))?$/.exec(url) ?? []
  const document = server.documents.find((candidate) => candidate.id === id)
  if (!document) return {}
  if (action === 'duplicate') {
    const copy = { ...document, id: `${id}-copy` }
    server.documents = [...server.documents, copy]
    return { id: copy.id }
  }
  if (verb === 'GET') return { writable: true, files: [], creator: 'alice', ...document }
  if (verb === 'DELETE') {
    server.documents = server.documents.filter((candidate) => candidate !== document)
    server.deleted.push(id)
  }
  if (verb === 'POST') {
    const form = body as URLSearchParams
    if (form.get('partial') !== 'true' && !(form.has('title') && form.has('language'))) {
      throw Object.assign(new Error('title and language are required'), { response: { status: 400, data: {} } })
    }
    const next = { ...document, title: form.get('title') ?? document.title, language: form.get('language') ?? document.language }
    // As the server does it: the tags sent are all the tags the document has afterwards.
    if (form.has('tags')) next.tags = TAGS.filter((tag) => form.getAll('tags').includes(tag.id))
    if (form.get('tags_reset') === 'true' || form.getAll('clear').includes('tags')) next.tags = []
    server.documents = server.documents.map((candidate) => (candidate === document ? next : candidate))
  }
  return { id }
}

async function request(verb: string, url: string, body: unknown, config: Config = {}) {
  const call = `${verb} ${url}`
  server.requests.push({ call, params: { ...config.params }, body, signal: config.signal })
  const refused = server.refuses(call)
  await server.pause(call)
  if (refused) throw Object.assign(new Error('refused'), { response: { status: 500, data: {} } })
  const intercepted = server.intercepts(call)
  if (intercepted !== undefined) return { data: intercepted }
  // A copy, as if it had come over the network.
  const data = answer(verb, url, body, config.params ?? {})
  return { data: data instanceof Blob ? data : structuredClone(data) }
}

export const client = {
  get: (url: string, config?: Config) => request('GET', url, undefined, config),
  delete: (url: string, config?: Config) => request('DELETE', url, undefined, config),
  post: (url: string, body?: unknown, config?: Config) => request('POST', url, body, config),
  put: (url: string, body?: unknown, config?: Config) => request('PUT', url, body, config),
}
