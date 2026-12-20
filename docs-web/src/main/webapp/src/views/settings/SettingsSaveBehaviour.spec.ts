import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, disposePinia, getActivePinia, setActivePinia } from 'pinia'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import PrimeVue from 'primevue/config'
import ToastService from 'primevue/toastservice'
import ConfirmationService from 'primevue/confirmationservice'

// The settings pages as the app assembles them: the real router with its guards, the real shell, the
// real dialogs. Only the HTTP client is replaced, by a server that keeps what is posted to an address and
// answers it on the next read of that address, so a remount shows what a reload would.
const http = vi.hoisted(() => ({
  stored: new Map<string, unknown>(),
  refusals: new Map<string, unknown>(),
  held: new Map<string, Promise<unknown>>(),
  // Reads that answer only once released, with what is stored by then.
  heldReads: new Map<string, Promise<unknown>>(),
  // What a write does to the stored reads besides filling in its own address.
  effects: new Map<string, (body: unknown) => void>(),
  writes: [] as string[],
}))
const loadDocument = vi.hoisted(() => vi.fn())
vi.mock('../../loadDocument', () => ({ loadDocument }))
vi.mock('../../api/client', () => {
  const parse = (value: string): unknown =>
    value === 'true' ? true : value === 'false' ? false : /^\d+$/.test(value) ? Number(value) : value
  const get = (url: string): Promise<unknown> => {
    if (http.heldReads.has(url)) {
      const held = http.heldReads.get(url)!
      http.heldReads.delete(url)
      return held.then(() => get(url))
    }
    if (!http.stored.has(url)) return new Promise(() => {})
    const data = http.stored.get(url)
    if (data instanceof Error) return Promise.reject(data)
    return Promise.resolve({ data: typeof data === 'object' && data ? structuredClone(data) : data })
  }
  const write = (verb: string) => (url: string, body?: unknown) => {
    const key = `${verb} ${url}`
    http.writes.push(key)
    if (http.refusals.has(key)) return Promise.reject(http.refusals.get(key))
    if (http.held.has(key)) return http.held.get(key)!.then(() => ({ data: {} }))
    const record = http.stored.get(url)
    if (body instanceof URLSearchParams && typeof record === 'object' && record) {
      for (const [name, value] of body.entries()) (record as Record<string, unknown>)[name] = parse(value)
    }
    http.effects.get(key)?.(body)
    return Promise.resolve({ data: {} })
  }
  return { default: { get, post: write('post'), put: write('put'), delete: write('delete') } }
})

import App from '../../App.vue'
import router from '../../router'
import { i18n } from '../../i18n'
import { useAuthStore } from '../../stores/auth'
import { forgetPageShell } from '../../shellPreference'
import ToastEventBus from 'primevue/toasteventbus'

vi.setConfig({ testTimeout: 20_000 })

type Shell = 'old' | 'new'

function refusal(status: number, data: unknown) {
  return Object.assign(new Error(`status ${status}`), { response: { status, data } })
}

let wrapper: VueWrapper | undefined
let queryClient: QueryClient

interface ToastShown {
  severity?: string
  summary?: string
  detail?: string
  life?: number
}
const toasts: ToastShown[] = []
ToastEventBus.on('add', (message: ToastShown) => toasts.push(message))
// The toast adds its own id to the message it shows.
const failures = () =>
  toasts.filter((m) => m.severity === 'error').map(({ severity, summary, detail, life }) => ({ severity, summary, detail, life }))
let shown: { path: string; shell: Shell } | undefined

function signIn() {
  const auth = useAuthStore()
  auth.user = { anonymous: false, username: 'admin', base_functions: ['ADMIN'] } as unknown as typeof auth.user
  auth.initialized = true
}

async function open(path: string, shell: Shell = 'new') {
  localStorage.setItem('teedy-shell', shell)
  forgetPageShell()
  setActivePinia(createPinia())
  signIn()
  await router.push(path)
  // As the app's own client has it (src/queryClient.ts), but without the retry.
  queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, refetchOnWindowFocus: false, retry: false } } })
  wrapper = mount(App, {
    attachTo: document.body,
    global: {
      plugins: [
        router,
        i18n,
        PrimeVue,
        ToastService,
        ConfirmationService,
        [VueQueryPlugin, { queryClient }],
      ],
    },
  })
  shown = { path, shell }
  await flushPromises()
}

/** A new document: nothing of the page survives but what the server stored. */
async function reload() {
  const { path, shell } = shown!
  wrapper!.unmount()
  disposePinia(getActivePinia()!)
  document.body.replaceChildren()
  await open(path, shell)
}

const question = () => document.querySelector<HTMLElement>('[role="alertdialog"]')
const field = (selector: string) => document.querySelector<HTMLInputElement>(selector)!

async function type(selector: string, value: string) {
  const input = field(selector)
  expect(input, selector).not.toBeNull()
  input.value = value
  input.dispatchEvent(new Event('input'))
  await flushPromises()
}

function buttonIn(root: ParentNode, name: string) {
  return Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => (b.getAttribute('aria-label') ?? b.textContent!.trim()) === name,
  )
}

async function click(root: ParentNode | null, name: string) {
  const button = buttonIn(root!, name)
  expect(button, `the button "${name}"`).toBeDefined()
  button!.click()
  await flushPromises()
}

/** The Save of the card that holds the field. */
const saveCard = (selector: string) => click(field(selector).closest('.p-card'), 'Save')

/** Asks for the settings hub. A question holds the navigation up, so it is not waited for then. */
async function leave() {
  await Promise.race([router.push('/settings'), new Promise((resolve) => setTimeout(resolve, 100))])
  await flushPromises()
}

function accessibleName(el: HTMLElement): string {
  const label = el.getAttribute('aria-label')
  if (label?.trim()) return label.trim()
  const by = el.getAttribute('aria-labelledby')
  if (by) return by.split(/\s+/).map((id) => document.getElementById(id)?.textContent?.trim() ?? '').join(' ').trim()
  const forId = el.id ? document.querySelector(`label[for="${el.id}"]`) : null
  if (forId) return forId.textContent!.trim()
  return el.closest('label')?.textContent?.trim() ?? ''
}

const switchNames = () =>
  Array.from(document.querySelectorAll<HTMLElement>('[role="switch"]'), accessibleName)

beforeEach(() => {
  localStorage.clear()
  http.writes.length = 0
  http.refusals.clear()
  http.held.clear()
  http.heldReads.clear()
  http.effects.clear()
  toasts.length = 0
  const app = () => http.stored.get('/app') as Record<string, unknown>
  const theme = () => http.stored.get('/theme') as Record<string, unknown>
  http.effects.set('post /app/config', (body) => {
    for (const [name, value] of (body as URLSearchParams).entries()) app()[name] = value
  })
  http.effects.set('post /app/footer_links', (body) => {
    app().footer_links = JSON.parse((body as URLSearchParams).get('links')!)
  })
  http.effects.set('put /theme/stylesheet', (body) => (theme().css = body))
  http.effects.set('delete /theme/stylesheet', () => (theme().css = ''))
  http.effects.set('put /theme/script', (body) => http.stored.set('/theme/script', body))
  http.effects.set('delete /theme/script', () => http.stored.set('/theme/script', ''))
  // As the server has it: a reset clears the secret whatever else is sent, a value replaces it, and a
  // blank one keeps it. The secret itself is never read back.
  http.effects.set('post /app/config_oidc', (body) => {
    const params = body as URLSearchParams
    const record = http.stored.get('/app/config_oidc') as Record<string, unknown>
    delete record.client_secret
    delete record.client_secret_reset
    if (params.get('enabled') !== 'true') return
    if (params.get('client_secret_reset') === 'true') record.client_secret_set = false
    else if (params.get('client_secret')) record.client_secret_set = true
  })
  loadDocument.mockClear()
  // A replaced document is how the app learns that the page is in use again.
  window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
  http.stored.clear()
  http.stored.set('/app', { default_language: 'eng', tag_search_mode: 'PREFIX', ocr_enabled: true, max_upload_size: 1000, footer_links: [] })
  http.stored.set('/app/config_smtp', { hostname: '', port: null, username: '', from: 'old@example.org' })
  http.stored.set('/theme', { name: '', color: '', main_color: null, css: '' })
  http.stored.set('/theme/script', '')
  http.stored.set('/app/config_ldap', {
    enabled: true,
    host: 'ldap.example',
    port: 389,
    usessl: false,
    admin_dn: 'cn=admin',
    admin_password_set: true,
    base_dn: 'dc=example',
    filter: '(uid=USERNAME)',
    default_email: 'someone@example.org',
    default_storage: 104857600,
  })
  http.stored.set('/app/config_oidc', {
    enabled: true,
    issuer: 'https://idp.example',
    client_id: 'docs',
    client_secret_set: true,
    redirect_uri: 'https://docs.example/api/oidc/callback',
    scope: 'openid',
    username_claim: 'preferred_username',
    email_claim: 'email',
    username_verbatim: false,
    sources: {},
  })
  http.stored.set('/app/config_inbox', {
    enabled: true,
    autoTagsEnabled: false,
    deleteImported: false,
    emlAttach: false,
    starttls: true,
    hostname: 'imap.example',
    port: 993,
    username: 'mail',
    folder: 'INBOX',
    tag: '',
  })
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  shown = undefined
  disposePinia(getActivePinia()!)
  document.body.replaceChildren()
})

describe('every switch on a settings page has a name', () => {
  const pages: [string, Record<Shell, string[]>][] = [
    ['/settings/config', { old: ['OCR (Optical Character Recognition)'], new: ['OCR (Optical Character Recognition)'] }],
    ['/settings/ldap', { old: ['LDAP authentication', 'Use SSL (LDAPS)'], new: ['LDAP authentication', 'Use SSL (LDAPS)'] }],
    [
      '/settings/oidc',
      {
        old: ['OIDC authentication', 'Use the username claim verbatim'],
        new: ['OIDC authentication', 'Use the username claim verbatim'],
      },
    ],
    [
      '/settings/inbox',
      {
        old: ['Inbox scanning', 'Use STARTTLS', 'Detect tags from the message', 'Delete messages after import', 'Attach the original email'],
        new: ['Mail import', 'Use STARTTLS', 'Detect tags from the message', 'Delete messages after import', 'Attach the original email'],
      },
    ],
  ]
  for (const shell of ['old', 'new'] as const) {
    it.each(pages)(`%s in the ${shell} shell`, async (path, names) => {
      await open(path, shell)
      expect(switchNames()).toEqual(names[shell])
    })
  }
})

async function choose(selector: string, option: string) {
  field(selector).click()
  await flushPromises()
  const item = Array.from(document.querySelectorAll<HTMLElement>('.p-select-option')).find(
    (o) => o.textContent!.trim() === option,
  )
  expect(item, `the option ${option}`).toBeDefined()
  // PrimeVue selects on mousedown; its click handler only stops propagation.
  item!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
  await flushPromises()
}

interface Card {
  /** A field of the card: the card is the one around it. */
  field: string
  /** The write its Save sends. */
  write: string
  value: string
  /** What the old shell says when the save is refused. */
  failure: string
  edit?: () => Promise<void>
  read?: () => string
  /** Its Save asks first. */
  confirmed?: boolean
}

// Every card that saves with a button, by its page.
const CARDS: [string, string, Card][] = [
  [
    'configuration, general',
    '/settings/config',
    {
      field: '#cfg-tag-search',
      write: 'post /app/config',
      value: 'Exact match',
      failure: 'Failed to save configuration',
      edit: () => choose('#cfg-tag-search', 'Exact match'),
      read: () => field('#cfg-tag-search').textContent!.trim(),
    },
  ],
  ['configuration, mail server', '/settings/config', { field: '#smtp-hostname', write: 'post /app/config_smtp', value: 'smtp.example', failure: 'Failed to save SMTP configuration' }],
  [
    'configuration, footer links',
    '/settings/config',
    {
      field: '.footer-links-actions',
      write: 'post /app/footer_links',
      value: 'Imprint',
      failure: 'Failed to save footer links',
      edit: async () => {
        await click(document.querySelector('.footer-links-actions'), 'Add link')
        await type('.footer-link-label', 'Imprint')
        await type('.footer-link-url', 'https://example.org/imprint')
      },
      read: () => field('.footer-link-label').value,
    },
  ],
  ['branding, identity', '/settings/branding', { field: '#branding-app-name', write: 'post /theme', value: 'Family files', failure: 'Could not save the branding' }],
  ['branding, stylesheet', '/settings/branding', { field: '#branding-css', write: 'put /theme/stylesheet', value: 'h1 { color: red; }', failure: 'Could not save the custom CSS' }],
  [
    'branding, script',
    '/settings/branding',
    { field: '#branding-js', write: 'put /theme/script', value: 'console.log(1)', failure: 'Could not save the custom JavaScript', confirmed: true },
  ],
  ['LDAP', '/settings/ldap', { field: '#ldap-host', write: 'post /app/config_ldap', value: 'directory.example', failure: 'Failed to save LDAP configuration' }],
  ['OIDC', '/settings/oidc', { field: '#oidc-issuer', write: 'post /app/config_oidc', value: 'https://login.example', failure: 'Failed to save OIDC configuration' }],
  ['mail import', '/settings/inbox', { field: '#inbox-hostname', write: 'post /app/config_inbox', value: 'mail.example', failure: 'Failed to save inbox configuration' }],
]

const edit = (card: Card) => card.edit?.() ?? type(card.field, card.value)
const read = (card: Card) => card.read?.() ?? field(card.field).value
async function save(card: Card) {
  await saveCard(card.field)
  if (card.confirmed) await click(question(), 'Yes')
}
const REFUSAL = refusal(400, { type: 'ValidationError', message: 'Refused by the server' })

describe('a card that saves with its button, in the new shell', () => {
  it.each(CARDS)('%s shows what was saved after a reload', async (_name, path, card) => {
    await open(path)
    await edit(card)
    await save(card)
    expect(http.writes).toContain(card.write)
    await reload()
    expect(read(card)).toBe(card.value)
  })

  it.each(CARDS)('%s keeps the input of a failed save, says why, and asks before it is left', async (_name, path, card) => {
    http.refusals.set(card.write, REFUSAL)
    await open(path)
    await edit(card)
    await save(card)
    expect(read(card)).toBe(card.value)
    expect(failures()).toEqual([expect.objectContaining({ detail: 'ValidationError: Refused by the server', life: 5000 })])
    await leave()
    expect(question()).not.toBeNull()
    expect(router.currentRoute.value.path).toBe(path)
  })

  it.each(CARDS)('%s is left without a question once the change is saved', async (_name, path, card) => {
    await open(path)
    await edit(card)
    await save(card)
    await leave()
    expect(question()).toBeNull()
    expect(router.currentRoute.value.name).toBe('settings-hub')
  })

  it.each([...new Set(CARDS.map(([, path]) => path)), '/settings/account'])('%s is left without a question when nothing was changed', async (path) => {
    await open(path)
    await leave()
    expect(question()).toBeNull()
    expect(router.currentRoute.value.name).toBe('settings-hub')
  })

  it('asks about a change typed while the save of the card was running', async () => {
    let answer!: () => void
    http.held.set('post /app/config_smtp', new Promise<void>((resolve) => (answer = resolve)))
    await open('/settings/config')
    await type('#smtp-hostname', 'smtp.example')
    await saveCard('#smtp-hostname')
    await type('#smtp-hostname', 'smtp2.example')
    answer()
    await flushPromises()
    await leave()
    expect(question()).not.toBeNull()
  })

  it('says why the save of Save and test was refused', async () => {
    http.refusals.set('post /app/config_inbox', refusal(400, { type: 'ValidationError', message: 'Refused by the server' }))
    await open('/settings/inbox')
    await type('#inbox-hostname', 'mail.example')
    await click(field('#inbox-hostname').closest('.p-card'), 'Save & test connection')
    expect(document.body.textContent).toContain('ValidationError: Refused by the server')
    expect(field('#inbox-hostname').value).toBe('mail.example')
  })

  it('asks before a changed password form is left, and keeps it when the change is refused', async () => {
    http.stored.set('/user', {})
    http.refusals.set('post /user', refusal(403, { type: 'ForbiddenError', message: 'Wrong password' }))
    await open('/settings/account')
    await type('#account-current-pass', 'old secret')
    await type('#account-new-pass', 'new secret 1')
    await type('#account-confirm-pass', 'new secret 1')
    await saveCard('#account-new-pass')
    expect(field('#account-new-pass').value).toBe('new secret 1')
    expect(document.body.textContent).toContain('ForbiddenError: Wrong password')
    await leave()
    expect(question()).not.toBeNull()
  })
})

describe('the old shell keeps how its settings save', () => {
  it('leaves a changed card without a question', async () => {
    await open('/settings/config', 'old')
    await type('#smtp-hostname', 'smtp.example')
    await leave()
    expect(question()).toBeNull()
    expect(router.currentRoute.value.name).toBe('settings-hub')
  })

  it('resets a branding image at once', async () => {
    await open('/settings/branding', 'old')
    await click(document, 'Reset Favicon')
    expect(question()).toBeNull()
    expect(http.writes).toEqual(['delete /theme/image/favicon'])
  })

  it.each(['/settings/config', '/settings/branding', '/settings/account'])('%s states nothing new', async (path) => {
    await open(path, 'old')
    expect(document.body.textContent).not.toContain('take effect at once')
  })
})

describe('instant controls in the new shell', () => {
  it.each([
    ['/settings/config', '.ocr-toggle'],
    ['/settings/branding', '.image-row'],
    ['/settings/account', '#account-tag-icons'],
  ])('%s says in the card that its controls take effect at once', async (path, inside) => {
    await open(path)
    const card = document.querySelector(inside)!.closest('.p-card')!
    expect(card.textContent).toContain('Changes here take effect at once.')
  })

  it('asks before a branding image is reset, and resets it only when told to', async () => {
    await open('/settings/branding')
    await click(document, 'Reset Favicon')
    expect(http.writes).toEqual([])
    expect(question()!.textContent).toContain('Remove the uploaded favicon and show the bundled one again?')
    await click(question(), 'Cancel')
    expect(http.writes).toEqual([])

    await click(document, 'Reset Favicon')
    await click(question(), 'Reset')
    expect(http.writes).toEqual(['delete /theme/image/favicon'])
    expect(document.body.textContent).toContain('Image reset to the bundled default')
  })

  it('confirms the tag icon switch briefly', async () => {
    await open('/settings/account')
    field('#account-tag-icons').click()
    await flushPromises()
    expect(document.body.textContent).toMatch(/Tag icons are (shown|hidden)/)
  })
})

describe('a cleared import tag', () => {
  it.each(['Save', 'Save & test connection'])('stays cleared after %s and a reload', async (button) => {
    ;(http.stored.get('/app/config_inbox') as Record<string, unknown>).tag = 'tag-scanned'
    await open('/settings/inbox')
    expect(field('#inbox-tag').value).toBe('tag-scanned')
    await type('#inbox-tag', '')
    await click(field('#inbox-tag').closest('.p-card'), button)
    await reload()
    expect(field('#inbox-tag').value).toBe('')
  })
})

describe('a refused save in the old shell', () => {
  it.each(CARDS)('%s says what it always said, for as long', async (_name, path, card) => {
    http.refusals.set(card.write, REFUSAL)
    await open(path, 'old')
    await edit(card)
    await save(card)
    expect(read(card)).toBe(card.value)
    expect(failures()).toEqual([{ severity: 'error', summary: card.failure, life: 3000 }])
  })

  it('the OCR switch says what it always said, for as long', async () => {
    http.refusals.set('post /app/ocr', REFUSAL)
    await open('/settings/config', 'old')
    field('[role="switch"]').click()
    await flushPromises()
    expect(failures()).toEqual([{ severity: 'error', summary: 'Failed to update OCR setting', life: 3000 }])
  })
})

describe('an inline editor whose update is refused', () => {
  const VOCABULARY = () => {
    http.stored.set('/vocabulary', { names: ['colors'] })
    http.stored.set('/vocabulary/colors', { entries: [{ id: 'e1', name: 'colors', value: 'Red', order: 0 }] })
    http.stored.set('/vocabulary/e1/usage', { document_count: 0 })
    http.refusals.set('post /vocabulary/e1', REFUSAL)
  }
  const METADATA = () => {
    http.stored.set('/vocabulary', { names: ['colors', 'shades'] })
    http.stored.set('/metadata', { metadata: [{ id: 'm1', name: 'Color', type: 'VOCABULARY', vocabulary: 'colors' }] })
    http.refusals.set('post /metadata/m1', REFUSAL)
  }

  for (const shell of ['old', 'new'] as const) {
    it(`keeps the changed vocabulary entry in the ${shell} shell`, async () => {
      VOCABULARY()
      await open('/settings/vocabulary', shell)
      await click(document.querySelector('.vocabulary-table'), 'Rename')
      await type('.edit-input', 'Crimson')
      await click(document.querySelector('.vocabulary-table'), 'Confirm rename')
      expect(http.writes).toContain('post /vocabulary/e1')
      expect(field('.edit-input').value).toBe('Crimson')
      expect(failures()).toEqual([
        shell === 'new'
          ? expect.objectContaining({ detail: 'ValidationError: Refused by the server', life: 5000 })
          : { severity: 'error', summary: 'Failed to update entry', life: 3000 },
      ])
    })

    it(`keeps the changed field and its vocabulary in the ${shell} shell`, async () => {
      METADATA()
      await open('/settings/metadata', shell)
      await click(document.querySelector('.p-datatable'), 'Rename')
      await type('input.rename-input', 'Colour')
      await choose('.rename-vocabulary', 'shades')
      expect(document.querySelector('.rename-vocabulary')!.textContent).toContain('shades')
      await click(document.querySelector('.p-datatable'), 'Confirm rename')
      expect(http.writes).toContain('post /metadata/m1')
      expect(field('input.rename-input').value).toBe('Colour')
      expect(document.querySelector('.rename-vocabulary')!.textContent).toContain('shades')
      expect(failures()).toEqual([
        shell === 'new'
          ? expect.objectContaining({ detail: 'ValidationError: Refused by the server', life: 5000 })
          : { severity: 'error', summary: 'Failed to update field', life: 3000 },
      ])
    })
  }
})

/** Away to the settings hub and back, in the same document: the queries keep what they had. */
/**
 * Leaves and opens the page again while the read that follows the save has not answered yet (`release`
 * answers it), as on a slow server: until then the page has only what it read before the save.
 */
async function awayAndBack(path: string, release: () => Promise<void>, selector: string) {
  await leave()
  expect(router.currentRoute.value.name).toBe('settings-hub')
  await router.push(path)
  await flushPromises()
  if (localStorage.getItem('teedy-shell') === 'new' || path !== '/settings/config') {
    expect(saveButtonOf(selector).disabled).toBe(true)
  }
  await release()
}

describe('a page opened again soon after its save', () => {
  const stored = (address: string) => http.stored.get(address) as Record<string, unknown>

  for (const shell of ['old', 'new'] as const) {
    it(`mail import keeps the saved tag when another option is saved, in the ${shell} shell`, async () => {
      await open('/settings/inbox', shell)
      await type('#inbox-tag', 'tag-new')
      const release = holdRead('/app/config_inbox')
      await saveCard('#inbox-tag')
      expect(stored('/app/config_inbox').tag).toBe('tag-new')
      await awayAndBack('/settings/inbox', release, '#inbox-tag')
      expect(field('#inbox-tag').value).toBe('tag-new')
      await type('#inbox-folder', 'Archive')
      await saveCard('#inbox-folder')
      expect(stored('/app/config_inbox')).toMatchObject({ folder: 'Archive', tag: 'tag-new' })
    })

    it(`LDAP keeps the saved host when another field is saved, in the ${shell} shell`, async () => {
      await open('/settings/ldap', shell)
      await type('#ldap-host', 'directory.example')
      const release = holdRead('/app/config_ldap')
      await saveCard('#ldap-host')
      await awayAndBack('/settings/ldap', release, '#ldap-host')
      expect(field('#ldap-host').value).toBe('directory.example')
      await type('#ldap-base-dn', 'dc=other')
      await saveCard('#ldap-base-dn')
      expect(stored('/app/config_ldap')).toMatchObject({ base_dn: 'dc=other', host: 'directory.example' })
    })

    it(`the mail server keeps the saved host when another field is saved, in the ${shell} shell`, async () => {
      await open('/settings/config', shell)
      await type('#smtp-hostname', 'smtp.example')
      const release = holdRead('/app/config_smtp')
      await saveCard('#smtp-hostname')
      await awayAndBack('/settings/config', release, '#smtp-hostname')
      expect(field('#smtp-hostname').value).toBe('smtp.example')
      await type('#smtp-from', 'docs@example.org')
      await saveCard('#smtp-from')
      expect(stored('/app/config_smtp')).toMatchObject({ from: 'docs@example.org', hostname: 'smtp.example' })
    })
  }
})

describe('a card whose stored settings were not read', () => {
  const buttons = (selector: string) =>
    Array.from(field(selector).closest('.p-card')!.querySelectorAll<HTMLButtonElement>('button')).filter((b) =>
      ['Save', 'Save & test connection'].includes(b.textContent!.trim()),
    )
  const pages: [string, string, string][] = [
    ['/settings/inbox', '/app/config_inbox', '.inbox-settings h1'],
    ['/settings/ldap', '/app/config_ldap', '.ldap-settings h1'],
    ['/settings/oidc', '/app/config_oidc', '.oidc-settings h1'],
  ]

  for (const [path, address, heading] of pages) {
    it.each(['still loading', 'failed to load'])(`${path} offers no Save while its settings are %s`, async (state) => {
      if (state === 'still loading') http.stored.delete(address)
      else http.stored.set(address, refusal(500, {}))
      await open(path, 'old')
      expect(document.querySelector(heading)).not.toBeNull()
      const card = document.querySelector(heading)!.parentElement!.querySelector('.p-card')!
      const saves = Array.from(card.querySelectorAll<HTMLButtonElement>('button')).filter((b) =>
        ['Save', 'Save & test connection'].includes(b.textContent!.trim()),
      )
      expect(saves.length).toBeGreaterThan(0)
      expect(saves.every((b) => b.disabled)).toBe(true)
    })
  }

  it.each([
    ['#smtp-hostname', '/app/config_smtp'],
    ['#cfg-tag-search', '/app'],
    ['.footer-links-actions', '/app'],
  ])('configuration, the card of %s offers no Save in the new shell until %s is read', async (selector, address) => {
    http.stored.delete(address)
    await open('/settings/config')
    expect(buttons(selector).map((b) => b.disabled)).toEqual([true])
  })

  it.each([
    ['#branding-app-name', '/theme'],
    ['#branding-css', '/theme'],
    ['#branding-js', '/theme/script'],
  ])('branding, the card of %s offers no Save until %s is read', async (selector, address) => {
    http.stored.delete(address)
    await open('/settings/branding', 'old')
    expect(buttons(selector).map((b) => b.disabled)).toEqual([true])
  })
})

/** Holds the next read of `address` until the returned function is called. */
function holdRead(address: string): () => Promise<void> {
  let release!: () => void
  http.heldReads.set(address, new Promise<void>((resolve) => (release = resolve)))
  return async () => {
    release()
    await flushPromises()
  }
}

const saveButtonOf = (selector: string) =>
  buttonIn(field(selector).closest('.p-card')!, 'Save')!

describe('a page opened again after another tab saved', () => {
  // The page, the stored read, the field another tab changed, its value there, and an unrelated field
  // this tab changes before it saves.
  const CASES: [string, string, string, string, string, string, string, string][] = [
    ['mail import', '/settings/inbox', '/app/config_inbox', 'tag', 'Invoices', '#inbox-tag', '#inbox-folder', 'Archive'],
    ['LDAP', '/settings/ldap', '/app/config_ldap', 'host', 'ldap2.example', '#ldap-host', '#ldap-base-dn', 'dc=other'],
    ['OIDC', '/settings/oidc', '/app/config_oidc', 'issuer', 'https://idp2.example', '#oidc-issuer', '#oidc-client-id', 'docs2'],
    ['mail server', '/settings/config', '/app/config_smtp', 'from', 'new@example.org', '#smtp-from', '#smtp-hostname', 'smtp.example'],
    ['branding', '/settings/branding', '/theme', 'name', 'Family files', '#branding-app-name', '#branding-navbar-color', '#123456'],
  ]
  for (const shell of ['old', 'new'] as const) {
    it.each(CASES)(`%s sends what is stored now, not what it read before, in the ${shell} shell`, async (_name, path, address, key, value, selector, other, otherValue) => {
      await open(path, shell)
      await leave()
      expect(router.currentRoute.value.name).toBe('settings-hub')
      ;(http.stored.get(address) as Record<string, unknown>)[key] = value
      const release = holdRead(address)
      await router.push(path)
      await flushPromises()
      // Waiting for the read: what this tab read before may be older than what is stored.
      if (shell === 'new' || path !== '/settings/config') expect(saveButtonOf(selector).disabled).toBe(true)
      await type(other, otherValue)
      await release()
      expect(field(selector).value).toBe(value)
      // What was typed meanwhile stays.
      expect(field(other).value).toBe(otherValue)
      expect(saveButtonOf(selector).disabled).toBe(false)
      await saveCard(other)
      expect((http.stored.get(address) as Record<string, unknown>)[key]).toBe(value)
    })
  }
})

describe('what a save reports as stored', () => {
  it.each([
    ['LDAP', '/settings/ldap', '#ldap-host', 'directory.example', '#ldap-enabled', '/app/config_ldap', 'ldap.example'],
    ['OIDC', '/settings/oidc', '#oidc-issuer', 'https://login.example', '#oidc-enabled', '/app/config_oidc', 'https://idp.example'],
  ])('%s switched off after an edit keeps the stored connection, and shows it', async (_name, path, selector, value, toggle, address, stored) => {
    await open(path)
    await type(selector, value)
    field(toggle).click()
    await flushPromises()
    await saveCard(toggle)
    const record = http.stored.get(address) as Record<string, unknown>
    expect(record.enabled).toBe(false)
    expect(Object.values(record)).toContain(stored)
    // The edit was not sent, so switching back on shows what is stored.
    field(toggle).click()
    await flushPromises()
    expect(field(selector).value).toBe(stored)
    field(toggle).click()
    await flushPromises()
    await leave()
    expect(question()).toBeNull()
  })

  it.each([
    ['mail server', '/settings/config', '#smtp-hostname', '/app/config_smtp', 'hostname', 'smtp.stored', 'Server hostname'],
    ['mail import', '/settings/inbox', '#inbox-folder', '/app/config_inbox', 'folder', 'INBOX', 'Folder'],
  ])('%s says that an emptied field keeps its stored value, and shows it again', async (_name, path, selector, address, key, stored, label) => {
    ;(http.stored.get(address) as Record<string, unknown>)[key] = stored
    await open(path)
    await type(selector, '')
    await saveCard(selector)
    expect((http.stored.get(address) as Record<string, unknown>)[key]).toBe(stored)
    expect(field(selector).value).toBe(stored)
    expect(toasts.find((m) => m.severity === 'warn')?.summary).toBe(
      `These fields cannot be emptied here and keep their stored value: ${label}`,
    )
    await leave()
    expect(question()).toBeNull()
  })

  it('the old shell leaves an emptied field empty and says nothing more', async () => {
    ;(http.stored.get('/app/config_smtp') as Record<string, unknown>).hostname = 'smtp.stored'
    await open('/settings/config', 'old')
    await type('#smtp-hostname', '')
    await saveCard('#smtp-hostname')
    expect(field('#smtp-hostname').value).toBe('')
    expect(toasts.filter((m) => m.severity === 'warn')).toEqual([])
  })

  it.each([
    ['mail import', '/settings/inbox', '#inbox-password'],
    ['LDAP', '/settings/ldap', '#ldap-admin-password'],
    ['OIDC', '/settings/oidc', '#oidc-client-secret'],
    ['mail server', '/settings/config', '#smtp-password'],
  ])('%s keeps no typed secret in what its save remembers', async (_name, path, selector) => {
    await open(path)
    await type(selector, 'typed-secret-1')
    await saveCard(selector)
    expect(http.writes.length).toBeGreaterThan(0)
    const remembered = JSON.stringify(queryClient.getMutationCache().getAll().map((m) => m.state))
    expect(remembered).not.toContain('typed-secret-1')
  })
})

describe('a page opened again whose fresh read fails', () => {
  it.each([
    ['mail import', '/settings/inbox', '/app/config_inbox', '#inbox-folder'],
    ['LDAP', '/settings/ldap', '/app/config_ldap', '#ldap-host'],
    ['branding', '/settings/branding', '/theme', '#branding-app-name'],
  ])('%s keeps Save off rather than save what it read before', async (_name, path, address, selector) => {
    await open(path)
    await leave()
    http.stored.set(address, new Error('offline'))
    await router.push(path)
    await flushPromises()
    expect(saveButtonOf(selector).disabled).toBe(true)
  })
})

describe('footer links opened again while their fresh read is pending', () => {
  const rows = (selector: string) => Array.from(document.querySelectorAll<HTMLInputElement>(`.footer-link-row ${selector}`))
  const footerCard = () => document.querySelector('.footer-link-row')!.closest('.p-card')!

  it('can be edited only once the read is in, and a save keeps what another tab changed', async () => {
    const app = http.stored.get('/app') as Record<string, unknown>
    app.footer_links = [{ label: 'Imprint', url: 'https://a.example' }, { label: 'Privacy', url: 'https://b.example' }]
    await open('/settings/config')
    await leave()
    // Another tab changes one address and adds a link.
    app.footer_links = [
      { label: 'Imprint', url: 'https://a.example' },
      { label: 'Privacy', url: 'https://b2.example' },
      { label: 'Contact', url: 'https://c.example' },
    ]
    const release = holdRead('/app')
    await router.push('/settings/config')
    await flushPromises()
    expect(rows('.footer-link-label').every((input) => input.disabled)).toBe(true)
    expect(rows('.footer-link-url').every((input) => input.disabled)).toBe(true)
    expect(buttonIn(footerCard(), 'Add link')!.disabled).toBe(true)
    expect(buttonIn(footerCard(), 'Remove link')!.disabled).toBe(true)
    await release()
    expect(rows('.footer-link-url').map((input) => input.value)).toEqual(['https://a.example', 'https://b2.example', 'https://c.example'])
    const label = rows('.footer-link-label')[0]
    expect(label.disabled).toBe(false)
    label.value = 'Legal notice'
    label.dispatchEvent(new Event('input'))
    await flushPromises()
    await click(footerCard(), 'Save')
    expect(app.footer_links).toEqual([
      { label: 'Legal notice', url: 'https://a.example' },
      { label: 'Privacy', url: 'https://b2.example' },
      { label: 'Contact', url: 'https://c.example' },
    ])
  })

  it('stay editable while the read is pending in the old shell, as before', async () => {
    ;(http.stored.get('/app') as Record<string, unknown>).footer_links = [{ label: 'Imprint', url: 'https://a.example' }]
    await open('/settings/config', 'old')
    await leave()
    expect(router.currentRoute.value.name).toBe('settings-hub')
    const release = holdRead('/app')
    await router.push('/settings/config')
    await flushPromises()
    // The cached list is on screen and the fresh read has not answered yet.
    expect(rows('.footer-link-label').map((input) => input.value)).toEqual(['Imprint'])
    expect(rows('.footer-link-label')[0].disabled).toBe(false)
    expect(rows('.footer-link-url')[0].disabled).toBe(false)
    expect(buttonIn(footerCard(), 'Add link')!.disabled).toBe(false)
    expect(buttonIn(footerCard(), 'Remove link')!.disabled).toBe(false)
    expect(buttonIn(footerCard(), 'Save')!.disabled).toBe(false)
    await release()
  })
})

describe('the interface switch with a typed password change', () => {
  async function typedPasswordChange() {
    await open('/settings/account')
    await type('#account-new-pass', 'new secret 1')
    field('#account-new-shell').click()
    await flushPromises()
  }

  it('asks first; keeping the input keeps the shell, the switch and the input', async () => {
    await typedPasswordChange()
    expect(question()?.textContent).toContain('Discard unsaved changes?')
    expect(loadDocument).not.toHaveBeenCalled()
    await click(question(), 'Keep editing')
    expect(localStorage.getItem('teedy-shell')).toBe('new')
    expect(loadDocument).not.toHaveBeenCalled()
    expect(field('#account-new-shell').checked).toBe(true)
    expect(field('#account-new-pass').value).toBe('new secret 1')
  })

  it('asks first; discarding switches the shell', async () => {
    await typedPasswordChange()
    expect(loadDocument).not.toHaveBeenCalled()
    await click(question(), 'Discard and continue')
    expect(localStorage.getItem('teedy-shell')).not.toBe('new')
    expect(loadDocument).toHaveBeenCalledTimes(1)
  })

  it('switches at once when nothing is typed', async () => {
    await open('/settings/account')
    field('#account-new-shell').click()
    await flushPromises()
    expect(question()).toBeNull()
    expect(loadDocument).toHaveBeenCalledTimes(1)
  })
})

describe('an OIDC secret cleared and then replaced', () => {
  const stored = () => http.stored.get('/app/config_oidc') as Record<string, unknown>
  const card = () => field('#oidc-client-secret').closest('.p-card')!

  it('stores the replacement, and the page says a secret is stored', async () => {
    await open('/settings/oidc')
    await click(card(), 'Clear stored secret')
    await type('#oidc-client-secret', 'replacement-1')
    // Until the read after the save answers, the page has only its own record of what it stored.
    const release = holdRead('/app/config_oidc')
    await saveCard('#oidc-client-secret')
    expect(stored().client_secret_set).toBe(true)
    expect(buttonIn(card(), 'Clear stored secret')).toBeDefined()
    await release()
    expect(buttonIn(card(), 'Clear stored secret')).toBeDefined()
    await leave()
    expect(question()).toBeNull()
  })

  it('clears the secret when nothing replaces it, and the page says none is stored', async () => {
    await open('/settings/oidc')
    await click(card(), 'Clear stored secret')
    const release = holdRead('/app/config_oidc')
    await saveCard('#oidc-client-secret')
    expect(stored().client_secret_set).toBe(false)
    expect(buttonIn(card(), 'Clear stored secret')).toBeUndefined()
    await release()
    expect(buttonIn(card(), 'Clear stored secret')).toBeUndefined()
  })
})
