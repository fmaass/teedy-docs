import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { VueQueryPlugin } from '@tanstack/vue-query'
import PrimeVue from 'primevue/config'
import ToastService from 'primevue/toastservice'
import ConfirmationService from 'primevue/confirmationservice'
import type { InternalAxiosRequestConfig } from 'axios'
import type Quill from 'quill'

// The whole application runs here: the real router and its records, the real layout, stores, axios
// client and dialog. Only the network and the browser's own document load are stubbed, because what is
// under test is precisely how those parts act together while somebody leaves the page.
const loadDocument = vi.hoisted(() => vi.fn())
vi.mock('../../loadDocument', () => ({ loadDocument }))

import App from '../../App.vue'
import api from '../../api/client'
import router from '../../router'
import { i18n } from '../../i18n'
import { queryClient } from '../../queryClient'
import { useAuthStore } from '../../stores/auth'
import { useTagFilterStore } from '../../stores/tagFilter'

// The first test to open a page waits for its modules to be compiled.
vi.setConfig({ testTimeout: 20_000 })

const A = '/document/edit/doc-a'
const B = '/document/edit/doc-b'
const ADD = '/document/add'

type Handler = (config: InternalAxiosRequestConfig) => unknown
let handlers: Record<string, Handler>
let requests: string[]

const TAGS = [
  { id: 'tag-1', name: 'Invoice', color: '#d32f2f', parent: null },
  { id: 'tag-2', name: 'Receipt', color: '#2e7d32', parent: null },
]

function stored(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    title: `Title of ${id}`,
    description: '<p>first line</p>',
    language: 'eng',
    create_date: new Date(2026, 1, 3, 14, 33).getTime(),
    tags: [
      { id: 'tag-1', name: 'Invoice', color: '#d32f2f' },
      { id: 'tag-2', name: 'Receipt', color: '#2e7d32' },
    ],
    relations: [],
    metadata: [],
    files: [],
    ...overrides,
  }
}

function refused(status: number, config: InternalAxiosRequestConfig) {
  return Object.assign(new Error(`status ${status}`), { config, response: { status, data: {} } })
}

function pending<T = unknown>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const sent = (request: string) => requests.filter((r) => r === request).length
const loadedInstead = () => loadDocument.mock.calls.map(([href]) => href)

async function settle() {
  for (let i = 0; i < 3; i++) {
    await flushPromises()
    await vi.dynamicImportSettled()
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

let pinia: Pinia
let app: VueWrapper

async function open(...paths: string[]) {
  for (const path of paths) await router.push(path)
  app = mount(App, {
    attachTo: document.body,
    global: {
      plugins: [pinia, i18n, router, PrimeVue, ToastService, ConfirmationService, [VueQueryPlugin, { queryClient }]],
      stubs: { transition: false, 'transition-group': false },
    },
  })
  await import('quill')
  await settle()
}

const address = () => window.location.hash.slice(1)
const title = () => (document.querySelector('#edit-title') as HTMLInputElement).value
const questions = () => document.querySelectorAll('[role="alertdialog"]').length

async function typeTitle(value: string) {
  await app.get('#edit-title').setValue(value)
  await settle()
}

function quill(): Quill {
  return (app.getComponent({ name: 'Editor' }).vm as unknown as { quill: Quill }).quill
}

async function pickFiles(...names: string[]) {
  const input = app.get('.p-fileupload input[type="file"]')
  Object.defineProperty(input.element, 'files', {
    configurable: true,
    value: names.map((name) => new File(['x'], name, { type: 'text/plain' })),
  })
  await input.trigger('change')
  await settle()
}

async function pickEml() {
  const input = app.get('.eml-input')
  Object.defineProperty(input.element, 'files', {
    configurable: true,
    value: [new File(['x'], 'mail.eml', { type: 'message/rfc822' })],
  })
  await input.trigger('change')
  await settle()
}

const queuedHint = () => app.find('.upload-hint').exists()

async function clickIn(selector: string) {
  const button = document.querySelector(selector) as HTMLElement | null
  expect(button, `${selector} is on screen`).not.toBeNull()
  button!.click()
  await settle()
}
// The dialog fades out, and stays in the page until it has.
const dialogGone = () => vi.waitFor(() => expect(questions(), 'the dialog is closed').toBe(0))
async function keepEditing() {
  await clickIn('.p-confirmdialog-reject-button')
  await dialogGone()
}
async function discard() {
  await clickIn('.p-confirmdialog-accept-button')
  await dialogGone()
}
const save = () => clickIn('.doc-edit-actions button:last-child')
const signOut = () => clickIn(`button[aria-label="${i18n.global.t('index.logout')}"]`)

// A navigation that waits for an answer does not settle, so it is never awaited.
async function go(to: Parameters<typeof router.push>[0]) {
  void router.push(to)
  await settle()
}

async function traverse(delta: number) {
  window.history.go(delta)
  await settle()
}

function leavingTheTabIsStopped() {
  const event = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
}

beforeEach(() => {
  requests = []
  handlers = {
    'GET /user': () => ({ anonymous: false, username: 'alice', base_functions: [], groups: [] }),
    'POST /user/logout': () => ({}),
    'GET /app': () => ({ default_language: 'eng' }),
    'GET /tag/list': () => ({ tags: TAGS }),
    'GET /tag/stats': () => ({ stats: {} }),
    'GET /tag/facets': () => ({ facets: {}, total: 0 }),
    'GET /metadata': () => ({ metadata: [] }),
    'GET /document/list': () => ({ documents: [], total: 0, suggestions: [] }),
    'GET /document/doc-a': () => stored('doc-a'),
    'GET /document/doc-b': () => stored('doc-b'),
    'GET /document/doc-new': () => stored('doc-new'),
    'GET /file/list': () => ({ files: [] }),
    'POST /document/doc-a': () => ({ id: 'doc-a' }),
    'POST /document/doc-new': () => ({ id: 'doc-new' }),
    'PUT /document': () => ({ id: 'doc-new' }),
    'PUT /document/eml': () => ({ id: 'doc-new' }),
    'PUT /file': () => ({ id: 'file-new' }),
  }
  api.defaults.adapter = async (config) => {
    const request = `${config.method!.toUpperCase()} ${config.url}`
    requests.push(request)
    const data = await (handlers[request] ?? (() => ({})))(config)
    return { data, status: 200, statusText: 'OK', headers: {}, config }
  }
  // Quill scrolls the caret into view, which needs a layout jsdom does not have.
  Range.prototype.getBoundingClientRect ??= () => new DOMRect()
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
  }
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  loadDocument.mockReset()
  queryClient.clear()
  localStorage.clear()
  pinia = createPinia()
  setActivePinia(pinia)
})

afterEach(async () => {
  // A page brought back by the browser is in use again, which is also what the next test needs.
  window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
  await settle()
  vi.restoreAllMocks()
})

describe('what counts as unsaved', () => {
  it('a loaded document and an empty new one ask nothing', async () => {
    await open(A)
    await go('/settings/account')
    expect(address()).toBe('/settings/account')
    await go(ADD)
    await go('/document')
    expect(address()).toBe('/document')
    expect(questions()).toBe(0)
  })

  it('a changed field asks, and the same field put back does not', async () => {
    await open(A)
    await typeTitle('Changed')
    await go('/settings/account')
    expect(questions()).toBe(1)
    await keepEditing()
    await typeTitle('Title of doc-a')
    await go('/settings/account')
    expect(questions()).toBe(0)
    expect(address()).toBe('/settings/account')
  })

  it('editor content asks once changed, not for how the editor writes the stored text', async () => {
    await open(A)
    quill().insertText(0, 'X', 'user')
    await settle()
    await go('/settings/account')
    expect(questions()).toBe(1)
    await keepEditing()
    expect(quill().getText()).toBe('Xfirst line\n')
    quill().deleteText(0, 1, 'user')
    await settle()
    const emitted = app.getComponent({ name: 'RichDescriptionEditor' }).props('modelValue')
    expect(emitted, 'the editor rewrote the text, so equality alone would not do').not.toBe('<p>first line</p>')
    await go('/settings/account')
    expect(address()).toBe('/settings/account')
  })

  it.each(['<p><br></p>', '<p></p>', '<p>a</p><p><br></p>', '<p><br></p><p><br></p>'])(
    'the stored text %s is unchanged after a character was typed and deleted',
    async (description) => {
      handlers['GET /document/doc-a'] = () => stored('doc-a', { description })
      await open(A)
      quill().insertText(0, 'X', 'user')
      await settle()
      expect(leavingTheTabIsStopped()).toBe(true)
      quill().deleteText(0, 1, 'user')
      await settle()
      const now = app.getComponent({ name: 'RichDescriptionEditor' }).props('modelValue')
      expect(leavingTheTabIsStopped(), `the editor wrote ${JSON.stringify(now)}`).toBe(false)
    },
  )

  it('an empty description that was typed in and emptied again is unchanged', async () => {
    await open(ADD)
    quill().insertText(0, 'X', 'user')
    await settle()
    expect(leavingTheTabIsStopped()).toBe(true)
    quill().deleteText(0, 1, 'user')
    await settle()
    await go('/settings/account')
    expect(address()).toBe('/settings/account')
  })

  it('tags in another order are the same tags; a removed one is a change', async () => {
    await open(A)
    const picker = app.getComponent({ name: 'TagPicker' })
    picker.vm.$emit('update:modelValue', ['tag-2', 'tag-1'])
    await settle()
    expect(leavingTheTabIsStopped()).toBe(false)
    picker.vm.$emit('update:modelValue', ['tag-2'])
    await settle()
    expect(leavingTheTabIsStopped()).toBe(true)
    await go('/settings/account')
    expect(questions()).toBe(1)
  })

  it('the day picked again after another one is the same date', async () => {
    await open(A)
    const date = app.get('#edit-date input')
    await date.setValue('2026-02-04')
    expect(leavingTheTabIsStopped()).toBe(true)
    await date.setValue('2026-02-03')
    expect(leavingTheTabIsStopped()).toBe(false)
  })

  it('custom fields: a late definition is no change, a value still being typed is one', async () => {
    const definitions = pending()
    handlers['GET /metadata'] = () => definitions.promise
    await open(ADD)
    definitions.resolve({ metadata: [{ id: 'm1', name: 'Amount', type: 'INTEGER' }, { id: 'm2', name: 'Paid', type: 'BOOLEAN' }] })
    await settle()
    expect(app.find('#meta-m1').exists()).toBe(true)
    expect(leavingTheTabIsStopped()).toBe(false)

    const amount = app.get('#meta-m1')
    ;(amount.element as HTMLInputElement).focus()
    await settle()
    amount.element.dispatchEvent(
      new KeyboardEvent('keypress', { key: '7', code: 'Digit7', bubbles: true, cancelable: true }),
    )
    await settle()
    expect((amount.element as HTMLInputElement).value).toBe('7')
    await go('/settings/account')
    expect(questions(), 'nothing left the field yet').toBe(1)
  })

  it('a default arriving late is no change and does not replace what was entered meanwhile', async () => {
    const appInfo = pending()
    const definitions = pending()
    handlers['GET /app'] = () => appInfo.promise
    handlers['GET /metadata'] = () => definitions.promise
    await open(ADD)
    expect(leavingTheTabIsStopped()).toBe(false)
    const languages = () => app.getComponent('#edit-lang') as VueWrapper
    appInfo.resolve({ default_language: 'fra' })
    await settle()
    expect(languages().props('modelValue')).toBe('fra')
    expect(leavingTheTabIsStopped(), 'the default language').toBe(false)
    app.getComponent({ name: 'TagPicker' }).vm.$emit('update:modelValue', ['tag-2'])
    await settle()
    definitions.resolve({ metadata: [] })
    await settle()
    expect(app.getComponent({ name: 'TagPicker' }).props('modelValue')).toEqual(['tag-2'])
    await go('/settings/account')
    expect(questions(), 'the tag chosen while loading').toBe(1)
  })

  it('an edit made while the document loads stays an edit', async () => {
    const answer = pending()
    handlers['GET /document/doc-a'] = () => answer.promise
    await open(A)
    await typeTitle('Typed early')
    answer.resolve(stored('doc-a', { publisher: 'Press' }))
    await settle()
    expect(title()).toBe('Typed early')
    expect(app.getComponent({ name: 'RichDescriptionEditor' }).props('modelValue')).toBe('<p>first line</p>')
    await go('/settings/account')
    expect(questions()).toBe(1)
  })

  it('a tag chosen while the document loads joins the stored ones, and nothing stored is lost', async () => {
    const answer = pending()
    handlers['GET /document/doc-a'] = () => answer.promise
    let update = new URLSearchParams()
    handlers['POST /document/doc-a'] = (config) => {
      update = new URLSearchParams(String(config.data))
      return { id: 'doc-a' }
    }
    await open(A)
    const picker = app.getComponent({ name: 'TagPicker' })
    picker.vm.$emit('update:modelValue', ['tag-2'])
    answer.resolve(
      stored('doc-a', {
        tags: [TAGS[0]],
        relations: [{ id: 'rel-1', title: 'Contract', source: true }],
        metadata: [{ id: 'm1', name: 'Note', type: 'STRING', value: 'stored' }],
      }),
    )
    await settle()
    expect(picker.props('modelValue'), 'the user sees both before saving').toEqual(['tag-1', 'tag-2'])
    expect(leavingTheTabIsStopped()).toBe(true)
    await save()
    expect(update.getAll('tags')).toEqual(['tag-1', 'tag-2'])
    expect(update.getAll('relations')).toEqual(['rel-1'])
    expect([update.getAll('metadata_id'), update.getAll('metadata_value')]).toEqual([['m1'], ['stored']])
  })

  it('a tag chosen while the document loads is no change when it is stored already', async () => {
    const answer = pending()
    handlers['GET /document/doc-a'] = () => answer.promise
    await open(A)
    const picker = app.getComponent({ name: 'TagPicker' })
    picker.vm.$emit('update:modelValue', ['tag-2'])
    answer.resolve(stored('doc-a'))
    await settle()
    expect(picker.props('modelValue')).toEqual(['tag-1', 'tag-2'])
    expect(leavingTheTabIsStopped()).toBe(false)
  })

  it('a selected and a captured file ask; an emptied queue does not', async () => {
    await open(ADD)
    await pickFiles('scan.txt')
    await go('/settings/account')
    expect(questions()).toBe(1)
    await keepEditing()
    expect(queuedHint(), 'the queue is still there').toBe(true)
    await clickIn('.p-fileupload-file-remove-button')
    expect(leavingTheTabIsStopped()).toBe(false)

    const camera = app.get('.camera-input')
    Object.defineProperty(camera.element, 'files', { configurable: true, value: [new File(['x'], 'photo.jpg')] })
    await camera.trigger('change')
    await go('/settings/account')
    expect(questions()).toBe(1)
  })

  it('a document that cannot be loaded is left without a question', async () => {
    const answer = pending()
    handlers['GET /document/doc-a'] = () => answer.promise
    await open('/document', A)
    await typeTitle('Typed early')
    answer.reject(new Error('gone'))
    await settle()
    expect(questions()).toBe(0)
    expect(address()).toBe('/document')
  })
})

describe('a load that is answered by something else', () => {
  it('is a failed load: no form of defaults is left that could overwrite the document', async () => {
    await open('/settings/account', '/document')
    handlers['GET /document/doc-a'] = () => '<html></html>'
    await go(A)
    expect(address()).toBe('/document')
    expect(questions()).toBe(0)
  })
})

describe('a load that is still under way', () => {
  it('cannot take the user back from the page opened meanwhile', async () => {
    const answer = pending()
    handlers['GET /document/doc-a'] = () => answer.promise
    await open('/document')
    await go(A)
    await go('/settings/account')
    answer.reject(new Error('gone'))
    await settle()
    expect(address()).toBe('/settings/account')
  })
})

describe('work that overlaps', () => {
  const saveButton = () => app.get('.doc-edit-actions button:last-child').element as HTMLButtonElement
  const importButton = () => app.get('.eml-import button').element as HTMLButtonElement

  it('a tag clicked in the tree while a new form loads does not end up in the draft', async () => {
    const definitions = pending()
    handlers['GET /metadata'] = () => definitions.promise
    await open(ADD)
    await typeTitle('Draft')
    useTagFilterStore().toggleTag('tag-1')
    await settle()
    expect(questions()).toBe(1)
    definitions.resolve({ metadata: [] })
    await settle()
    await keepEditing()
    expect(app.getComponent({ name: 'TagPicker' }).props('modelValue')).toEqual([])
    await typeTitle('')
    expect(leavingTheTabIsStopped()).toBe(false)
  })

  it('a late answer to the load cannot undo a save', async () => {
    const loaded = pending()
    const upload = pending()
    const titles: (string | null)[] = []
    handlers['GET /document/doc-a'] = () => loaded.promise
    handlers['PUT /file'] = () => upload.promise
    handlers['POST /document/doc-a'] = (config) => {
      titles.push(new URLSearchParams(String(config.data)).get('title'))
      return { id: 'doc-a' }
    }
    await open(A)
    await typeTitle('Typed early')
    await pickFiles('one.txt')
    await app.get('.doc-edit-form').trigger('submit')
    await settle()
    loaded.resolve(stored('doc-a'))
    await settle()
    expect(title()).toBe('Typed early')
    await save()
    expect(new Set(titles)).toEqual(new Set(['Typed early']))
  })

  it('nothing is saved or imported before the form is loaded', async () => {
    const definitions = pending()
    handlers['GET /metadata'] = () => definitions.promise
    await open(ADD)
    await typeTitle('Early')
    expect(saveButton().disabled).toBe(true)
    expect(importButton().disabled).toBe(true)
    await app.get('.doc-edit-form').trigger('submit')
    await pickEml()
    expect(questions()).toBe(0)
    expect(requests.filter((r) => r.startsWith('PUT'))).toEqual([])
    definitions.resolve({ metadata: [] })
    await settle()
    expect(saveButton().disabled).toBe(false)
    expect(importButton().disabled).toBe(false)
  })

  it('an import is refused while a new document is saved, and no second document comes of it', async () => {
    const created = pending()
    handlers['PUT /document'] = () => created.promise
    handlers['PUT /document/eml'] = handlers['PUT /file'] = (config) => {
      throw refused(500, config)
    }
    await open(ADD)
    await typeTitle('New')
    await pickFiles('one.txt')
    await save()
    await pickEml()
    if (questions()) await discard()
    created.resolve({ id: 'doc-new' })
    await settle()
    await save()
    expect(sent('PUT /document'), 'created once').toBe(1)
    expect(sent('PUT /document/eml'), 'not while the save ran').toBe(0)
  })

  it('a save is refused while an import runs', async () => {
    const imported = pending()
    handlers['PUT /document/eml'] = () => imported.promise
    await open(ADD)
    await pickEml()
    await typeTitle('New')
    expect(saveButton().disabled).toBe(true)
    await app.get('.doc-edit-form').trigger('submit')
    await settle()
    expect(sent('PUT /document')).toBe(0)
  })

  it.each([
    ['a document that was being created', 'PUT /document'],
    ['a file that was on its way', 'PUT /file'],
  ])('%s is remembered when the page that was chosen then fails to open', async (_, held) => {
    const answer = pending()
    const normal = handlers[held]
    handlers[held] = () => answer.promise
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await open(ADD)
    await typeTitle('New')
    await pickFiles('one.txt')
    await save()
    const unavailable = router.beforeResolve((to) => {
      if (to.name === 'tags') throw new Error('chunk not found')
    })
    void router.push('/tag').catch(() => {})
    await settle()
    await discard()
    unavailable()
    expect(address()).toBe(ADD)
    answer.resolve({ id: 'doc-new' })
    handlers[held] = normal
    await settle()
    expect(address(), 'the save no longer redirects').toBe(ADD)
    await save()
    expect(sent('PUT /document')).toBe(1)
    expect(sent('PUT /file')).toBe(1)
    expect(address()).toBe('/document/view/doc-new/content')
  })

  it('a save that ends during a question leaves the destination to the user', async () => {
    const saved = pending()
    handlers['POST /document/doc-a'] = () => saved.promise
    await open(A)
    await typeTitle('Submitted')
    await save()
    await typeTitle('And more')
    await go('/settings/account')
    saved.resolve({ id: 'doc-a' })
    await settle()
    expect(questions()).toBe(1)
    await discard()
    expect(address()).toBe('/settings/account')
  })

  it.each([['an empty form', ''], ['a draft given up for it', 'Draft']])(
    'an import that ends during a question leaves the destination to the user: %s',
    async (_, draft) => {
      const imported = pending()
      handlers['PUT /document/eml'] = () => imported.promise
      await open(ADD)
      if (draft) await typeTitle(draft)
      await pickEml()
      if (draft) await discard()
      await go('/settings/account')
      expect(questions()).toBe(1)
      imported.resolve({ id: 'doc-new' })
      await settle()
      await dialogGone()
      expect(address()).toBe('/settings/account')
    },
  )

  it('a load that fails during a question leaves the destination to the user', async () => {
    const loaded = pending()
    handlers['GET /document/doc-a'] = () => loaded.promise
    await open('/document')
    await go(A)
    await typeTitle('Typed early')
    await go('/settings/account')
    expect(questions()).toBe(1)
    loaded.reject(new Error('gone'))
    await settle()
    await dialogGone()
    expect(address()).toBe('/settings/account')
  })

  it('a file taken out of the queue during the upload is not sent', async () => {
    const first = pending()
    handlers['PUT /file'] = () => first.promise
    await open(A)
    await pickFiles('one.txt', 'two.txt')
    await save()
    await clickIn('.p-fileupload-file:last-of-type .p-fileupload-file-remove-button')
    first.resolve({ id: 'file' })
    await settle()
    expect(sent('PUT /file')).toBe(1)
    expect(address()).toBe('/document/view/doc-a/content')
  })

  it('a tag created for one document is not added to the next', async () => {
    const created = pending()
    handlers['PUT /tag'] = () => created.promise
    await open(A)
    app.getComponent({ name: 'TagPicker' }).vm.$emit('create', 'Fresh')
    await settle()
    const panel = app.getComponent({ name: 'TagCreatePanel' })
    expect(panel.props('visible')).toBe(true)
    const vm = panel.vm
    await go(B)
    expect(app.getComponent({ name: 'TagCreatePanel' }).props('visible')).toBe(false)
    vm.$emit('created', { id: 'tag-9', name: 'Fresh', color: '#000000', parent: null })
    await settle()
    expect(app.getComponent({ name: 'TagPicker' }).props('modelValue')).toEqual(['tag-1', 'tag-2'])
  })
})

describe('leaving the route', () => {
  it.each(['/browse', '/document/view/doc-b'])('staying puts the address back after %s was pasted', async (pasted) => {
    await open('/tag')
    await go('/document')
    await go(A)
    await typeTitle('Changed')
    window.location.hash = `#${pasted}`
    await settle()
    expect(questions()).toBe(1)
    await keepEditing()
    expect(address()).toBe(A)
    expect(title()).toBe('Changed')

    await traverse(-1)
    expect(questions(), 'back').toBe(1)
    await keepEditing()
    expect(address()).toBe(A)
    await traverse(1)
    expect(questions(), 'forward').toBe(1)
    await discard()
    expect(address()).toBe(pasted === '/browse' ? '/document' : '/document/view/doc-b/content')
    await traverse(-1)
    expect(address()).toBe(A)
    await traverse(-1)
    expect(address()).toBe('/document')
  })

  it('staying keeps the address, the fields and the queue; leaving goes', async () => {
    await open('/document', A)
    await typeTitle('Changed')
    await pickFiles('scan.txt')
    await clickIn('.footer-link')
    expect(questions()).toBe(1)
    expect(address()).toBe(A)
    await keepEditing()
    expect(questions()).toBe(0)
    expect(address()).toBe(A)
    expect(title()).toBe('Changed')
    expect(queuedHint()).toBe(true)

    await clickIn('.footer-link')
    await discard()
    expect(address()).toBe('/tag')
    expect(app.find('.doc-edit').exists()).toBe(false)
  })

  it('staying puts the address back after a jump over several entries to a pasted redirect', async () => {
    await open(A)
    await go(B)
    await typeTitle('Changed B')
    window.location.hash = '#/browse'
    await settle()
    await keepEditing()
    expect(address()).toBe(B)
    await traverse(-1)
    await discard()
    expect(address()).toBe(A)

    await typeTitle('Changed A')
    await traverse(2)
    expect(questions()).toBe(1)
    await keepEditing()
    expect(address()).toBe(A)
    expect(title()).toBe('Changed A')
  })

  it('browser back and forward ask, and staying puts the address back', async () => {
    await open('/document')
    await go(A)
    await go('/settings/account')
    await traverse(-1)
    expect(address()).toBe(A)
    await typeTitle('Changed')

    await traverse(1)
    expect(questions(), 'forward').toBe(1)
    await keepEditing()
    expect(address()).toBe(A)
    expect(title()).toBe('Changed')

    await traverse(-1)
    expect(questions(), 'back').toBe(1)
    await keepEditing()
    expect(address()).toBe(A)
    expect(title()).toBe('Changed')

    await traverse(-1)
    await discard()
    expect(address()).toBe('/document')
    await traverse(1)
    expect(address(), 'a fresh form asks nothing').toBe(A)
    await traverse(1)
    expect(questions()).toBe(0)
    expect(address()).toBe('/settings/account')
  })

  it('staying after back keeps an address that was typed or pasted into the tab', async () => {
    await open('/tag', '/document')
    window.location.hash = `#${A}`
    await settle()
    expect(title()).toBe('Title of doc-a')
    await typeTitle('Changed')
    await traverse(-1)
    expect(questions()).toBe(1)
    await keepEditing()
    expect(address()).toBe(A)
    await traverse(-1)
    await discard()
    expect(address()).toBe('/document')
    await traverse(-1)
    expect(address()).toBe('/tag')
  })

  it('back followed by forward withdraws the question', async () => {
    await open('/document')
    await go(A)
    await go('/settings/account')
    await traverse(-1)
    await typeTitle('Changed')

    await traverse(-1)
    expect(questions()).toBe(1)
    await traverse(1)
    await dialogGone()
    expect(address()).toBe(A)
    expect(title()).toBe('Changed')
    await traverse(1)
    await discard()
    expect(address()).toBe('/settings/account')
  })

  it.each(['/settings/users', '/settings/user'])('%s, which a guard redirects, is asked about once', async (admin) => {
    await open(A)
    await typeTitle('Changed')
    await go(admin)
    expect(questions()).toBe(1)
    await discard()
    expect(questions()).toBe(0)
    expect(address()).toBe('/document')
  })
})

describe('switching the target in place', () => {
  it.each([
    ['one document to another', A, B, 'Title of doc-b'],
    ['a new document to an existing one', ADD, B, 'Title of doc-b'],
    ['an existing document to a new one', A, ADD, ''],
  ])('%s', async (_, from, to, freshTitle) => {
    await open(from)
    await typeTitle('Changed')
    await pickFiles('scan.txt')
    await go(to)
    expect(questions()).toBe(1)
    await keepEditing()
    expect(address()).toBe(from)
    expect(title()).toBe('Changed')
    expect(queuedHint()).toBe(true)

    await go(to)
    await discard()
    expect(address()).toBe(to)
    expect(title()).toBe(freshTitle)
    expect(queuedHint()).toBe(false)

    await go(from)
    expect(questions(), 'the new target starts clean').toBe(0)
    expect(address()).toBe(from)
  })

  it('back and forward between two documents ask as well', async () => {
    await open(A)
    await go(B)
    await typeTitle('Changed')
    await traverse(-1)
    expect(questions()).toBe(1)
    await keepEditing()
    expect(address()).toBe(B)
    expect(title()).toBe('Changed')
    await traverse(-1)
    await discard()
    expect(address()).toBe(A)
    expect(title()).toBe('Title of doc-a')
  })

  it('the editor shows the new document even when it had the focus', async () => {
    handlers['GET /document/doc-b'] = () => stored('doc-b', { description: '<p>other text</p>' })
    await open(A)
    quill().focus()
    quill().insertText(0, 'X', 'user')
    await settle()
    await go(B)
    await discard()
    expect(quill().getText()).toBe('other text\n')
  })

  it('a changed query on the same target asks nothing', async () => {
    await open(A)
    await typeTitle('Changed')
    await go(`${A}?from=list`)
    expect(questions()).toBe(0)
    expect(address()).toBe(`${A}?from=list`)
    expect(title()).toBe('Changed')
  })
})

describe('saving', () => {
  it('a full success goes to the document without a question', async () => {
    await open(A)
    await typeTitle('Changed')
    await pickFiles('scan.txt')
    await save()
    expect(sent('PUT /file')).toBe(1)
    expect(questions()).toBe(0)
    expect(address()).toBe('/document/view/doc-a/content')
  })

  it('a failed save loses nothing: fields and queue still ask', async () => {
    handlers['POST /document/doc-a'] = (config) => {
      throw refused(500, config)
    }
    await open(A)
    await typeTitle('Changed')
    await pickFiles('scan.txt')
    await save()
    expect(address()).toBe(A)
    await go('/settings/account')
    expect(questions()).toBe(1)
    await keepEditing()
    await clickIn('.p-fileupload-file-remove-button')
    expect(leavingTheTabIsStopped(), 'the fields alone').toBe(true)
  })

  it('what was typed while the save ran is still unsaved, and saving again updates the same document', async () => {
    const created = pending()
    handlers['PUT /document'] = () => created.promise
    await open(ADD)
    await typeTitle('Submitted')
    await save()
    await typeTitle('Submitted and more')
    created.resolve({ id: 'doc-new' })
    await settle()
    expect(questions(), 'the redirect would drop the newer text').toBe(1)
    await keepEditing()
    expect(address()).toBe(ADD)
    expect(title()).toBe('Submitted and more')
    await typeTitle('Submitted')
    expect(leavingTheTabIsStopped(), 'the submitted text is the saved one').toBe(false)
    await save()
    expect(sent('PUT /document')).toBe(1)
    expect(sent('POST /document/doc-new')).toBe(1)
    expect(address()).toBe('/document/view/doc-new/content')
  })

  it('submitting again while the save runs does not create a second document', async () => {
    const created = pending()
    handlers['PUT /document'] = () => created.promise
    await open(ADD)
    await typeTitle('New')
    await app.get('.doc-edit-form').trigger('submit')
    await app.get('.doc-edit-form').trigger('submit')
    created.resolve({ id: 'doc-new' })
    await settle()
    expect(sent('PUT /document')).toBe(1)
  })

  it('clearing the last tag and the last custom value after such a save reaches the server', async () => {
    handlers['GET /metadata'] = () => ({ metadata: [{ id: 'm1', name: 'Note', type: 'STRING' }] })
    handlers['PUT /file'] = (config) => {
      throw refused(500, config)
    }
    const updates: URLSearchParams[] = []
    handlers['POST /document/doc-new'] = (config) => {
      updates.push(new URLSearchParams(String(config.data)))
      return { id: 'doc-new' }
    }
    handlers['GET /document/doc-new'] = () => stored('doc-new', { tags: [TAGS[0]] })
    await open(ADD)
    await typeTitle('New')
    await app.get('#meta-m1').setValue('value')
    app.getComponent({ name: 'TagPicker' }).vm.$emit('update:modelValue', ['tag-1'])
    await pickFiles('scan.txt')
    await save()
    await app.get('#meta-m1').setValue('')
    app.getComponent({ name: 'TagPicker' }).vm.$emit('update:modelValue', [])
    await settle()
    await save()
    expect(updates).toHaveLength(1)
    expect(updates[0].get('tags_reset')).toBe('true')
    expect(updates[0].get('metadata_reset')).toBe('true')
  })

  it('after a partly failed upload only the files that are left count', async () => {
    let uploads = 0
    handlers['PUT /file'] = (config) => {
      if (++uploads === 2) throw refused(500, config)
      return { id: 'file' }
    }
    await open(A)
    await typeTitle('Changed')
    await pickFiles('one.txt', 'two.txt')
    await save()
    expect(address()).toBe(A)
    await go('/settings/account')
    expect(questions()).toBe(1)
    await keepEditing()

    await clickIn('.p-fileupload-file:last-of-type .p-fileupload-file-remove-button')
    expect(leavingTheTabIsStopped(), 'one.txt and the title are stored').toBe(false)
    await save()
    expect(uploads, 'one.txt is not sent twice').toBe(2)
  })

  describe('tags the server assigned meanwhile', () => {
    const AUTO = { id: 'tag-auto', name: 'Scans', color: '#1976d2' }
    const PRESERVED = { tags: [], reset: null }
    let updates: URLSearchParams[]
    const tagsSent = () => updates.map((u) => ({ tags: u.getAll('tags').sort(), reset: u.get('tags_reset') }))
    const pickTags = async (...ids: string[]) => {
      app.getComponent({ name: 'TagPicker' }).vm.$emit('update:modelValue', ids)
      await settle()
    }

    beforeEach(() => {
      updates = []
      for (const id of ['doc-a', 'doc-new']) {
        handlers[`POST /document/${id}`] = (config) => {
          updates.push(new URLSearchParams(String(config.data)))
          return { id }
        }
      }
    })

    // The first file is stored, and a rule tags the document because of it; the second one fails once.
    async function saveWithOneFileFailing() {
      let uploads = 0
      handlers['PUT /file'] = (config) => {
        if (++uploads === 2) throw refused(500, config)
        return { id: 'file' }
      }
      await pickFiles('one.txt', 'two.txt')
      await save()
      updates = []
    }

    it.each([{ chosen: [] }, { chosen: ['tag-1'] }])('survive a retry after a creation, $chosen', async ({ chosen }) => {
      await open(ADD)
      await typeTitle('New')
      await pickTags(...chosen)
      await saveWithOneFileFailing()
      await save()
      expect(tagsSent(), 'the user changed no tag').toEqual([PRESERVED])
      expect(address()).toBe('/document/view/doc-new/content')
    })

    it('survive a retry after an update of a document without tags', async () => {
      handlers['GET /document/doc-a'] = () => stored('doc-a', { tags: [] })
      await open(A)
      await saveWithOneFileFailing()
      await save()
      expect(tagsSent()).toEqual([PRESERVED])
    })

    it('survive a retry for which the user did change the tags', async () => {
      await open(ADD)
      await typeTitle('New')
      await pickTags('tag-1')
      await saveWithOneFileFailing()
      handlers['GET /document/doc-new'] = () => stored('doc-new', { tags: [TAGS[0], AUTO] })
      await pickTags('tag-2')
      await save()
      expect(tagsSent()).toEqual([{ tags: ['tag-2', 'tag-auto'], reset: null }])
    })

    it('are not at risk when they cannot be read: the retry fails and can be repeated', async () => {
      await open(ADD)
      await typeTitle('New')
      await pickTags('tag-1')
      await saveWithOneFileFailing()
      handlers['GET /document/doc-new'] = (config) => {
        throw refused(503, config)
      }
      await pickTags()
      await save()
      expect(tagsSent()).toEqual([])
      expect(address()).toBe(ADD)
      handlers['GET /document/doc-new'] = () => stored('doc-new', { tags: [TAGS[0], AUTO] })
      await save()
      expect(tagsSent()).toEqual([{ tags: ['tag-auto'], reset: null }])
    })

    it.each([['<html></html>'], [{}], [{ tags: null }]])('are not at risk when the answer is %j', async (answer) => {
      await open(ADD)
      await typeTitle('New')
      await pickTags('tag-1')
      await saveWithOneFileFailing()
      handlers['GET /document/doc-new'] = () => answer
      await pickTags()
      await save()
      expect(tagsSent()).toEqual([])
      expect(address()).toBe(ADD)
      expect(leavingTheTabIsStopped()).toBe(true)
      handlers['GET /document/doc-new'] = () => stored('doc-new', { tags: [TAGS[0], AUTO] })
      await save()
      expect(tagsSent()).toEqual([{ tags: ['tag-auto'], reset: null }])
    })

    describe('and a number still being typed', () => {
      async function typeDigit(digit: string) {
        const amount = app.get('#meta-m1').element as HTMLInputElement
        amount.focus()
        await settle()
        amount.dispatchEvent(
          new KeyboardEvent('keypress', { key: digit, code: `Digit${digit}`, bubbles: true, cancelable: true }),
        )
        await settle()
        expect(amount.value).toBe(digit)
      }
      beforeEach(async () => {
        handlers['GET /metadata'] = () => ({ metadata: [{ id: 'm1', name: 'Amount', type: 'INTEGER' }] })
        await open(ADD)
        await typeTitle('New')
        await saveWithOneFileFailing()
        await pickTags('tag-1')
      })

      it('is sent when it was typed before saving', async () => {
        handlers['GET /document/doc-new'] = () => stored('doc-new', { tags: [AUTO] })
        await typeDigit('7')
        await save()
        expect(updates.map((u) => u.getAll('metadata_value'))).toEqual([['7']])
        expect(tagsSent()).toEqual([{ tags: ['tag-1', 'tag-auto'], reset: null }])
        expect(address()).toBe('/document/view/doc-new/content')
      })

      it('is unsaved when it was typed while the tags were read', async () => {
        const current = pending()
        handlers['GET /document/doc-new'] = () => current.promise
        await save()
        await typeDigit('7')
        await typeTitle('Newer')
        current.resolve(stored('doc-new', { tags: [AUTO] }))
        await settle()
        expect(updates.map((u) => [u.get('title'), u.getAll('metadata_value')])).toEqual([['New', []]])
        expect(questions(), 'the redirect would drop it').toBe(1)
        await keepEditing()
        await typeTitle('New')
        expect(leavingTheTabIsStopped(), 'the number alone').toBe(true)
        await save()
        expect(updates[1].getAll('metadata_value')).toEqual(['7'])
      })
    })

    it('are read before the retry, which is not sent any more once the user has left', async () => {
      await open(ADD)
      await typeTitle('New')
      await saveWithOneFileFailing()
      await pickTags('tag-1')
      const current = pending()
      handlers['GET /document/doc-new'] = () => current.promise
      await save()
      await go('/settings/account')
      await discard()
      current.resolve(stored('doc-new', { tags: [AUTO] }))
      await settle()
      expect(tagsSent()).toEqual([])
      expect(address()).toBe('/settings/account')
    })

    it.each([
      { name: 'no tag changed', chosen: null, expected: PRESERVED },
      { name: 'one tag removed', chosen: ['tag-2'], expected: { tags: ['tag-2'], reset: null } },
      { name: 'all tags removed', chosen: [], expected: { tags: [], reset: 'true' } },
    ])('an ordinary update, $name', async ({ chosen, expected }) => {
      await open(A)
      await typeTitle('Changed')
      if (chosen) await pickTags(...chosen)
      await save()
      expect(tagsSent()).toEqual([expected])
    })
  })

  it('a file queued while the others upload is not dropped', async () => {
    const first = pending()
    handlers['PUT /file'] = () => first.promise
    await open(A)
    await pickFiles('one.txt')
    await save()
    await pickFiles('two.txt')
    first.resolve({ id: 'file' })
    await settle()
    expect(questions()).toBe(1)
    await keepEditing()
    await save()
    expect(sent('PUT /file')).toBe(2)
    expect(address()).toBe('/document/view/doc-a/content')
  })
})

describe('leaving while a save or an upload runs', () => {
  it('stops the files that are left and neither redirects nor touches the next form', async () => {
    const first = pending()
    handlers['PUT /file'] = () => first.promise
    await open(A)
    await pickFiles('one.txt', 'two.txt')
    await save()
    expect(sent('PUT /file')).toBe(1)

    await go(B)
    expect(questions()).toBe(1)
    const text = document.querySelector('[role="alertdialog"]')!.textContent
    expect(text).toContain(i18n.global.t('ui.leave_guard.message_running'))
    await discard()
    expect(address()).toBe(B)
    await typeTitle('Edit of B')
    first.resolve({ id: 'file' })
    await settle()
    expect(sent('PUT /file'), 'the second file').toBe(1)
    expect(address()).toBe(B)
    expect(title()).toBe('Edit of B')
    expect(leavingTheTabIsStopped()).toBe(true)
  })

  it('a document created after leaving is not taken over by the next new one', async () => {
    const created = pending()
    handlers['PUT /document'] = () => created.promise
    await open(ADD)
    await typeTitle('First')
    await save()
    await go(A)
    await discard()
    await go(ADD)
    created.resolve({ id: 'doc-new' })
    await settle()
    expect(address()).toBe(ADD)
    handlers['PUT /document'] = () => ({ id: 'doc-other' })
    await typeTitle('Second')
    await save()
    expect(sent('POST /document/doc-new')).toBe(0)
    expect(sent('PUT /document')).toBe(2)
  })

  it('staying lets it finish', async () => {
    const first = pending()
    handlers['PUT /file'] = () => first.promise
    await open(A)
    await pickFiles('one.txt', 'two.txt')
    await save()
    await go('/settings/account')
    await keepEditing()
    first.resolve({ id: 'file' })
    await settle()
    expect(sent('PUT /file')).toBe(2)
    expect(address()).toBe('/document/view/doc-a/content')
  })

  it('a save that finishes while the question is open answers it', async () => {
    const saved = pending()
    handlers['POST /document/doc-a'] = () => saved.promise
    await open(A)
    await typeTitle('Changed')
    await save()
    await go('/settings/account')
    expect(questions()).toBe(1)
    saved.resolve({ id: 'doc-a' })
    await settle()
    expect(questions(), 'nothing is left to lose').toBe(0)
    expect(address()).toBe('/settings/account')
  })
})

describe('signing out', () => {
  it('asks before the session ends; staying keeps session, draft, queue and a running upload', async () => {
    const first = pending()
    handlers['PUT /file'] = () => first.promise
    await open(A)
    await pickFiles('one.txt', 'two.txt')
    await save()
    await typeTitle('Changed')
    await signOut()
    expect(questions()).toBe(1)
    expect(sent('POST /user/logout')).toBe(0)
    await keepEditing()
    expect(sent('POST /user/logout')).toBe(0)
    expect(useAuthStore().username).toBe('alice')
    expect(title()).toBe('Changed')
    first.resolve({ id: 'file' })
    await settle()
    expect(sent('PUT /file')).toBe(2)
  })

  it.each([
    ['answered', () => ({}), '#/login?local=1'],
    ['failed', () => Promise.reject(new Error('network down')), '#/login?local=1&signout=failed'],
  ])('asks once when the request is %s, and sends no further file', async (_, logout, target) => {
    const first = pending()
    handlers['PUT /file'] = () => first.promise
    handlers['POST /user/logout'] = logout
    await open(A)
    await typeTitle('Changed')
    await pickFiles('one.txt', 'two.txt')
    await save()
    await signOut()
    await discard()
    expect(questions()).toBe(0)
    expect(loadedInstead()).toEqual([target])
    expect(leavingTheTabIsStopped()).toBe(false)
    first.resolve({ id: 'file' })
    await settle()
    expect(sent('PUT /file')).toBe(1)
  })

  it('nothing asks while the answer is awaited or while the identity provider takes over', async () => {
    const answer = pending()
    handlers['POST /user/logout'] = () => answer.promise
    await open(A)
    await typeTitle('Changed')
    await signOut()
    await discard()
    expect(sent('POST /user/logout')).toBe(1)
    expect(leavingTheTabIsStopped()).toBe(false)

    const back = vi.spyOn(window.history, 'go')
    handlers['GET /document/doc-a'] = (config) => {
      throw refused(401, config)
    }
    answer.resolve({ logout_url: '#/end-session' })
    await settle()
    expect(questions()).toBe(0)
    expect(leavingTheTabIsStopped()).toBe(false)
    expect(window.location.hash, 'nothing takes the browser elsewhere').toBe('#/end-session')
    expect(back).not.toHaveBeenCalled()
  })

  it('a second sign-out during the question is not a second one', async () => {
    await open(A)
    await typeTitle('Changed')
    await signOut()
    await signOut()
    expect(questions()).toBe(1)
    await discard()
    expect(sent('POST /user/logout')).toBe(1)
  })

  it('a clean form signs out at once', async () => {
    await open(A)
    await signOut()
    expect(questions()).toBe(0)
    expect(sent('POST /user/logout')).toBe(1)
    expect(loadedInstead()).toEqual(['#/login?local=1'])
  })
})

describe('an expired session', () => {
  const refuse = (status: number) =>
    expect(
      api.get('/anything', {
        adapter: (config) => Promise.reject(refused(status, config as InternalAxiosRequestConfig)),
      }),
    ).rejects.toBeDefined()

  it('replaces the document without a question', async () => {
    await open(A)
    await typeTitle('Changed')
    expect(leavingTheTabIsStopped()).toBe(true)
    await refuse(401)
    expect(leavingTheTabIsStopped()).toBe(false)
    await settle()
    expect(questions()).toBe(0)
    expect(loadedInstead()).toEqual(['#/login'])
  })

  it.each([
    ['another page', '/settings/account'],
    ['the login page', '/login'],
  ])('is not held up by an open question about %s', async (_, to) => {
    await open('/document', A)
    await typeTitle('Changed')
    window.location.hash = `#${to}`
    await settle()
    expect(questions()).toBe(1)
    await refuse(401)
    await settle()
    expect(loadedInstead()).toEqual(['#/login'])
  })

  it('found while the document loads does not go back instead of to the login page', async () => {
    handlers['GET /document/doc-a'] = (config) => {
      throw refused(401, config)
    }
    const step = vi.spyOn(window.history, 'go')
    await open('/document', A)
    expect(step).not.toHaveBeenCalled()
    expect(loadedInstead()).toEqual(['#/login'])
  })

  it('an answer given too late does not step the history against the new document', async () => {
    await open('/document')
    await go(A)
    await typeTitle('Changed')
    await traverse(-1)
    expect(questions()).toBe(1)
    await refuse(401)
    await settle()
    const step = vi.spyOn(window.history, 'go')
    await keepEditing()
    expect(step).not.toHaveBeenCalled()
    expect(loadedInstead()).toEqual(['#/login'])
  })

  it('403 changes nothing', async () => {
    await open(A)
    await typeTitle('Changed')
    await refuse(403)
    await settle()
    expect(address()).toBe(A)
    expect(loadedInstead()).toEqual([])
    await go('/settings/account')
    expect(questions()).toBe(1)
  })

  it('typing the login address oneself does ask', async () => {
    await open('/document', A)
    await typeTitle('Changed')
    window.location.hash = '#/login'
    await settle()
    expect(questions()).toBe(1)
    await keepEditing()
    expect(address()).toBe(A)
    expect(loadedInstead()).toEqual([])
  })
})

describe('importing an email', () => {
  it('asks before anything is sent; staying sends nothing', async () => {
    await open(ADD)
    await typeTitle('Draft')
    await pickEml()
    expect(questions()).toBe(1)
    expect(sent('PUT /document/eml')).toBe(0)
    await keepEditing()
    expect(sent('PUT /document/eml')).toBe(0)
    expect(title()).toBe('Draft')
    await pickEml()
    await discard()
    expect(sent('PUT /document/eml')).toBe(1)
    expect(questions(), 'not asked again for the same draft').toBe(0)
    expect(address()).toBe('/document/view/doc-new/content')
  })

  it('a failed import leaves the draft protected', async () => {
    handlers['PUT /document/eml'] = (config) => {
      throw refused(500, config)
    }
    await open(ADD)
    await typeTitle('Draft')
    await pickEml()
    await discard()
    expect(title()).toBe('Draft')
    await go('/settings/account')
    expect(questions()).toBe(1)
  })

  it('does not redirect once the page was left', async () => {
    const imported = pending()
    handlers['PUT /document/eml'] = () => imported.promise
    await open(ADD)
    await pickEml()
    expect(sent('PUT /document/eml'), 'an empty form starts at once').toBe(1)
    await go('/settings/account')
    expect(questions(), 'the import runs').toBe(1)
    await discard()
    imported.resolve({ id: 'doc-new' })
    await settle()
    expect(address()).toBe('/settings/account')
  })
})

describe('closing the tab', () => {
  it('has a handler only while there is something to lose', async () => {
    const added = vi.spyOn(window, 'addEventListener')
    const removed = vi.spyOn(window, 'removeEventListener')
    const count = (spy: typeof added | typeof removed) =>
      spy.mock.calls.filter(([type]) => type === 'beforeunload').length
    await open(A)
    expect(count(added)).toBe(0)
    await typeTitle('Changed')
    expect(count(added)).toBe(1)
    expect(leavingTheTabIsStopped()).toBe(true)
    await typeTitle('Title of doc-a')
    expect(count(removed)).toBe(1)
    await typeTitle('Changed')
    await go('/settings/account')
    await discard()
    expect(count(removed)).toBe(2)
    expect(leavingTheTabIsStopped()).toBe(false)
  })
})

describe('the question', () => {
  it.each([
    ['the button', keepEditing],
    ['the close button', () => clickIn('.p-dialog-close-button')],
    [
      'Escape',
      async () => {
        document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape' }))
        await settle()
      },
    ],
  ])('is answered by %s, and can be asked again', async (_, dismiss) => {
    await open(A)
    await typeTitle('Changed')
    const outcome = vi.fn()
    void router.push('/settings/account').then(outcome)
    await settle()
    expect(questions()).toBe(1)
    await dismiss()
    await dialogGone()
    expect(questions()).toBe(0)
    expect(outcome).toHaveBeenCalledTimes(1)
    expect(address()).toBe(A)
    await go('/settings/account')
    expect(questions()).toBe(1)
    await discard()
    expect(address()).toBe('/settings/account')
  })

  it('a second navigation shares it; staying restores the address for both', async () => {
    await open('/document')
    await go(A)
    await typeTitle('Changed')
    await go('/settings/account')
    await traverse(-1)
    expect(questions()).toBe(1)
    await keepEditing()
    expect(questions()).toBe(0)
    expect(address()).toBe(A)
    expect(title()).toBe('Changed')
  })

  it('after leaving, the latest destination wins', async () => {
    await open(A)
    await typeTitle('Changed')
    await go('/settings/account')
    await go('/tag')
    expect(questions()).toBe(1)
    await discard()
    expect(questions()).toBe(0)
    expect(address()).toBe('/tag')
  })
})

describe('the tag tree', () => {
  it('back and forward instead of an answer leave the filter as it was', async () => {
    await open('/document')
    await go(A)
    await typeTitle('Changed')
    const filter = useTagFilterStore()
    filter.toggleTag('tag-1')
    await settle()
    expect(questions()).toBe(1)
    await traverse(-1)
    await traverse(1)
    await dialogGone()
    expect(address()).toBe(A)
    expect(title()).toBe('Changed')
    expect([...filter.selectedTagIds]).toEqual([])
  })

  it('a second tag chosen during the question: leaving keeps the choice, staying drops both', async () => {
    await open(A)
    await typeTitle('Changed')
    const filter = useTagFilterStore()
    const chooseBoth = async () => {
      filter.toggleTag('tag-1')
      await settle()
      filter.toggleTag('tag-2')
      await settle()
      expect(questions()).toBe(1)
    }
    await chooseBoth()
    await keepEditing()
    expect([...filter.selectedTagIds]).toEqual([])
    await chooseBoth()
    await discard()
    expect([...filter.selectedTagIds]).toEqual(['tag-1', 'tag-2'])
    expect(new URLSearchParams(address().split('?')[1]).get('tags')).toBe('tag-1,tag-2')
  })

  it('another page chosen during the question does not take the tag back', async () => {
    await open(A)
    await typeTitle('Changed')
    const filter = useTagFilterStore()
    filter.toggleTag('tag-1')
    await settle()
    await go('/settings/account')
    await discard()
    expect(address()).toBe('/settings/account')
    expect([...filter.selectedTagIds]).toEqual(['tag-1'])
    await go('/tag')
    expect([...filter.selectedTagIds]).toEqual(['tag-1'])
  })

  it('a tag chosen and then not followed leaves the filter as it was', async () => {
    await open(A)
    const filter = useTagFilterStore()
    filter.toggleTag('tag-2')
    await settle()
    expect(address(), 'a clean form is left at once').toBe('/document?tags=tag-2')

    await go(A)
    await typeTitle('Changed')
    filter.toggleTag('tag-1')
    await settle()
    expect(questions()).toBe(1)
    await keepEditing()
    expect([...filter.selectedTagIds]).toEqual(['tag-2'])
    filter.showDocumentsForTag('tag-1')
    await settle()
    await keepEditing()
    expect([...filter.selectedTagIds]).toEqual(['tag-2'])

    filter.toggleTag('tag-1')
    await settle()
    await discard()
    expect([...filter.selectedTagIds]).toEqual(['tag-2', 'tag-1'])
    expect(address()).toContain('/document?tags=')
  })
})
