import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, h, ref } from 'vue'
import PrimeVue from 'primevue/config'
import { chooseFileAction, fileActions, fileMenuButton, openFileMenu } from '../testing/fileMenu'
import FileActionMenu from './FileActionMenu.vue'
import { useFileMenuEntries } from './fileMenuEntries'

// The actions on one file, shared by the grid and the list: Preview and Download as buttons, the others in
// a menu. Its load-bearing contract: preview, download, version history and copy-link are always
// available (read actions), while the cover action, move, rename and delete are gated on `writable`, and
// an `extra` slot lets callers add writable-only actions. The cover action toggles between "set as cover"
// (when this file is not the cover) and "remove as cover" (when it is).
// t() is stubbed to the key (with the interpolated name appended) so assertions target the
// stable aria-label keys, not copy. getFileUrl/buildFileLink are dependencies, stubbed
// deterministically.
vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (k: string, p?: Record<string, unknown>) => (p ? `${k}:${p.name}` : k),
  }),
}))
vi.mock('../api/file', () => ({
  getFileUrl: (id: string) => `/api/file/${id}/data`,
  buildFileLink: (documentId: string, fileId: string) => `https://app/#/document/view/${documentId}/content?file=${fileId}`,
}))
const toastAdd = vi.fn()
vi.mock('primevue/usetoast', () => ({ useToast: () => ({ add: toastAdd }) }))

const file = { id: 'f1', name: 'report.pdf', mimetype: 'application/pdf' }
const PREVIEW_LABEL = 'ui.file_view.open_file:report.pdf'

function mountMenu(
  writable: boolean,
  slots: Record<string, () => unknown> = {},
  isCover = false,
  target: { id: string; name: string | null; mimetype: string } = file,
) {
  return mount(FileActionMenu, {
    props: { file: target, writable, isCover, documentId: 'doc-7' },
    global: { plugins: [PrimeVue], directives: { tooltip: {} } },
    slots,
  })
}

// A writeText that resolves/rejects on demand, installed on a navigator.clipboard that
// jsdom does not provide at all. `configurable` so each test can replace it — and so the
// "no clipboard API at all" case (an http origin, which is NOT a secure context) can
// delete it again.
function stubClipboard(writeText: ((text: string) => Promise<void>) | null) {
  if (writeText === null) {
    Reflect.deleteProperty(navigator, 'clipboard')
    return
  }
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
    writable: true,
  })
}

const clickCopyLink = (wrapper: ReturnType<typeof mountMenu>) =>
  chooseFileAction(wrapper.element, 'ui.file_view.copy_link')

const menuOf = async (wrapper: ReturnType<typeof mountMenu>) => fileActions(await openFileMenu(wrapper.element))

const directLabels = (wrapper: ReturnType<typeof mountMenu>) =>
  wrapper.findAll('button, a').map((control) => control.attributes('aria-label'))

const MENU_LABEL = 'ui.file_view.more_actions:report.pdf'

describe('FileActionMenu', () => {
  it('shows preview, download and the menu button, whatever the permission', () => {
    expect(directLabels(mountMenu(true))).toEqual([PREVIEW_LABEL, 'download', MENU_LABEL])
    expect(directLabels(mountMenu(false))).toEqual([PREVIEW_LABEL, 'download', MENU_LABEL])
  })

  it('writable, not the cover: the menu has history, copy-link, set-as-cover, move, rename and delete', async () => {
    expect(await menuOf(mountMenu(true))).toEqual([
      'ui.versions.title',
      'ui.file_view.copy_link',
      'ui.set_as_cover',
      'ui.move_file',
      'rename',
      'ui.remove_file',
    ])
  })

  it('writable AND the current cover: offers remove-as-cover instead of set-as-cover', async () => {
    expect(await menuOf(mountMenu(true, {}, true))).toEqual([
      'ui.versions.title',
      'ui.file_view.copy_link',
      'ui.remove_as_cover',
      'ui.move_file',
      'rename',
      'ui.remove_file',
    ])
  })

  it('read-only: the menu has ONLY the read actions — no cover action, no rename, no delete', async () => {
    const read = ['ui.versions.title', 'ui.file_view.copy_link']
    expect(await menuOf(mountMenu(false))).toEqual(read)
    // Even when this file is the cover, a read-only viewer gets no cover mutation.
    expect(await menuOf(mountMenu(false, {}, true))).toEqual(read)
  })

  it('loses the write actions when the document turns read-only while the menu is open', async () => {
    const wrapper = mountMenu(true)
    expect(await menuOf(wrapper)).toContain('rename')
    await wrapper.setProps({ writable: false })
    expect(await menuOf(wrapper)).toEqual(['ui.versions.title', 'ui.file_view.copy_link'])
  })

  it.each([
    ['ui.versions.title', 'versions', false],
    ['ui.set_as_cover', 'setCover', false],
    ['ui.remove_as_cover', 'clearCover', true],
    ['ui.move_file', 'move', false],
    ['rename', 'rename', false],
    ['ui.remove_file', 'delete', false],
  ])('%s emits %s with the file, and nothing else', async (action, event, isCover) => {
    const wrapper = mountMenu(true, {}, isCover)
    await chooseFileAction(wrapper.element, action)
    const own = Object.entries(wrapper.emitted()).filter(([name]) => name !== 'click')
    expect(own).toEqual([[event, [[file]]]])
  })

  // #178 — preview and download are READ actions: they live above the writable gate, so a
  // read-only viewer (and a share recipient's host view) keeps both.
  it('emits preview with the file, in both writable and read-only mode', async () => {
    const writable = mountMenu(true)
    await writable.findAll('button').find((b) => b.attributes('aria-label') === PREVIEW_LABEL)!.trigger('click')
    expect(writable.emitted('preview')?.[0]).toEqual([file])

    const readOnly = mountMenu(false)
    await readOnly.findAll('button').find((b) => b.attributes('aria-label') === PREVIEW_LABEL)!.trigger('click')
    expect(readOnly.emitted('preview')?.[0]).toEqual([file])
  })

  it('offers exactly one Download anchor to the ORIGINAL file, writable or not', () => {
    for (const writable of [true, false]) {
      const wrapper = mountMenu(writable)
      const anchors = wrapper.findAll('a')
      expect(anchors.length).toBe(1)
      const anchor = anchors[0]
      expect(anchor.attributes('href')).toBe('/api/file/f1/data')
      // No size=… variant: Download must serve the original bytes, not a derived raster.
      expect(anchor.attributes('href')).not.toContain('size=')
      expect(anchor.attributes('download')).toBe('report.pdf')
      // The exact label the relaxed e2e invariant keys on: an unlabelled /data link is a defect.
      expect(anchor.attributes('aria-label')).toBe('download')
    }
  })

  it('a null-named file falls back to the untitled label and an empty download filename', () => {
    const unnamed = { id: 'f9', name: null, mimetype: 'application/octet-stream' }
    const wrapper = mountMenu(true, {}, false, unnamed)
    expect(directLabels(wrapper)).toEqual([
      'ui.file_view.open_file:ui.file_view.untitled',
      'download',
      'ui.file_view.more_actions:ui.file_view.untitled',
    ])
    const anchor = wrapper.find('a')
    expect(anchor.attributes('download')).toBe('')
    expect(anchor.attributes('href')).toBe('/api/file/f9/data')
  })

  // #192 — copy link. A READ action: it sits above the writable gate, so a read-only viewer can
  // hand the exact file to a colleague. The recipient's
  // authorization is unchanged (the document's own READ grant) — the link carries no token.
  describe('copy link (#192)', () => {
    beforeEach(() => {
      toastAdd.mockReset()
      stubClipboard(() => Promise.resolve())
    })

    it('writes the buildFileLink URL for THIS document/file pair to the clipboard', async () => {
      const writeText = vi.fn(() => Promise.resolve())
      stubClipboard(writeText)
      await clickCopyLink(mountMenu(true))
      expect(writeText).toHaveBeenCalledTimes(1)
      expect(writeText).toHaveBeenCalledWith('https://app/#/document/view/doc-7/content?file=f1')
    })

    it('toasts success once the clipboard write resolves', async () => {
      await clickCopyLink(mountMenu(true))
      expect(toastAdd).toHaveBeenCalledTimes(1)
      expect(toastAdd.mock.calls[0][0]).toMatchObject({
        severity: 'success',
        summary: 'ui.file_view.link_copied',
      })
    })

    it('toasts an error when the clipboard write rejects (permission denied)', async () => {
      stubClipboard(() => Promise.reject(new Error('denied')))
      await clickCopyLink(mountMenu(false))
      expect(toastAdd).toHaveBeenCalledTimes(1)
      expect(toastAdd.mock.calls[0][0]).toMatchObject({
        severity: 'error',
        summary: 'ui.file_view.link_copy_failed',
      })
    })

    it('toasts an error — never throws — when the browser exposes no clipboard API at all', async () => {
      // An insecure (plain-http, non-localhost) origin has no navigator.clipboard: the
      // property access itself throws, and it must land in the same error toast.
      stubClipboard(null)
      await clickCopyLink(mountMenu(true))
      expect(toastAdd).toHaveBeenCalledTimes(1)
      expect(toastAdd.mock.calls[0][0]).toMatchObject({
        severity: 'error',
        summary: 'ui.file_view.link_copy_failed',
      })
    })
  })

  it('renders the writable-only `extra` slot for callers to mount extra actions (#73/#117)', () => {
    const extra = () => h('button', { class: 'extra-action' }, 'x')
    expect(mountMenu(true, { extra }).find('.extra-action').exists()).toBe(true)
    // Read-only never surfaces caller-injected write actions.
    expect(mountMenu(false, { extra }).find('.extra-action').exists()).toBe(false)
  })

  describe('entries added by the `extra` slot', () => {
    const run = vi.fn()
    const busy = ref(false)
    const Extra = defineComponent({
      setup() {
        useFileMenuEntries(() => [{ label: 'own action', icon: 'pi pi-star', run, busy: busy.value }])
        return () => null
      },
    })
    const extra = () => h(Extra)
    beforeEach(() => {
      run.mockReset()
      busy.value = false
    })

    it('come after copy-link and before the cover action, and only when writable', async () => {
      const wrapper = mountMenu(true, { extra })
      expect((await menuOf(wrapper)).slice(0, 4)).toEqual([
        'ui.versions.title',
        'ui.file_view.copy_link',
        'own action',
        'ui.set_as_cover',
      ])
      await wrapper.setProps({ writable: false })
      expect(await menuOf(wrapper)).toEqual(['ui.versions.title', 'ui.file_view.copy_link'])
    })

    // A dialog remembers what has the focus when it opens, and returns to that.
    it('run when the focus is back on the button', async () => {
      const wrapper = mountMenu(true, { extra })
      document.body.append(wrapper.element)
      let focused: Element | null = null
      run.mockImplementation(() => (focused = document.activeElement))
      const menu = await openFileMenu(wrapper.element)
      menu.querySelector<HTMLElement>('[role="menu"]')!.focus()
      await chooseFileAction(wrapper.element, 'own action')
      expect(focused).toBe(fileMenuButton(wrapper.element))
    })

    it('run once when chosen, and not while they are busy', async () => {
      const wrapper = mountMenu(true, { extra })
      await chooseFileAction(wrapper.element, 'own action')
      expect(run).toHaveBeenCalledTimes(1)
      busy.value = true
      await chooseFileAction(wrapper.element, 'own action')
      expect(run).toHaveBeenCalledTimes(1)
    })
  })
})
