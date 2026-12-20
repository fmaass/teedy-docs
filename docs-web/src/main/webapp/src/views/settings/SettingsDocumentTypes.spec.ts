import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, disposePinia, getActivePinia, setActivePinia } from 'pinia'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import PrimeVue from 'primevue/config'
import ToastService from 'primevue/toastservice'
import ConfirmationService from 'primevue/confirmationservice'

// The page as the app assembles it: the real router with its guards, the real shell, the real dialogs.
// Only the HTTP client is replaced. A request answers from `answers`, and every write is recorded.
const http = vi.hoisted(() => ({
  answers: new Map<string, unknown>(),
  writes: [] as [string, string, [string, string][]][],
}))
vi.mock('../../api/client', () => {
  const answer = (url: string) => {
    if (!http.answers.has(url)) return new Promise(() => {})
    const data = http.answers.get(url)
    if (data instanceof Promise) return data.then((later) => ({ data: later }))
    return data instanceof Error ? Promise.reject(data) : Promise.resolve({ data })
  }
  const write = (verb: string) => (url: string, body?: URLSearchParams) => {
    http.writes.push([verb, url, body ? [...body.entries()] : []])
    return answer(`${verb} ${url}`)
  }
  return { default: { get: answer, put: write('put'), post: write('post'), delete: write('delete') } }
})

import App from '../../App.vue'
import router from '../../router'
import { i18n } from '../../i18n'
import { useAuthStore } from '../../stores/auth'

vi.setConfig({ testTimeout: 20_000 })

const DEFINITIONS = [
  { id: 'amount', name: 'Amount', type: 'FLOAT' },
  { id: 'due', name: 'Due date', type: 'DATE' },
  { id: 'payee', name: 'Payee', type: 'STRING' },
]
const INVOICE = {
  id: 'type-invoice',
  name: 'Invoice',
  icon: 'emoji:🧾',
  order: 0,
  metadata: [
    { id: 'due', required: false },
    { id: 'amount', required: true },
  ],
}
const LETTER = { id: 'type-letter', name: 'Letter', order: 1, metadata: [] }

function refusal(status: number, data: unknown) {
  return Object.assign(new Error(`status ${status}`), { response: { status, data } })
}

let wrapper: VueWrapper | undefined

function signIn(admin: boolean) {
  const auth = useAuthStore()
  auth.user = {
    anonymous: false,
    username: admin ? 'admin' : 'alice',
    base_functions: admin ? ['ADMIN'] : [],
  } as unknown as typeof auth.user
  auth.initialized = true
}

async function open(path: string, { shell = 'new', admin = true } = {}) {
  localStorage.setItem('teedy-shell', shell)
  setActivePinia(createPinia())
  signIn(admin)
  await router.push(path)
  wrapper = mount(App, {
    attachTo: document.body,
    global: {
      plugins: [
        router,
        i18n,
        PrimeVue,
        ToastService,
        ConfirmationService,
        [VueQueryPlugin, { queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }) }],
      ],
    },
  })
  await flushPromises()
}

const page = () => document.querySelector<HTMLElement>('.document-types-settings')
const editor = () => document.querySelector<HTMLElement>('.p-dialog.document-type-editor')
const question = () => document.querySelector<HTMLElement>('[role="alertdialog"]')
const buttonNamed = (root: ParentNode, name: string) =>
  Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => (b.getAttribute('aria-label') ?? b.textContent!.trim()) === name,
  )
async function click(root: ParentNode | null, name: string) {
  const button = buttonNamed(root!, name)
  expect(button, `the button "${name}"`).toBeDefined()
  button!.click()
  await flushPromises()
}
const nameField = () => editor()!.querySelector<HTMLInputElement>('#document-type-name')!
async function typeName(value: string) {
  nameField().value = value
  nameField().dispatchEvent(new Event('input'))
  await flushPromises()
}
/** The fields of the open editor, in order, each with its required flag. */
const editorFields = () =>
  Array.from(editor()!.querySelectorAll<HTMLElement>('[data-field-id]'), (row) => [
    row.querySelector('.field-name')!.textContent!.trim(),
    row.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked,
  ])
async function addField(name: string) {
  editor()!.querySelector<HTMLElement>('#document-type-add-field')!.click()
  await flushPromises()
  const option = Array.from(document.querySelectorAll<HTMLElement>('.p-select-option')).find(
    (o) => o.textContent!.trim() === name,
  )
  expect(option, `the option ${name}`).toBeDefined()
  // PrimeVue selects on mousedown; its click handler only stops propagation.
  option!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
  await flushPromises()
}
async function toggleRequired(name: string) {
  const row = Array.from(editor()!.querySelectorAll<HTMLElement>('[data-field-id]')).find(
    (r) => r.querySelector('.field-name')!.textContent!.trim() === name,
  )!
  row.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click()
  await flushPromises()
}
/** Presses a button with the keyboard: it has the focus, and Enter activates it as a browser would. */
async function press(name: string) {
  const button = buttonNamed(editor()!, name)!
  button.focus()
  expect(document.activeElement).toBe(button)
  button.click()
  await flushPromises()
}

beforeEach(() => {
  localStorage.clear()
  http.answers.clear()
  http.writes.length = 0
  http.answers.set('/documenttype', { document_types: [INVOICE, LETTER] })
  http.answers.set('/metadata', { metadata: DEFINITIONS })
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  disposePinia(getActivePinia()!)
  document.body.replaceChildren()
})

describe('the page of document types', () => {
  it('lists each type with its icon and its fields in their order, the required ones marked', async () => {
    await open('/settings/document-types')
    expect(page()!.querySelector('h1')!.textContent).toBe('Document types')
    const rows = Array.from(page()!.querySelectorAll('tbody tr'), (row) => [
      row.querySelector('.type-name')!.textContent!.trim(),
      Array.from(row.querySelectorAll('.type-fields li'), (li) => li.textContent!.trim()),
    ])
    expect(rows).toEqual([
      ['🧾Invoice', ['Due date', 'Amount (required)']],
      ['Letter', []],
    ])
  })

  it('creates a type with ordered fields, one required, ordered by keyboard', async () => {
    http.answers.set('put /documenttype', { id: 'type-new' })
    await open('/settings/document-types')
    await click(page(), 'Add document type')
    await typeName('Contract')
    await addField('Amount')
    await addField('Payee')
    await toggleRequired('Payee')
    expect(editorFields()).toEqual([['Amount', false], ['Payee', true]])

    await press('Move Payee up')
    expect(editorFields()).toEqual([['Payee', true], ['Amount', false]])
    // The moved field keeps the focus, on the button that can still move it.
    expect(document.activeElement).toBe(buttonNamed(editor()!, 'Move Payee down'))

    await click(editor(), 'Save')
    expect(http.writes).toEqual([
      ['put', '/documenttype', [['name', 'Contract'], ['metadata_id', 'payee'], ['metadata_id', 'amount'], ['required_metadata_id', 'payee']]],
    ])
    expect(editor()).toBeNull()
  })

  it('offers each field once and removes one', async () => {
    await open('/settings/document-types')
    await click(page(), 'Edit Invoice')
    expect(editorFields()).toEqual([['Due date', false], ['Amount', true]])
    editor()!.querySelector<HTMLElement>('#document-type-add-field')!.click()
    await flushPromises()
    expect(Array.from(document.querySelectorAll('.p-select-option'), (o) => o.textContent!.trim())).toEqual(['Payee'])
    await click(editor(), 'Remove Due date')
    expect(editorFields()).toEqual([['Amount', true]])
  })

  it('offers a removed field again without showing it as chosen', async () => {
    await open('/settings/document-types')
    await click(page(), 'Add document type')
    await addField('Payee')
    await click(editor(), 'Remove Payee')
    const label = () => editor()!.querySelector('.add-field .p-select-label')!.textContent!.trim()
    expect(label()).toBe('Add a field')
    await addField('Payee')
    expect(editorFields()).toEqual([['Payee', false]])
  })

  it('opens a type as the server has it now, which another tab may have changed', async () => {
    http.answers.set('post /documenttype/type-invoice', { id: 'type-invoice' })
    await open('/settings/document-types')
    // Another tab removed Due date after this one listed the types.
    http.answers.set('/documenttype', { document_types: [{ ...INVOICE, metadata: [{ id: 'amount', required: true }] }, LETTER] })
    await click(page(), 'Edit Invoice')
    expect(editorFields()).toEqual([['Amount', true]])
    await typeName('Bill')
    await click(editor(), 'Save')
    expect(http.writes).toEqual([
      ['post', '/documenttype/type-invoice', [['name', 'Bill'], ['icon', 'emoji:🧾'], ['metadata_id', 'amount'], ['required_metadata_id', 'amount']]],
    ])
  })

  it('opens no editor while the current definition is read, and none if it cannot be read', async () => {
    await open('/settings/document-types')
    let answer!: (data: unknown) => void
    http.answers.set('/documenttype', new Promise((resolve) => (answer = resolve)))
    await click(page(), 'Edit Invoice')
    expect(editor()).toBeNull()
    expect(buttonNamed(page()!, 'Edit Invoice')!.disabled).toBe(true)
    expect(buttonNamed(page()!, 'Edit Letter')!.disabled).toBe(true)
    // Nothing else may start meanwhile, or the answer would arrive into it.
    for (const name of ['Add document type', 'Delete Invoice', 'Delete Letter']) {
      expect(buttonNamed(page()!, name)!.disabled, name).toBe(true)
    }
    answer({ document_types: [INVOICE, LETTER] })
    await flushPromises()
    expect(editorFields()).toEqual([['Due date', false], ['Amount', true]])
    await click(editor(), 'Cancel')

    http.answers.set('/documenttype', refusal(500, {}))
    await click(page(), 'Edit Invoice')
    expect(editor()).toBeNull()
    expect(document.body.textContent).toContain('The document type could not be opened')
  })

  // A real browser keeps these buttons behind the modal; the answer must not rely on that.
  it('lets a late answer replace neither a new draft nor a deletion question', async () => {
    await open('/settings/document-types')
    let answer!: (data: unknown) => void
    http.answers.set('/documenttype', new Promise((resolve) => (answer = resolve)))
    await click(page(), 'Add document type')
    await typeName('Draft')
    await click(page(), 'Edit Invoice')
    answer({ document_types: [INVOICE, LETTER] })
    await flushPromises()
    expect([editor()!.querySelector('.p-dialog-title')!.textContent, nameField().value]).toEqual(['New document type', 'Draft'])
    await click(editor(), 'Cancel')
    await click(question(), 'Discard and continue')

    http.answers.set('/documenttype', new Promise((resolve) => (answer = resolve)))
    await click(page(), 'Delete Letter')
    await click(page(), 'Edit Invoice')
    answer({ document_types: [INVOICE, LETTER] })
    await flushPromises()
    expect(editor()).toBeNull()
    expect(question()).not.toBeNull()
  })

  it('does not save over a change made elsewhere after the editor opened, and offers that change', async () => {
    await open('/settings/document-types')
    await click(page(), 'Edit Invoice')
    // Another tab removes Due date now.
    http.answers.set('/documenttype', { document_types: [{ ...INVOICE, metadata: [{ id: 'amount', required: true }] }, LETTER] })
    await typeName('Bill')
    await click(editor(), 'Save')
    expect(http.writes).toEqual([])
    expect([nameField().value, editorFields()]).toEqual(['Bill', [['Due date', false], ['Amount', true]]])
    expect(editor()!.querySelector('.conflict-message')!.textContent).toContain(
      'This document type was changed elsewhere after you opened it. Your changes have not been saved.',
    )

    await click(editor(), 'Load the current version')
    expect([nameField().value, editorFields()]).toEqual(['Invoice', [['Amount', true]]])
    expect(editor()!.querySelector('.conflict-message')).toBeNull()
  })

  it.each([
    ['its name', { name: 'Bill' }],
    ['its icon', { icon: 'set:i2' }],
    ['its icon taken away', { icon: undefined }],
    ['its position', { order: 5 }],
    ['the order of its fields', { metadata: [INVOICE.metadata[1], INVOICE.metadata[0]] }],
    ['a required flag', { metadata: [{ id: 'due', required: true }, INVOICE.metadata[1]] }],
    ['a field added', { metadata: [...INVOICE.metadata, { id: 'payee', required: false }] }],
  ])('counts a change elsewhere to %s as a conflict', async (_case, change) => {
    await open('/settings/document-types')
    await click(page(), 'Edit Invoice')
    http.answers.set('/documenttype', { document_types: [{ ...INVOICE, ...change }, LETTER] })
    await typeName('Receipt')
    await click(editor(), 'Save')
    expect(http.writes).toEqual([])
    expect(editor()!.querySelector('.conflict-message')).not.toBeNull()
  })

  it('says so when the type was deleted elsewhere, and keeps the draft', async () => {
    await open('/settings/document-types')
    await click(page(), 'Edit Invoice')
    http.answers.set('/documenttype', { document_types: [LETTER] })
    await typeName('Receipt')
    await click(editor(), 'Save')
    expect(http.writes).toEqual([])
    expect(nameField().value).toBe('Receipt')
    expect(editor()!.querySelector('.conflict-message')!.textContent!.trim()).toBe('This document type no longer exists')
    expect(buttonNamed(editor()!, 'Load the current version')).toBeUndefined()
  })

  it('does not open what a list request already under way read before a change elsewhere', async () => {
    await open('/settings/document-types')
    // Saving Letter starts a refresh of the list, which reads the old list; its answer is still on the way.
    let savedLetter!: (data: unknown) => void
    http.answers.set('post /documenttype/type-letter', new Promise((resolve) => (savedLetter = resolve)))
    await click(page(), 'Edit Letter')
    await typeName('Letters')
    await click(editor(), 'Save')
    let older!: (data: unknown) => void
    http.answers.set('/documenttype', new Promise((resolve) => (older = resolve)))
    savedLetter({ id: 'type-letter' })
    await flushPromises()
    expect(editor()).toBeNull()
    // Another tab removes Due date now.
    http.answers.set('/documenttype', { document_types: [{ ...INVOICE, metadata: [{ id: 'amount', required: true }] }, LETTER] })
    http.answers.set('post /documenttype/type-invoice', { id: 'type-invoice' })
    await click(page(), 'Edit Invoice')
    older({ document_types: [INVOICE, LETTER] })
    await flushPromises()
    expect(editorFields()).toEqual([['Amount', true]])
    await typeName('Bill')
    await click(editor(), 'Save')
    expect(http.writes.at(-1)).toEqual([
      'post',
      '/documenttype/type-invoice',
      [['name', 'Bill'], ['icon', 'emoji:🧾'], ['metadata_id', 'amount'], ['required_metadata_id', 'amount']],
    ])
  })

  // Another tab renamed Invoice to Contract and created a new Invoice.
  const RENAMED = { document_types: [{ ...INVOICE, name: 'Contract' }, LETTER, { ...LETTER, id: 'type-new-invoice', name: 'Invoice', order: 2 }] }

  it('deletes nothing when the listed type was changed elsewhere, and asks again about it as it is now', async () => {
    http.answers.set('delete /documenttype/type-invoice', { status: 'ok' })
    await open('/settings/document-types')
    http.answers.set('/documenttype', RENAMED)
    await click(page(), 'Delete Invoice')
    await click(question(), 'Yes')
    expect(http.writes).toEqual([])
    expect(question()!.textContent).toContain(
      'This document type was changed elsewhere after the list was shown. Delete "Contract" as it is now?',
    )
    expect(Array.from(page()!.querySelectorAll('.type-name'), (n) => n.textContent!.trim())).toEqual(['🧾Contract', 'Letter', 'Invoice'])

    await click(question(), 'Yes')
    expect(http.writes).toEqual([['delete', '/documenttype/type-invoice', []]])
  })

  it('deletes nothing when the type changed elsewhere while the question was open', async () => {
    await open('/settings/document-types')
    await click(page(), 'Delete Invoice')
    http.answers.set('/documenttype', RENAMED)
    await click(question(), 'Yes')
    expect(http.writes).toEqual([])
    expect(question()!.textContent).toContain('Delete "Contract" as it is now?')
    await click(question(), 'No')
    expect(http.writes).toEqual([])
  })

  it.each([
    ['is gone', { document_types: [LETTER] }, 'This document type no longer exists'],
    ['cannot be read', refusal(500, {}), 'Could not delete the document type'],
  ])('deletes nothing when the type %s just before', async (_case, answer, text) => {
    await open('/settings/document-types')
    http.answers.set('/documenttype', answer)
    await click(page(), 'Delete Invoice')
    await click(question(), 'Yes')
    expect(http.writes).toEqual([])
    expect(question()).toBeNull()
    expect(document.body.textContent).toContain(text)
  })

  it('opens no editor for a type that is gone meanwhile', async () => {
    await open('/settings/document-types')
    http.answers.set('/documenttype', { document_types: [LETTER] })
    await click(page(), 'Edit Invoice')
    expect(editor()).toBeNull()
    expect(document.body.textContent).toContain('This document type no longer exists')
    expect(Array.from(page()!.querySelectorAll('.type-name'), (n) => n.textContent!.trim())).toEqual(['Letter'])
  })

  it.each([
    ['is still running', () => new Promise(() => {})],
    ['has failed', () => refusal(500, {})],
  ])('lists a type as it was saved while the refresh after the save %s', async (_case, refresh) => {
    let saved!: (data: unknown) => void
    http.answers.set('post /documenttype/type-invoice', new Promise((resolve) => (saved = resolve)))
    await open('/settings/document-types')
    await click(page(), 'Edit Invoice')
    await click(editor(), 'Remove Due date')
    await click(editor(), 'Save')
    // The save has checked the stored type; from here on the list is not read again successfully.
    const answer = refresh()
    if (answer instanceof Error) http.answers.set('/documenttype', answer)
    else http.answers.delete('/documenttype')
    saved({ id: 'type-invoice' })
    await flushPromises()
    expect(editor()).toBeNull()

    const invoice = Array.from(page()!.querySelectorAll('tbody tr')).find((row) => row.textContent!.includes('Invoice'))!
    expect(Array.from(invoice.querySelectorAll('.type-fields li'), (li) => li.textContent!.trim())).toEqual(['Amount (required)'])
  })

  it('lists a new type at once, before the refresh comes back', async () => {
    http.answers.set('put /documenttype', { id: 'type-new' })
    await open('/settings/document-types')
    http.answers.delete('/documenttype')
    await click(page(), 'Add document type')
    await typeName('Contract')
    await addField('Payee')
    await click(editor(), 'Save')
    const contract = Array.from(page()!.querySelectorAll('tbody tr')).find((row) => row.textContent!.includes('Contract'))
    expect(Array.from(contract?.querySelectorAll('.type-fields li') ?? [], (li) => li.textContent!.trim())).toEqual(['Payee'])
  })

  it('saves a changed type in full, so that what was removed is gone', async () => {
    http.answers.set('post /documenttype/type-invoice', { id: 'type-invoice' })
    await open('/settings/document-types')
    await click(page(), 'Edit Invoice')
    await click(editor(), 'Remove Due date')
    await click(editor(), 'Remove Amount')
    await typeName('Bill')
    await click(editor(), 'Save')
    expect(http.writes).toEqual([
      ['post', '/documenttype/type-invoice', [['name', 'Bill'], ['icon', 'emoji:🧾'], ['metadata_id', '']]],
    ])
  })

  it('shows a taken name at the name field and keeps everything that was entered', async () => {
    http.answers.set('put /documenttype', refusal(400, { type: 'AlreadyExistingDocumentType', message: 'Invoice' }))
    await open('/settings/document-types')
    await click(page(), 'Add document type')
    await typeName('invoice')
    await addField('Payee')
    await click(editor(), 'Save')

    expect(editor()).not.toBeNull()
    expect(nameField().value).toBe('invoice')
    expect(editorFields()).toEqual([['Payee', false]])
    expect(nameField().getAttribute('aria-invalid')).toBe('true')
    const error = document.getElementById(nameField().getAttribute('aria-describedby')!)!
    expect(error.textContent!.trim()).toBe('Another document type already has this name.')
    expect(document.activeElement).toBe(nameField())

    await typeName('Invoice copy')
    expect(nameField().hasAttribute('aria-invalid')).toBe(false)
  })

  it('keeps the input when the save fails otherwise', async () => {
    http.answers.set('put /documenttype', refusal(500, {}))
    await open('/settings/document-types')
    await click(page(), 'Add document type')
    await typeName('Receipt')
    await addField('Amount')
    await click(editor(), 'Save')
    expect(editor()).not.toBeNull()
    expect([nameField().value, editorFields()]).toEqual(['Receipt', [['Amount', false]]])
    expect(document.body.textContent).toContain('Could not save the document type')
  })

  it('asks before an editor with changes is closed, and keeps it on No', async () => {
    await open('/settings/document-types')
    await click(page(), 'Add document type')
    await typeName('Draft')
    await click(editor(), 'Cancel')
    expect(question()).not.toBeNull()
    await click(question(), 'Keep editing')
    expect(editor()).not.toBeNull()
    expect(nameField().value).toBe('Draft')

    await click(editor(), 'Cancel')
    await click(question(), 'Discard and continue')
    expect(editor()).toBeNull()
    expect(http.writes).toEqual([])
  })

  it('closes an editor without changes at once', async () => {
    await open('/settings/document-types')
    await click(page(), 'Edit Invoice')
    await click(editor(), 'Cancel')
    expect(question()).toBeNull()
    expect(editor()).toBeNull()
  })

  it('asks before the page is left with changes in the editor', async () => {
    await open('/settings/document-types')
    await click(page(), 'Add document type')
    await typeName('Draft')
    // The navigation waits for the answer, which this test does not give.
    void router.push('/settings/metadata')
    await flushPromises()
    expect(question()).not.toBeNull()
    expect(router.currentRoute.value.name).toBe('settings-document-types')
  })

  it('deletes a type after the question', async () => {
    http.answers.set('delete /documenttype/type-letter', { status: 'ok' })
    await open('/settings/document-types')
    await click(page(), 'Delete Letter')
    await click(question(), 'Yes')
    expect(http.writes).toEqual([['delete', '/documenttype/type-letter', []]])
  })

  it('saves once, however often Save is asked for while the first save runs', async () => {
    await open('/settings/document-types')
    await click(page(), 'Add document type')
    await typeName('Receipt')
    for (let i = 0; i < 3; i++) {
      nameField().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await flushPromises()
    }
    await click(editor(), 'Save')
    expect(http.writes).toHaveLength(1)
  })

  it('reports a deletion that failed for another reason, and names no number', async () => {
    http.answers.set('delete /documenttype/type-letter', refusal(500, {}))
    await open('/settings/document-types')
    await click(page(), 'Delete Letter')
    await click(question(), 'Yes')
    expect(document.body.textContent).toContain('Could not delete the document type')
    expect(page()!.querySelector('.in-use-message')).toBeNull()
  })

  it.each([
    [1, '"Invoice" was not deleted: 1 document uses it, counting the trash.'],
    [7, '"Invoice" was not deleted: 7 documents use it, counting the trash.'],
  ])('says how many documents use a type that cannot be deleted (%i)', async (count, text) => {
    http.answers.set(
      'delete /documenttype/type-invoice',
      refusal(400, { type: 'DocumentTypeInUse', message: `used by ${count}`, count }),
    )
    await open('/settings/document-types')
    await click(page(), 'Delete Invoice')
    await click(question(), 'Yes')
    expect(page()!.querySelector('.in-use-message')!.textContent!.trim()).toBe(text)
    expect(Array.from(page()!.querySelectorAll('.type-name'), (n) => n.textContent!.trim())).toEqual(['🧾Invoice', 'Letter'])
  })
})

describe('who reaches the page', () => {
  it('sends someone without administration rights to the documents', async () => {
    await open('/settings/document-types', { admin: false })
    expect(router.currentRoute.value.name).toBe('documents')
    expect(page()).toBeNull()
  })

  // Another tab may choose the other shell meanwhile; this document keeps the shell it shows.
  it('stays out of an old shell after another tab chose the new one', async () => {
    await open('/settings', { shell: 'old' })
    localStorage.setItem('teedy-shell', 'new')
    await router.push('/settings/document-types')
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('settings-hub')
    expect(page()).toBeNull()
  })

  it('opens in a new shell after another tab went back to the old one', async () => {
    await open('/settings', { shell: 'new' })
    localStorage.removeItem('teedy-shell')
    await router.push('/settings/document-types')
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('settings-document-types')
    expect(page()).not.toBeNull()
  })

  it('is not there in the old shell, which goes to the settings instead', async () => {
    await open('/settings/document-types', { shell: 'old' })
    expect(router.currentRoute.value.name).toBe('settings-hub')
    expect(page()).toBeNull()
  })
})
