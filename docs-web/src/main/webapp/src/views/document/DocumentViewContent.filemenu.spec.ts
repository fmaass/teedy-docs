import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h, ref, type Ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import PrimeVue from 'primevue/config'
import ConfirmDialog from 'primevue/confirmdialog'
import ConfirmationService from 'primevue/confirmationservice'
import Dialog from 'primevue/dialog'
import Select from 'primevue/select'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import type { DocumentDetail } from '../../api/document'
import { i18n } from '../../i18n'
import { chooseFileAction, fileActions, fileMenuButton, openFileMenu, openedFileMenu } from '../../testing/fileMenu'
import { DocumentKey } from './documentKey'

// The menu on each file, in the two places that show files, with the real wording, dialogs and
// confirmation. Only the server and the PDF canvas are replaced.

const api = vi.hoisted(() => ({
  deleteFile: vi.fn(),
  getFileVersions: vi.fn(),
  moveFile: vi.fn(),
  renameFile: vi.fn(),
  uploadFile: vi.fn(),
  toast: vi.fn(),
}))

vi.mock('../../api/file', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/file')>()),
  deleteFile: api.deleteFile,
  getFileVersions: api.getFileVersions,
  moveFile: api.moveFile,
  renameFile: api.renameFile,
  uploadFile: api.uploadFile,
}))
vi.mock('vue-router', () => ({
  useRoute: () => ({ name: 'document-view-content', params: { id: 'doc-1' }, query: {} }),
  useRouter: () => ({ replace: vi.fn() }),
}))
vi.mock('../../components/PdfViewer.vue', () => ({ __esModule: true, default: { name: 'PdfViewer', render: () => null } }))
vi.mock('primevue/usetoast', () => ({ useToast: () => ({ add: api.toast }) }))

import DocumentViewContent from './DocumentViewContent.vue'

const file = (id: string, name: string | null, mimetype = 'text/plain', version = 0) => ({
  id,
  name,
  mimetype,
  version,
  size: 1,
  create_date: 0,
  creator: 'admin',
})
const FILES = [
  file('pdf', 'report.pdf', 'application/pdf'),
  file('txt', 'notes.txt'),
  file('zip', 'data.zip', 'application/zip'),
]

function makeDoc(overrides: Record<string, unknown> = {}): DocumentDetail {
  return {
    id: 'doc-1',
    title: 'Doc',
    writable: true,
    relations: [],
    metadata: [],
    files: FILES,
    ...overrides,
  } as unknown as DocumentDetail
}

type View = 'grid' | 'list'

async function mountView(view: View, doc = makeDoc()) {
  localStorage.setItem('teedy_file_view_mode:', view)
  const docRef = ref(doc) as Ref<DocumentDetail | undefined>
  const host = defineComponent(() => () => [h(DocumentViewContent), h(ConfirmDialog)])
  const wrapper = mount(host, {
    attachTo: document.body,
    global: {
      plugins: [i18n, PrimeVue, ConfirmationService, [VueQueryPlugin, { queryClient: new QueryClient() }]],
      provide: { [DocumentKey as symbol]: docRef },
      // The real one: menu and dialog move the focus in its hooks.
      stubs: { transition: false },
      directives: { tooltip: {} },
      mocks: { $router: { push: vi.fn() } },
    },
  })
  await flushPromises()
  const places = () => wrapper.findAll(view === 'grid' ? '.file-preview-card' : '.file-data-table tbody tr')
  const at = (name: string) => {
    const place = places().find((p) => p.text().includes(name))
    if (!place) throw new Error(`${name} is not shown`)
    return place.element
  }
  const setFiles = async (files: unknown[]) => {
    docRef.value = { ...docRef.value!, files } as DocumentDetail
    await flushPromises()
  }
  const dialog = (header: string) =>
    wrapper.findAllComponents(Dialog).find((d) => d.props('visible') && d.element && d.props('header')?.includes(header))
  return { wrapper, docRef, at, setFiles, dialog }
}

const label = (el: Element) => el.getAttribute('aria-label')
const buttonIn = (root: ParentNode, text: string) =>
  [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === text || label(b) === text)!
const menuClosed = (place: Element) => vi.waitFor(() => expect(openedFileMenu(place)).toBeNull())
const focused = () => document.activeElement
const press = (target: Element, type: 'keydown' | 'keyup', key: string, init: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent(type, { key, code: key, bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  vi.resetAllMocks()
  api.deleteFile.mockResolvedValue({})
  api.renameFile.mockResolvedValue({})
  api.uploadFile.mockResolvedValue({})
  api.getFileVersions.mockResolvedValue([{ id: 'txt', name: 'notes.txt', version: 0, create_date: 0 }])
})

const VIEWS: View[] = ['grid', 'list']

// Written out on purpose, and never derived from the component: an action that goes missing in both
// views would otherwise go unnoticed.
const READ = ['Version history', 'Copy link to file']
const INVENTORY: [what: string, name: string, doc: Record<string, unknown>, menu: string[]][] = [
  [
    'a PDF',
    'report.pdf',
    {},
    [...READ, 'Edit pages', 'Upload new version', 'Set as cover', 'Move to document…', 'Rename', 'Remove file'],
  ],
  [
    'another file',
    'notes.txt',
    {},
    [...READ, 'Upload new version', 'Set as cover', 'Move to document…', 'Rename', 'Remove file'],
  ],
  [
    'the cover',
    'notes.txt',
    { file_id_cover: 'txt' },
    [...READ, 'Upload new version', 'Remove as cover', 'Move to document…', 'Rename', 'Remove file'],
  ],
  [
    'a file with only the name of a PDF',
    'report.pdf',
    { files: [file('x', 'report.pdf', 'text/plain')] },
    [...READ, 'Upload new version', 'Set as cover', 'Move to document…', 'Rename', 'Remove file'],
  ],
  ['a PDF, read-only', 'report.pdf', { writable: false }, READ],
  ['the cover, read-only', 'notes.txt', { writable: false, file_id_cover: 'txt' }, READ],
  ['the only file', 'notes.txt', { files: [FILES[1]] }, [...READ, 'Upload new version', 'Set as cover', 'Move to document…', 'Rename', 'Remove file']],
]

describe.each(VIEWS)('file menu in the %s', (view) => {
  it.each(INVENTORY)('offers the actions for %s', async (_what, name, doc, expected) => {
    const { at } = await mountView(view, makeDoc(doc))
    const actions = at(name).querySelector('.file-action-menu')!
    expect([...actions.querySelectorAll('button, a')].map(label)).toEqual([
      `Open ${name}`,
      'Download',
      `More actions for ${name}`,
    ])
    expect(fileActions(await openFileMenu(at(name)))).toEqual(expected)
  })

  it('marks the cover without the menu, whatever its type, for a reader too', async () => {
    const files = [...FILES, file('png', 'photo.png', 'image/png')]
    for (const cover of files) {
      for (const writable of [true, false]) {
        const { at, wrapper } = await mountView(view, makeDoc({ files, writable, file_id_cover: cover.id }))
        expect(at(cover.name!).querySelector('.cover-badge')?.textContent?.trim()).toBe('Cover')
        expect(wrapper.findAll('.cover-badge')).toHaveLength(1)
        wrapper.unmount()
      }
    }
  })

  it('names the button after the file, also when the file has no name', async () => {
    const { wrapper } = await mountView(view, makeDoc({ files: [file('x', null)] }))
    const button = wrapper.get('button[data-file-menu]')
    expect(button.attributes()).toMatchObject({
      'aria-label': 'More actions for Untitled file',
      'aria-haspopup': 'menu',
      'aria-expanded': 'false',
    })
    await button.trigger('click')
    await flushPromises()
    expect(button.attributes('aria-expanded')).toBe('true')
  })

  it.each([
    ['the Menu key', { key: 'ContextMenu', code: 'ContextMenu' }],
    ['Shift+F10', { key: 'F10', code: 'F10', shiftKey: true }],
  ])('opens with %s, instead of the menu of the browser', async (_name, init) => {
    const { at } = await mountView(view)
    const button = fileMenuButton(at('notes.txt'))
    button.focus()
    expect(press(button, 'keydown', init.key, init).defaultPrevented).toBe(true)
    await flushPromises()
    expect(openedFileMenu(at('notes.txt'))).not.toBeNull()
    // Windows asks for its menu when the key is released.
    press(document.body, 'keyup', init.key, init)
    const request = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    document.body.dispatchEvent(request)
    expect(request.defaultPrevented).toBe(true)

    await new Promise((resolve) => setTimeout(resolve))
    const later = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    button.dispatchEvent(later)
    expect(later.defaultPrevented, 'a right-click stays with the browser').toBe(false)
  })

  it('keeps the dialog for the pages when the menu closes, and returns from it', async () => {
    const { at, dialog } = await mountView(view)
    await chooseFileAction(at('report.pdf'), 'Edit pages')
    await menuClosed(at('report.pdf'))
    expect(dialog('Edit pages')).toBeTruthy()
    buttonIn(document.querySelector('.pdf-organizer-dialog')!, 'Cancel').click()
    await flushPromises()
    expect(dialog('Edit pages')).toBeFalsy()
    expect(focused()).toBe(fileMenuButton(at('report.pdf')))
  })

  it('uploads the version chosen after the menu has closed, and shows that it is busy', async () => {
    let finish!: () => void
    api.uploadFile.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)))
    const { at } = await mountView(view)
    const input = at('notes.txt').querySelector<HTMLInputElement>('input.upload-version-input')!
    const chooser = vi.spyOn(input, 'click')
    await chooseFileAction(at('notes.txt'), 'Upload new version')
    expect(chooser).toHaveBeenCalledTimes(1)
    await menuClosed(at('notes.txt'))
    expect(at('notes.txt').querySelector('input.upload-version-input')).toBe(input)
    expect(focused()).toBe(fileMenuButton(at('notes.txt')))

    const chosen = new File(['new'], 'notes.txt')
    Object.defineProperty(input, 'files', { value: [chosen] })
    input.dispatchEvent(new Event('change'))
    await flushPromises()
    expect(api.uploadFile.mock.calls).toEqual([['doc-1', chosen, undefined, 'txt']])

    const uploadEntry = (menu: Element) => menu.querySelector('[aria-label="Upload new version"]')!
    expect(fileMenuButton(at('notes.txt')).getAttribute('aria-busy')).toBe('true')
    expect(uploadEntry(await openFileMenu(at('notes.txt'))).getAttribute('aria-disabled')).toBe('true')
    expect(fileMenuButton(at('data.zip')).getAttribute('aria-busy'), 'other files are not busy').toBeNull()
    finish()
    await flushPromises()
    expect(fileMenuButton(at('notes.txt')).getAttribute('aria-busy')).toBeNull()
    expect(uploadEntry(openedFileMenu(at('notes.txt'))!).getAttribute('aria-disabled')).not.toBe('true')
  })

  describe('rename', () => {
    const editor = () => document.querySelector<HTMLInputElement>('input.rename-input, input.grid-rename-input')

    it('goes to the field, and the key that chose the action does not close it', async () => {
      const { at } = await mountView(view)
      const menu = await openFileMenu(at('notes.txt'))
      const list = menu.matches('[role="menu"]') ? menu : menu.querySelector('[role="menu"]')!
      press(list, 'keydown', 'End')
      press(list, 'keydown', 'ArrowUp')
      press(list, 'keydown', 'Enter')
      await flushPromises()
      expect(focused()).toBe(editor())
      expect(editor()!.value).toBe('notes.txt')
      press(focused()!, 'keyup', 'Enter')
      await flushPromises()
      expect(editor(), 'still open').not.toBeNull()

      editor()!.value = 'new.txt'
      editor()!.dispatchEvent(new Event('input'))
      press(editor()!, 'keydown', 'Enter')
      press(editor()!, 'keyup', 'Enter')
      await flushPromises()
      expect(api.renameFile.mock.calls).toEqual([['txt', 'new.txt']])
      expect(focused()).toBe(fileMenuButton(at('notes.txt')))
    })

    it('returns to the button on Escape, but not when the user goes elsewhere', async () => {
      const { at } = await mountView(view)
      await chooseFileAction(at('notes.txt'), 'Rename')
      press(editor()!, 'keyup', 'Escape')
      await flushPromises()
      expect(editor()).toBeNull()
      expect(focused()).toBe(fileMenuButton(at('notes.txt')))

      await chooseFileAction(at('notes.txt'), 'Rename')
      const elsewhere = fileMenuButton(at('data.zip'))
      elsewhere.focus()
      await flushPromises()
      expect(editor()).toBeNull()
      expect(focused()).toBe(elsewhere)
    })
  })

  describe('focus', () => {
    it.each(['Copy link to file', 'Set as cover'])('returns to the button after "%s"', async (action) => {
      const { at } = await mountView(view)
      await chooseFileAction(at('notes.txt'), action)
      await menuClosed(at('notes.txt'))
      expect(focused()).toBe(fileMenuButton(at('notes.txt')))
    })

    it('returns to the button when the menu closes without a choice', async () => {
      const { at } = await mountView(view)
      for (const key of ['Escape', 'Tab']) {
        const menu = await openFileMenu(at('notes.txt'))
        expect(menu.contains(focused())).toBe(true)
        press(focused()!, 'keydown', key)
        expect(focused(), key).toBe(fileMenuButton(at('notes.txt')))
        await menuClosed(at('notes.txt'))
      }
      await openFileMenu(at('notes.txt'))
      document.body.click()
      await menuClosed(at('notes.txt'))
      expect(focused()).toBe(fileMenuButton(at('notes.txt')))
    })

    it.each([
      ['Version history', 'Close'],
      ['Move to document…', 'Cancel'],
      ['Remove file', 'No'],
    ])('goes into the dialog of "%s" and returns after "%s"', async (action, close) => {
      const { at, wrapper } = await mountView(view)
      await chooseFileAction(at('notes.txt'), action)
      const shown = () => document.querySelector('.p-dialog')
      await vi.waitFor(() => expect(shown()?.contains(focused())).toBe(true))
      buttonIn(shown()!, close).click()
      await vi.waitFor(() => expect(shown()).toBeNull())
      expect(focused()).toBe(fileMenuButton(at('notes.txt')))
      expect(api.deleteFile).not.toHaveBeenCalled()
      wrapper.unmount()
    })

    // What a browser does with a key on a focused button: Enter presses it on every keydown, Space when it
    // is released.
    const hold = (key: string, repeat = true) => {
      const target = focused() as HTMLElement
      const event = press(target, 'keydown', key, { repeat })
      if (key === 'Enter' && !event.defaultPrevented && target.matches('button')) target.click()
    }
    const release = (key: string) => {
      const target = focused() as HTMLElement
      if (!press(target, 'keyup', key).defaultPrevented && key === 'Space' && target.matches('button')) target.click()
    }

    async function chooseRemoveWithKey(at: (name: string) => Element, key: string) {
      const menu = await openFileMenu(at('notes.txt'))
      press(menu.querySelector('[role="menu"]')!, 'keydown', 'End')
      press(menu.querySelector('[role="menu"]')!, 'keydown', key)
      await vi.waitFor(() => expect(focused()?.closest('.p-confirmdialog')).toBeTruthy())
    }

    it.each(['Enter', 'Space'])('does not confirm the removal while %s is still held', async (key) => {
      const { at } = await mountView(view)
      await chooseRemoveWithKey(at, key)
      const yes = () => buttonIn(document.querySelector('.p-confirmdialog') ?? document, 'Yes')
      await vi.waitFor(() => expect(focused()).toBe(yes()))
      hold(key)
      hold(key)
      release(key)
      await flushPromises()
      expect(api.deleteFile, 'one press').not.toHaveBeenCalled()
      expect(document.querySelector('.p-confirmdialog')).not.toBeNull()

      await new Promise((resolve) => setTimeout(resolve))
      const second = press(yes(), 'keydown', key)
      expect(second.defaultPrevented, 'the next press counts').toBe(false)
      yes().click()
      await vi.waitFor(() => expect(api.deleteFile.mock.calls).toEqual([['txt']]))
    })

    it('does not confirm the removal when another key is pressed while Enter is held', async () => {
      const { at } = await mountView(view)
      await chooseRemoveWithKey(at, 'Enter')
      hold('Enter')
      expect(press(focused()!, 'keydown', 'ShiftLeft').defaultPrevented).toBe(false)
      hold('Enter')
      expect(press(focused()!, 'keyup', 'ShiftLeft').defaultPrevented).toBe(false)
      hold('Enter')
      release('Enter')
      await flushPromises()
      expect(api.deleteFile).not.toHaveBeenCalled()
      expect(document.querySelector('.p-confirmdialog')).not.toBeNull()
    })

    it.each([
      [
        'the backdrop is clicked',
        () => document.querySelector('.p-dialog-mask')!.dispatchEvent(new Event('pointerdown', { bubbles: true })),
      ],
      ['the window loses the focus and gets it back', () => ['blur', 'focus'].forEach((type) => window.dispatchEvent(new FocusEvent(type)))],
    ])('does not confirm the removal when %s while Enter is held', async (_what, happen) => {
      const { at } = await mountView(view)
      await chooseRemoveWithKey(at, 'Enter')
      happen()
      hold('Enter')
      hold('Enter')
      release('Enter')
      await flushPromises()
      expect(api.deleteFile).not.toHaveBeenCalled()
      expect(document.querySelector('.p-confirmdialog')).not.toBeNull()
    })

    it.each(['Enter', 'Space'])('confirms with one press of %s when its release was never seen', async (key) => {
      const { at } = await mountView(view)
      await chooseRemoveWithKey(at, key)
      window.dispatchEvent(new FocusEvent('blur'))
      window.dispatchEvent(new FocusEvent('focus'))
      hold(key, false)
      release(key)
      await vi.waitFor(() => expect(api.deleteFile.mock.calls).toEqual([['txt']]))
    })

    it('guards the held key while the file goes away, but not after the view has', async () => {
      const { at, setFiles, wrapper } = await mountView(view)
      await chooseRemoveWithKey(at, 'Enter')
      const held = () => press(document.body, 'keydown', 'Enter', { repeat: true }).defaultPrevented
      await setFiles([FILES[0]])
      expect(held(), 'without its menu').toBe(true)
      wrapper.unmount()
      expect(held(), 'without the view').toBe(false)
      expect(press(document.body, 'keyup', 'Enter').defaultPrevented).toBe(false)
    })

    it('stays in the menu while the Enter that opened it is still held', async () => {
      const { at } = await mountView(view)
      const button = fileMenuButton(at('notes.txt'))
      button.focus()
      press(button, 'keydown', 'Enter')
      const menu = await openFileMenu(at('notes.txt'))
      hold('Enter')
      release('Enter')
      await flushPromises()
      expect(menu.contains(focused())).toBe(true)
    })

    it('stays on the button when a rename moves the file to another place', async () => {
      const { at, setFiles, wrapper } = await mountView(view)
      if (view === 'list') await wrapper.get('th.file-col-name').trigger('click')
      else wrapper.findAllComponents(Select).find((s) => s.props('options')?.length === 7)!.vm.$emit('update:modelValue', 'name:asc')
      await flushPromises()
      const order = () => wrapper.findAll('[data-file-menu]').map((b) => b.attributes('data-file-menu'))
      expect(order()).toEqual(['zip', 'txt', 'pdf'])
      await chooseFileAction(at('data.zip'), 'Copy link to file')
      await menuClosed(at('data.zip'))

      const renamed = file('zip', 'zzz.zip', 'application/zip')
      await setFiles([FILES[0], FILES[1], renamed])
      expect(order(), 'moved').toEqual(['txt', 'pdf', 'zip'])
      expect(focused()).toBe(fileMenuButton(at('zzz.zip')))

      // Moved back, but the user is in another field by then.
      const elsewhere = document.body.appendChild(document.createElement('input'))
      elsewhere.focus()
      await setFiles(FILES)
      expect(order()).toEqual(['zip', 'txt', 'pdf'])
      expect(focused()).toBe(elsewhere)
      elsewhere.blur()
      await setFiles([FILES[0], FILES[1], renamed])
      expect(focused(), 'nothing had the focus').toBe(document.body)
      elsewhere.remove()
    })

    async function remove(at: (name: string) => Element, name: string) {
      await chooseFileAction(at(name), 'Remove file')
      await vi.waitFor(() => expect(document.querySelector('.p-confirmdialog')).not.toBeNull())
      buttonIn(document.querySelector('.p-confirmdialog')!, 'Yes').click()
      await vi.waitFor(() => expect(document.querySelector('.p-confirmdialog')).toBeNull())
      expect(api.deleteFile).toHaveBeenCalledTimes(1)
      api.deleteFile.mockClear()
    }

    it('moves on when the file is gone: next, previous, then a control that stays', async () => {
      const { at, setFiles } = await mountView(view)
      await remove(at, 'notes.txt')
      await setFiles([FILES[0], FILES[2]])
      expect(focused(), 'next').toBe(fileMenuButton(at('data.zip')))
      await remove(at, 'data.zip')
      await setFiles([FILES[0]])
      expect(focused(), 'previous').toBe(fileMenuButton(at('report.pdf')))
      await remove(at, 'report.pdf')
      await setFiles([])
      expect(focused()?.matches('.p-fileupload-choose-button'), 'none left').toBe(true)
    })

    it('follows the file to its new version', async () => {
      const { at, setFiles } = await mountView(view)
      await chooseFileAction(at('notes.txt'), 'Upload new version')
      await menuClosed(at('notes.txt'))
      await setFiles([FILES[0], FILES[2], file('txt-2', 'notes.txt', 'text/plain', 1)])
      expect(focused()).toBe(fileMenuButton(at('notes.txt')))
      expect(fileMenuButton(at('notes.txt')).dataset.fileMenu).toBe('txt-2')
    })

    it('finds the button again when the file changed behind its dialog', async () => {
      const { at, setFiles } = await mountView(view)
      await chooseFileAction(at('notes.txt'), 'Version history')
      const shown = () => document.querySelector('.p-dialog')
      await vi.waitFor(() => expect(shown()?.contains(focused())).toBe(true))
      await setFiles([FILES[0], file('txt-2', 'notes.txt', 'text/plain', 1), FILES[2]])
      expect(shown()!.contains(focused()), 'the open dialog keeps it').toBe(true)
      buttonIn(shown()!, 'Close').click()
      await vi.waitFor(() => expect(shown()).toBeNull())
      expect(focused()).toBe(fileMenuButton(at('notes.txt')))
    })

    it('is left alone when the user has gone elsewhere, or to another document', async () => {
      const { at, setFiles, docRef } = await mountView(view)
      await chooseFileAction(at('notes.txt'), 'Copy link to file')
      ;(focused() as HTMLElement).blur()
      await setFiles([FILES[0], FILES[2]])
      expect(focused()).toBe(document.body)

      await chooseFileAction(at('data.zip'), 'Copy link to file')
      docRef.value = makeDoc({ id: 'doc-2', files: [file('other', 'other.txt')] })
      await flushPromises()
      expect(focused()).toBe(document.body)
    })
  })
})

describe('file menu in a filtered list', () => {
  it('goes to the control above the list when no row is left', async () => {
    const { at, setFiles, wrapper } = await mountView('list')
    await wrapper.get('input.file-filter-input').setValue('notes')
    await chooseFileAction(at('notes.txt'), 'Copy link to file')
    await menuClosed(at('notes.txt'))
    await setFiles([FILES[0], FILES[2]])
    expect(focused()).toBe(wrapper.get('.file-view-toggle button[aria-pressed="true"]').element)
  })
})
