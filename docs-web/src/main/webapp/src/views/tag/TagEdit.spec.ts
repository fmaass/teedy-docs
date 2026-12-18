import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import { createRouter, createMemoryHistory } from 'vue-router'
import { QueryClient, VueQueryPlugin, onlineManager } from '@tanstack/vue-query'
import PrimeVue from 'primevue/config'
import ToastService from 'primevue/toastservice'
import ConfirmationService from 'primevue/confirmationservice'
import en from '../../locale/en.json'
import { tagCountKeys } from '../../api/queryKeys'
import type { Tag } from '../../api/tag'

// #14: the tag-PARENT Select must support type-to-filter (critical at ~350 tags).

const TAGS: Tag[] = [
  { id: 'a', name: 'Alpha', color: '#111111', parent: null },
  { id: 'b', name: 'Bravo', color: '#222222', parent: null },
  { id: 'c', name: 'Charlie', color: '#333333', parent: null },
]

const tagApiMock = vi.hoisted(() => ({
  listTags: vi.fn(),
  getTag: vi.fn(),
  getTagStats: vi.fn(),
  updateTag: vi.fn(),
  deleteTag: vi.fn(),
  splitSynonym: vi.fn(),
}))
vi.mock('../../api/tag', () => tagApiMock)

// TEEDY-154 captures what the page ASKS before it splits a synonym off, and lets a test drive
// the accept path deterministically — and, just as importantly, assert the call has NOT been
// made before it does. `confirm.require` is the page's own confirm seam (the READ-grant
// disclosure uses it too); the danger-styled wrapper is for destructive actions.
const confirmMock = vi.hoisted(() => ({
  lastOptions: null as null | {
    header: string
    message: string
    accept: () => void | Promise<void>
  },
  require: vi.fn(),
}))
vi.mock('primevue/useconfirm', () => ({
  useConfirm: () => ({
    require: (opts: unknown) => {
      confirmMock.lastOptions = opts as typeof confirmMock.lastOptions
      confirmMock.require(opts)
    },
  }),
}))

const toastAdd = vi.hoisted(() => vi.fn())
vi.mock('primevue/usetoast', () => ({ useToast: () => ({ add: toastAdd }) }))

// #281/#289: TagEdit navigates through the tag-filter store's REPLACE-semantics
// action. The real store drags in the router, more of the tag API surface, and
// Pinia — none of which this component test needs; the contract under test is
// only "the click hands THIS tag's id to showDocumentsForTag, and never to the
// additive chip action". Both actions are mocked so the negative half of that
// contract is observable rather than a silent undefined.
const tagFilterStoreMock = vi.hoisted(() => ({
  selectTag: vi.fn(),
  showDocumentsForTag: vi.fn(),
}))
vi.mock('../../stores/tagFilter', () => ({ useTagFilterStore: () => tagFilterStoreMock }))

beforeAll(() => {
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
  }
  if (typeof window.matchMedia !== 'function') {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      }),
    })
  }
})

import TagEdit from './TagEdit.vue'
import TagForm from '../../components/TagForm.vue'
import { invalidateAfterTagMerge } from '../../utils/tagMergeCache'

const router = createRouter({
  history: createMemoryHistory(),
  routes: [
    { path: '/', name: 'home', component: { template: '<div/>' } },
    { path: '/tags', name: 'tags', component: { template: '<div/>' } },
  ],
})

function freshQueryClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } })
}

async function mountEdit(queryClient: QueryClient = freshQueryClient()) {
  const i18n = createI18n({ legacy: false, locale: 'en', fallbackLocale: 'en', messages: { en } })
  router.push('/')
  await router.isReady()
  const wrapper = mount(TagEdit, {
    props: { id: 'b' },
    global: {
      plugins: [i18n, router, PrimeVue, ToastService, ConfirmationService, [VueQueryPlugin, { queryClient }]],
      // The AclEditor's immutable lock marker carries v-tooltip; register a no-op so the
      // directive resolves in the test (the real app registers it globally in main.ts).
      directives: { tooltip: {} },
    },
  })
  await flushPromises()
  return wrapper
}

describe('TagEdit — parent Select (#14 filter)', () => {
  beforeEach(() => {
    tagApiMock.listTags.mockReset().mockResolvedValue({ data: { tags: TAGS } })
    tagApiMock.getTag.mockReset().mockResolvedValue({
      data: { id: 'b', name: 'Bravo', creator: 'admin', color: '#222222', parent: null, writable: false, acls: [] },
    })
    tagApiMock.getTagStats.mockReset().mockResolvedValue({ data: { stats: {} } })
  })

  it('enables type-to-filter on the parent Select', async () => {
    const wrapper = await mountEdit()
    const select = wrapper.findComponent({ name: 'Select' })
    expect(select.exists()).toBe(true)
    expect(select.props('filter')).toBe(true)
  })
})

// #281: the per-tag document count was fetched but never displayed, and the only
// way from the edit page to the tag's documents was rebuilding the filter by hand.
// The page now shows the count and offers a one-click "view documents" action.
// #289: it must route through showDocumentsForTag (reset, then the sidebar chips'
// canonical selectTag path) — going through the additive selectTag directly ANDed
// this tag onto whatever the previous visit had left selected, landing the user on
// an empty list.
describe('TagEdit — document count and view documents (#281)', () => {
  beforeEach(() => {
    tagApiMock.listTags.mockReset().mockResolvedValue({ data: { tags: TAGS } })
    tagApiMock.getTag.mockReset().mockResolvedValue({
      data: { id: 'b', name: 'Bravo', creator: 'admin', color: '#222222', parent: null, writable: false, acls: [] },
    })
    tagApiMock.getTagStats.mockReset().mockResolvedValue({ data: { stats: { b: 4 } } })
    tagFilterStoreMock.selectTag.mockReset()
    tagFilterStoreMock.showDocumentsForTag.mockReset()
  })

  it('displays the fetched document count', async () => {
    const wrapper = await mountEdit()
    expect(wrapper.find('.tag-doc-count').text()).toBe('Documents with this tag: 4')
  })

  it('routes the view-documents click through the REPLACE-semantics action (#289)', async () => {
    const wrapper = await mountEdit()
    await wrapper.find('button.view-docs-btn').trigger('click')
    expect(tagFilterStoreMock.showDocumentsForTag).toHaveBeenCalledTimes(1)
    expect(tagFilterStoreMock.showDocumentsForTag).toHaveBeenCalledWith('b')
    // The additive chip action must NOT be the one this button reaches.
    expect(tagFilterStoreMock.selectTag).not.toHaveBeenCalled()
  })
})

// #88: the tag permissions editor wires GET /tag/{id}'s ACLs into AclEditor and marks the
// creator's own base grants immutable (the owner's mandatory READ/WRITE, which the backend
// refuses to remove) — so those rows have no remove button while a granted user's row does.
describe('TagEdit — permissions editor (#88)', () => {
  beforeEach(() => {
    tagApiMock.listTags.mockReset().mockResolvedValue({ data: { tags: TAGS } })
    tagApiMock.getTagStats.mockReset().mockResolvedValue({ data: { stats: { b: 4 } } })
    tagApiMock.getTag.mockReset().mockResolvedValue({
      data: {
        id: 'b',
        name: 'Bravo',
        creator: 'admin',
        color: '#222222',
        parent: null,
        writable: true,
        acls: [
          { perm: 'READ', id: 'uadmin', name: 'admin', type: 'USER' },
          { perm: 'WRITE', id: 'uadmin', name: 'admin', type: 'USER' },
          { perm: 'READ', id: 'ubob', name: 'bob', type: 'USER' },
        ],
      },
    })
  })

  it('renders the tag ACLs and marks the owner base grants immutable', async () => {
    const wrapper = await mountEdit()
    const rows = wrapper.findAll('.acl-row')
    expect(rows).toHaveLength(3)

    // The creator ("admin") holds two base grants — both immutable (no remove button, lock marker).
    const adminRows = rows.filter((r) => r.text().includes('admin'))
    expect(adminRows).toHaveLength(2)
    for (const row of adminRows) {
      expect(row.find('button[aria-label="Remove permission"]').exists()).toBe(false)
      expect(row.find('.acl-immutable').exists()).toBe(true)
    }

    // The granted user ("bob") is removable.
    const bobRow = rows.find((r) => r.text().includes('bob'))!
    expect(bobRow.find('button[aria-label="Remove permission"]').exists()).toBe(true)
    expect(bobRow.find('.acl-immutable').exists()).toBe(false)
  })

  // R3: when the creator's account is deleted, a NON-creator can become the sole WRITE holder.
  // Their WRITE row must be immutable (the server's last-write guard would reject the delete)
  // with a reason-specific lock label, while their READ row stays removable.
  it('marks a non-creator sole WRITE holder immutable when the creator is gone', async () => {
    tagApiMock.getTag.mockResolvedValue({
      data: {
        id: 'b',
        name: 'Bravo',
        creator: 'ghost', // deleted creator, no longer present in the ACL list
        color: '#222222',
        parent: null,
        writable: true,
        acls: [
          { perm: 'READ', id: 'ubob', name: 'bob', type: 'USER' },
          { perm: 'WRITE', id: 'ubob', name: 'bob', type: 'USER' },
        ],
      },
    })
    const wrapper = await mountEdit()
    const rows = wrapper.findAll('.acl-row')
    expect(rows).toHaveLength(2)

    const writeRow = rows.find((r) => r.text().includes('Can edit'))!
    const readRow = rows.find((r) => r.text().includes('Can view'))!

    // The sole WRITE holder's row is immutable, with the last-owner label (not the owner label).
    expect(writeRow.find('button[aria-label="Remove permission"]').exists()).toBe(false)
    expect(writeRow.find('.acl-immutable').exists()).toBe(true)
    expect(writeRow.find('.acl-immutable').attributes('aria-label')).toContain('Sole owner')

    // The same user's READ row is still removable (only the last WRITE is protected).
    expect(readRow.find('button[aria-label="Remove permission"]').exists()).toBe(true)
    expect(readRow.find('.acl-immutable').exists()).toBe(false)
  })
})

// The count on this page is not a page-local reading: it is the app-wide tag-stats
// entry, the one every document tag add/remove/bulk edit stales through `tagCountKeys`.
// Held under a page-private key it kept reporting whatever was true when the edit page
// was first opened, so a tag the user had just emptied from the document list still
// disclosed documents in the READ-grant confirmation.
describe('TagEdit — the document count follows a tag-count invalidation', () => {
  beforeEach(() => {
    tagApiMock.listTags.mockReset().mockResolvedValue({ data: { tags: TAGS } })
    tagApiMock.getTag.mockReset().mockResolvedValue({
      data: { id: 'b', name: 'Bravo', creator: 'admin', color: '#222222', parent: null, writable: false, acls: [] },
    })
    tagApiMock.getTagStats.mockReset().mockResolvedValue({ data: { stats: { b: 4 } } })
  })

  it('re-reads the count when a document tag change invalidates tagCountKeys', async () => {
    const queryClient = freshQueryClient()
    const wrapper = await mountEdit(queryClient)
    expect(wrapper.find('.tag-doc-count').text()).toBe('Documents with this tag: 4')

    // A document elsewhere in the session gains this tag: the server now answers 5, and
    // the mutation stales every key in tagCountKeys — the real list, so this test follows
    // the production invalidation set rather than a copy of it.
    tagApiMock.getTagStats.mockResolvedValue({ data: { stats: { b: 5 } } })
    for (const key of tagCountKeys) await queryClient.invalidateQueries({ queryKey: key })
    await flushPromises()

    expect(wrapper.find('.tag-doc-count').text()).toBe('Documents with this tag: 5')
  })
})

// #288 — the form on this page became a SHARED component so the document editor's create-tag
// panel could host the very same one. Everything above this block is the regression proof that
// the page itself did not change; these two assertions pin that the sharing is real (one
// implementation, two hosts) rather than a copy, and that the panel's autofocus did not come
// along with it — this page must not grab the caret on load.
describe('TagEdit — hosts the shared tag form (#288)', () => {
  beforeEach(() => {
    tagApiMock.listTags.mockReset().mockResolvedValue({ data: { tags: TAGS } })
    tagApiMock.getTag.mockReset().mockResolvedValue({
      data: { id: 'b', name: 'Bravo', creator: 'admin', color: '#222222', parent: null, writable: true, acls: [] },
    })
    tagApiMock.getTagStats.mockReset().mockResolvedValue({ data: { stats: {} } })
  })

  it('renders the fields and permissions through TagForm, keeping its own field ids', async () => {
    const wrapper = await mountEdit()
    const form = wrapper.findComponent(TagForm)
    expect(form.exists()).toBe(true)
    expect(form.props('idPrefix')).toBe('tag')
    expect(form.props('flat')).toBeFalsy()
    expect(wrapper.find('input#tag-name').exists()).toBe(true)
    expect(wrapper.find('#tag-parent').exists()).toBe(true)
    // #303 — the hex field is part of the shared form, so it reaches this page through the
    // same `idPrefix` its other fields do, with no host-side wiring of its own.
    expect(wrapper.find('input#tag-color-hex').exists()).toBe(true)
    // The permissions here are the LIVE ones on an existing tag, never the panel's deferred ones.
    expect(form.props('acl')).toMatchObject({ sourceId: 'b' })
    expect(form.props('acl').deferred).toBeFalsy()
  })

  it('does not steal the caret into the name field on load', async () => {
    const wrapper = await mountEdit()
    expect(wrapper.find('input#tag-name').attributes('autofocus')).toBeUndefined()
  })
})

// #280 — this page is the host that MANAGES synonyms: it seeds them from the tag detail, hands
// them to the shared form, and sends the whole list back on save (replace semantics). The other
// two hosts of that form create tags and leave the section off entirely.
describe('TagEdit — synonyms (#280)', () => {
  beforeEach(() => {
    tagApiMock.listTags.mockReset().mockResolvedValue({ data: { tags: TAGS } })
    tagApiMock.getTag.mockReset().mockResolvedValue({
      data: {
        id: 'b',
        name: 'Bravo',
        creator: 'admin',
        color: '#222222',
        parent: null,
        writable: true,
        acls: [],
        synonyms: ['Rechnung'],
      },
    })
    tagApiMock.getTagStats.mockReset().mockResolvedValue({ data: { stats: {} } })
    tagApiMock.updateTag.mockReset().mockResolvedValue({ data: { id: 'b' } })
  })

  it('seeds the form from the tag detail and excludes the tag itself from the in-use hint', async () => {
    const wrapper = await mountEdit()
    const form = wrapper.findComponent(TagForm)

    expect(form.props('synonyms')).toEqual(['Rechnung'])
    expect(form.props('synonymTagId')).toBe('b')
    expect((form.props('synonymTags') as Tag[]).map((tag) => tag.id)).toEqual(['a', 'b', 'c'])
  })

  it('sends the whole synonym list on save', async () => {
    const wrapper = await mountEdit()
    wrapper.findComponent(TagForm).vm.$emit('update:synonyms', ['Rechnung', 'Quittung'])
    await flushPromises()

    await wrapper.findAll('button').find((b) => b.text().includes('Save'))!.trigger('click')
    await flushPromises()

    // The merged signature is (id, name, color, parent, icon, synonyms): #287 put `icon` in
    // front of the synonyms this test is about, and a tag with no icon sends null.
    expect(tagApiMock.updateTag).toHaveBeenCalledWith('b', 'Bravo', '#222222', undefined, null, [
      'Rechnung',
      'Quittung',
    ])
  })

  it('sends an EMPTY list once the last chip is removed, which is what clears them', async () => {
    // Not the same as omitting the field: an absent field leaves the stored synonyms alone, so
    // removing the last chip has to be an explicit empty list or it would silently do nothing.
    const wrapper = await mountEdit()
    wrapper.findComponent(TagForm).vm.$emit('update:synonyms', [])
    await flushPromises()

    await wrapper.findAll('button').find((b) => b.text().includes('Save'))!.trigger('click')
    await flushPromises()

    expect(tagApiMock.updateTag).toHaveBeenCalledWith('b', 'Bravo', '#222222', undefined, null, [])
  })
})

// TEEDY-154 — splitting a synonym off into a tag of its own. Unlike the promote (which is two
// form edits the ordinary Save persists), this is a server call that removes a synonym from one
// tag and creates another, so the page owns it: it asks first, calls, and then refreshes both
// the tag list every input resolves against and the tag it is showing.
describe('TagEdit — splitting a synonym into its own tag (TEEDY-154)', () => {
  beforeEach(() => {
    tagApiMock.listTags.mockReset().mockResolvedValue({ data: { tags: TAGS } })
    tagApiMock.getTag.mockReset().mockResolvedValue({
      data: {
        id: 'b',
        name: 'Bravo',
        creator: 'admin',
        color: '#222222',
        parent: null,
        writable: true,
        acls: [],
        synonyms: ['Rechnung', 'Quittung'],
      },
    })
    tagApiMock.getTagStats.mockReset().mockResolvedValue({ data: { stats: {} } })
    tagApiMock.splitSynonym.mockReset().mockResolvedValue({ data: { id: 'new-tag' } })
    confirmMock.require.mockReset()
    confirmMock.lastOptions = null
    toastAdd.mockReset()
  })

  it('tells the form which synonyms the server actually holds', async () => {
    const wrapper = await mountEdit()
    expect(wrapper.findComponent(TagForm).props('storedSynonyms')).toEqual(['Rechnung', 'Quittung'])
  })

  it('asks first, naming both tags and saying the documents stay', async () => {
    const wrapper = await mountEdit()
    wrapper.findComponent(TagForm).vm.$emit('split-synonym', 'Quittung')
    await flushPromises()

    expect(confirmMock.require).toHaveBeenCalledTimes(1)
    expect(tagApiMock.splitSynonym).not.toHaveBeenCalled()
    const message = confirmMock.lastOptions!.message
    expect(message).toContain('Quittung')
    expect(message).toContain('Bravo')
    expect(message.toLowerCase()).toContain('document')
    expect(message.toLowerCase()).toContain('stay')
  })

  it('splits on accept, drops the word locally and stales the tag list', async () => {
    const queryClient = freshQueryClient()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    const wrapper = await mountEdit(queryClient)
    const detailReads = tagApiMock.getTag.mock.calls.length
    wrapper.findComponent(TagForm).vm.$emit('split-synonym', 'Quittung')
    await flushPromises()

    await confirmMock.lastOptions!.accept()
    await flushPromises()

    expect(tagApiMock.splitSynonym).toHaveBeenCalledWith('b', 'Quittung')
    // The word leaves both lists without a re-read: the page applies the one change it made.
    expect(wrapper.findComponent(TagForm).props('synonyms')).toEqual(['Rechnung'])
    expect(wrapper.findComponent(TagForm).props('storedSynonyms')).toEqual(['Rechnung'])
    expect(tagApiMock.getTag.mock.calls.length).toBe(detailReads)
    // The tag list is STALED rather than refetched — `loadFromCache` re-seeds the form's
    // name/colour/parent/icon from that query, so refetching now would overwrite unsaved edits
    // by the other route.
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['tags'], refetchType: 'none' })
    expect(toastAdd).toHaveBeenCalledWith(
      expect.objectContaining({ severity: 'success' }),
    )
  })

  it('keeps everything the user has typed and not yet saved', async () => {
    // The split is one server call about ONE word. Anything else on the form is unsaved work,
    // and re-reading the tag (or refetching the list the fields are seeded from) would throw it
    // away with nothing on screen to say so.
    const wrapper = await mountEdit()
    const form = wrapper.findComponent(TagForm)
    form.vm.$emit('update:name', 'Bravo renamed but not saved')
    form.vm.$emit('update:color', 'abcdef')
    form.vm.$emit('update:synonyms', ['Rechnung', 'Quittung', 'Faktura'])
    await flushPromises()

    form.vm.$emit('split-synonym', 'Quittung')
    await flushPromises()
    await confirmMock.lastOptions!.accept()
    await flushPromises()

    expect(form.props('name')).toBe('Bravo renamed but not saved')
    expect(form.props('color')).toBe('abcdef')
    // Only the split word is gone; the chip typed a moment ago is still there.
    expect(form.props('synonyms')).toEqual(['Rechnung', 'Faktura'])
  })

  it("reports the server's own refusal rather than a generic failure", async () => {
    // A collision is refused BY NAME ("Quittung is already a synonym of Beleg"), and that
    // sentence is the only thing that says which word is the problem.
    tagApiMock.splitSynonym.mockRejectedValue({
      response: { data: { message: 'The name "Quittung" is already a synonym of the tag "Beleg"' } },
    })
    const wrapper = await mountEdit()
    wrapper.findComponent(TagForm).vm.$emit('split-synonym', 'Quittung')
    await flushPromises()
    await confirmMock.lastOptions!.accept()
    await flushPromises()

    expect(toastAdd).toHaveBeenCalledWith(
      expect.objectContaining({ severity: 'error', detail: expect.stringContaining('Beleg') }),
    )
  })
})

// TEEDY-237: the tree's parent numbers are computed on the server from the hierarchy, so moving
// a tag under another parent, or deleting one, changes the counts of tags this page never edits.
// Every cached count must go stale, the facet answers included.
describe('TagEdit — a move or a delete stales every cached count (TEEDY-237)', () => {
  beforeEach(() => {
    tagApiMock.listTags.mockReset().mockResolvedValue({ data: { tags: TAGS } })
    tagApiMock.getTag.mockReset().mockResolvedValue({
      data: { id: 'b', name: 'Bravo', creator: 'admin', color: '#222222', parent: null, writable: true, acls: [], synonyms: [] },
    })
    tagApiMock.getTagStats.mockReset().mockResolvedValue({ data: { stats: {} } })
    tagApiMock.updateTag.mockReset().mockResolvedValue({ data: { id: 'b' } })
    tagApiMock.deleteTag.mockReset().mockResolvedValue({ data: { status: 'ok' } })
  })

  it('invalidates tagCountKeys after a save that moves the tag', async () => {
    const queryClient = freshQueryClient()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    const wrapper = await mountEdit(queryClient)
    wrapper.findComponent(TagForm).vm.$emit('update:parent', 'a')
    await flushPromises()

    await wrapper.findAll('button').find((b) => b.text().includes('Save'))!.trigger('click')
    await flushPromises()

    // The synonyms were not touched, so the save leaves them to the server (undefined = omitted).
    expect(tagApiMock.updateTag).toHaveBeenCalledWith('b', 'Bravo', '#222222', 'a', null, undefined)
    for (const key of tagCountKeys) expect(invalidate).toHaveBeenCalledWith({ queryKey: key })
  })

  it('invalidates tagCountKeys after the tag is deleted', async () => {
    const queryClient = freshQueryClient()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    const wrapper = await mountEdit(queryClient)
    await wrapper.findAll('button').find((b) => b.text().includes('Delete'))!.trigger('click')
    await flushPromises()

    await confirmMock.lastOptions!.accept()
    await flushPromises()

    expect(tagApiMock.deleteTag).toHaveBeenCalledWith('b')
    for (const key of tagCountKeys) expect(invalidate).toHaveBeenCalledWith({ queryKey: key })
  })
})

// TEEDY-125 review: a merge changes the target's synonyms on the server, and the synonym field of a
// save REPLACES them. A detail cached before the merge can stay on screen while the refetch runs, or
// after it failed — so a save must never send synonyms the user did not touch, and an edit made to
// chips that came from such a read must wait for a fresh one.
describe('TagEdit — after a tag merge (TEEDY-125)', () => {
  const detail = (synonyms: string[]) => ({
    data: { id: 'b', name: 'Bravo', creator: 'admin', color: '#222222', parent: null, writable: true, acls: [], synonyms },
  })

  beforeEach(() => {
    tagApiMock.listTags.mockReset().mockResolvedValue({ data: { tags: TAGS } })
    tagApiMock.getTagStats.mockReset().mockResolvedValue({ data: { stats: {} } })
    tagApiMock.updateTag.mockReset().mockResolvedValue({ data: { id: 'b' } })
  })

  /** Opens the editor once before the merge, so its detail (no synonyms) is cached, then merges. */
  async function warmThenMerge(afterMerge: () => Promise<unknown>, offlineAfterWarm = false) {
    // The app's own default: a cached read stays fresh for 30 s (main.ts).
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } })
    tagApiMock.getTag.mockReset().mockResolvedValue(detail([]))
    const before = await mountEdit(queryClient)
    before.unmount()
    if (offlineAfterWarm) onlineManager.setOnline(false)
    tagApiMock.getTag.mockImplementation(afterMerge)
    invalidateAfterTagMerge(queryClient)
    return mountEdit(queryClient)
  }

  async function saveColourOnly(wrapper: Awaited<ReturnType<typeof mountEdit>>) {
    wrapper.findComponent(TagForm).vm.$emit('update:color', '00ff00')
    await flushPromises()
    await wrapper.findAll('button').find((b) => b.text().includes('Save'))!.trigger('click')
    await flushPromises()
  }

  it('shows the merged synonyms once the refetch lands, and a colour-only save leaves them alone', async () => {
    const wrapper = await warmThenMerge(() => Promise.resolve(detail(['Merged'])))
    expect(wrapper.findComponent(TagForm).props('synonyms')).toEqual(['Merged'])

    await saveColourOnly(wrapper)
    expect(tagApiMock.updateTag).toHaveBeenCalledWith('b', 'Bravo', '#00ff00', undefined, null, undefined)
  })

  it('a colour-only save while the refetch is still running does not send the stale synonyms', async () => {
    let land: (value: unknown) => void = () => {}
    const wrapper = await warmThenMerge(() => new Promise((resolve) => { land = resolve }))
    // PREMISE: the form is showing the stale, pre-merge chips.
    expect(wrapper.findComponent(TagForm).props('synonyms')).toEqual([])

    await saveColourOnly(wrapper)
    expect(tagApiMock.updateTag).toHaveBeenCalledWith('b', 'Bravo', '#00ff00', undefined, null, undefined)
    land(detail(['Merged']))
    await flushPromises()
  })

  it('a colour-only save after the refetch FAILED does not send the stale synonyms', async () => {
    const wrapper = await warmThenMerge(() => Promise.reject(new Error('offline')))
    expect(wrapper.findComponent(TagForm).props('synonyms')).toEqual([])

    await saveColourOnly(wrapper)
    expect(tagApiMock.updateTag).toHaveBeenCalledWith('b', 'Bravo', '#00ff00', undefined, null, undefined)
  })

  it('an edit to stale chips cannot be saved until a fresh detail arrives', async () => {
    const wrapper = await warmThenMerge(() => Promise.reject(new Error('offline')))
    wrapper.findComponent(TagForm).vm.$emit('update:synonyms', ['Typed'])
    await flushPromises()

    const saveButton = wrapper.findAll('button').find((b) => b.text().includes('Save'))!
    expect(saveButton.attributes('disabled')).toBeDefined()
    await saveButton.trigger('click')
    await flushPromises()
    expect(tagApiMock.updateTag).not.toHaveBeenCalled()
  })

  it('an edit to cached chips made offline is not saved ahead of the refetch on reconnect', async () => {
    // Offline, the refetch the merge asked for is paused: neither fetching nor failed, and the
    // chips on screen are the cached pre-merge ones.
    try {
      const wrapper = await warmThenMerge(() => Promise.resolve(detail(['Merged'])), true)
      // PREMISE: the cached pre-merge detail is on screen — `writable` only comes from a detail,
      // so an empty chip list here is the cached one, not the absence of any read.
      const form = wrapper.findComponent(TagForm)
      expect(form.props('acl').writable).toBe(true)
      expect(form.props('name')).toBe('Bravo')
      expect(form.props('synonyms')).toEqual([])
      wrapper.findComponent(TagForm).vm.$emit('update:synonyms', ['Typed'])
      await flushPromises()

      const saveButton = wrapper.findAll('button').find((b) => b.text().includes('Save'))!
      expect(saveButton.attributes('disabled')).toBeDefined()
      await saveButton.trigger('click')
      await flushPromises()

      onlineManager.setOnline(true)
      await flushPromises()
      expect(tagApiMock.updateTag).not.toHaveBeenCalled()
      expect(wrapper.findComponent(TagForm).props('synonyms')).toEqual(['Merged'])
    } finally {
      onlineManager.setOnline(true)
    }
  })

  it('a save queued offline sends what was on screen at the click, not chips edited afterwards', async () => {
    try {
      const wrapper = await warmThenMerge(() => Promise.resolve(detail(['Merged'])), true)
      // PREMISE: the cached pre-merge tag is on screen — name from the list, no synonyms yet.
      expect(wrapper.findComponent(TagForm).props('name')).toBe('Bravo')
      expect(wrapper.findComponent(TagForm).props('synonyms')).toEqual([])

      // Offline the mutation is paused, not sent: it runs on reconnect, ahead of the refetch.
      await saveColourOnly(wrapper)
      expect(tagApiMock.updateTag).not.toHaveBeenCalled()

      wrapper.findComponent(TagForm).vm.$emit('update:synonyms', ['Typed'])
      wrapper.findComponent(TagForm).vm.$emit('update:color', 'ff0000')
      await flushPromises()

      onlineManager.setOnline(true)
      await flushPromises()
      expect(tagApiMock.updateTag).toHaveBeenCalledTimes(1)
      expect(tagApiMock.updateTag).toHaveBeenCalledWith('b', 'Bravo', '#00ff00', undefined, null, undefined)
      expect(wrapper.findComponent(TagForm).props('synonyms')).toEqual(['Merged'])
    } finally {
      onlineManager.setOnline(true)
    }
  })
})

// TEEDY-125 review: a save queued offline runs on reconnect, and by then the page may show another
// tag. Everything that request and its follow-up reads touch must be the tag the user clicked
// Save on — never whichever tag the route points at when the network comes back.
describe('TagEdit — a queued save and navigation (TEEDY-125)', () => {
  type ServerTag = { id: string; name: string; color: string; synonyms: string[] }
  let server: Record<string, ServerTag>

  beforeEach(() => {
    server = {
      a: { id: 'a', name: 'Alpha', color: '#111111', synonyms: ['Asyn'] },
      b: { id: 'b', name: 'Bravo', color: '#222222', synonyms: ['Bsyn'] },
    }
    tagApiMock.listTags.mockReset().mockResolvedValue({ data: { tags: TAGS } })
    tagApiMock.getTagStats.mockReset().mockResolvedValue({ data: { stats: {} } })
    // The detail answers with what the server holds at the moment the request is made.
    tagApiMock.getTag.mockReset().mockImplementation((id: string) =>
      Promise.resolve({
        data: { ...server[id], synonyms: [...server[id].synonyms], creator: 'admin', parent: null, writable: true, acls: [] },
      }),
    )
    tagApiMock.updateTag.mockReset().mockImplementation(
      (id: string, _name: string, color: string, _parent?: string, _icon?: string | null, synonyms?: string[]) => {
        server[id] = { ...server[id], color, synonyms: synonyms ?? server[id].synonyms }
        return Promise.resolve({ data: { id } })
      },
    )
    tagApiMock.deleteTag.mockReset().mockResolvedValue({ data: { status: 'ok' } })
    tagApiMock.splitSynonym.mockReset().mockResolvedValue({ data: { id: 'new-tag' } })
    confirmMock.require.mockReset()
    confirmMock.lastOptions = null
    toastAdd.mockReset()
  })

  it('leaves each tag cached under its own key when the user moves on before reconnect', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } })
    const wrapper = await mountEdit(queryClient)
    try {
      onlineManager.setOnline(false)
      // The merge asks for a refetch of B's detail; offline it is paused, not sent.
      invalidateAfterTagMerge(queryClient)
      await flushPromises()
      wrapper.findComponent(TagForm).vm.$emit('update:color', '00ff00')
      await flushPromises()
      await wrapper.findAll('button').find((b) => b.text().includes('Save'))!.trigger('click')
      await flushPromises()
      expect(tagApiMock.updateTag).not.toHaveBeenCalled()

      await wrapper.setProps({ id: 'a' })
      await flushPromises()

      onlineManager.setOnline(true)
      await flushPromises()

      expect(tagApiMock.updateTag).toHaveBeenCalledTimes(1)
      expect(tagApiMock.updateTag).toHaveBeenCalledWith('b', 'Bravo', '#00ff00', undefined, null, undefined)
      // B's entry holds B, as the server holds it AFTER the save; A's entry holds A.
      expect(queryClient.getQueryData(['tag', 'b'])).toMatchObject({ id: 'b', color: '#00ff00', synonyms: ['Bsyn'] })
      expect(queryClient.getQueryData(['tag', 'a'])).toMatchObject({ id: 'a', synonyms: ['Asyn'] })
      expect(wrapper.findComponent(TagForm).props('synonyms')).toEqual(['Asyn'])
    } finally {
      onlineManager.setOnline(true)
    }
  })

  it('shows what was saved when the user comes back to the tag a queued save wrote', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } })
    const wrapper = await mountEdit(queryClient)
    try {
      onlineManager.setOnline(false)
      wrapper.findComponent(TagForm).vm.$emit('update:synonyms', ['Bsyn', 'Added'])
      await flushPromises()
      await wrapper.findAll('button').find((b) => b.text().includes('Save'))!.trigger('click')
      await flushPromises()
      expect(tagApiMock.updateTag).not.toHaveBeenCalled()
      await wrapper.setProps({ id: 'a' })
      await flushPromises()

      onlineManager.setOnline(true)
      await flushPromises()
      expect(tagApiMock.updateTag).toHaveBeenCalledWith('b', 'Bravo', '#222222', undefined, null, ['Bsyn', 'Added'])

      // Back within the 30 s a read stays fresh: the chips must be the saved ones, not the
      // pre-save read still in the cache.
      await wrapper.setProps({ id: 'b' })
      await flushPromises()
      expect(wrapper.findComponent(TagForm).props('synonyms')).toEqual(['Bsyn', 'Added'])
    } finally {
      onlineManager.setOnline(true)
    }
  })

  it('locks the synonym chips while a save is pending, and unlocks them when it lands', async () => {
    const wrapper = await mountEdit()
    try {
      expect(wrapper.findComponent(TagForm).props('synonymsDisabled')).toBe(false)
      onlineManager.setOnline(false)
      wrapper.findComponent(TagForm).vm.$emit('update:color', '00ff00')
      await flushPromises()
      await wrapper.findAll('button').find((b) => b.text().includes('Save'))!.trigger('click')
      await flushPromises()
      expect(tagApiMock.updateTag).not.toHaveBeenCalled()
      expect(wrapper.findComponent(TagForm).props('synonymsDisabled')).toBe(true)

      onlineManager.setOnline(true)
      await flushPromises()
      expect(tagApiMock.updateTag).toHaveBeenCalledTimes(1)
      expect(wrapper.findComponent(TagForm).props('synonymsDisabled')).toBe(false)
    } finally {
      onlineManager.setOnline(true)
    }
  })

  it('deletes the tag the confirmation was asked for, not the one shown when it is accepted', async () => {
    const wrapper = await mountEdit()
    await wrapper.findAll('button').find((b) => b.text().includes('Delete'))!.trigger('click')
    await flushPromises()
    await wrapper.setProps({ id: 'a' })
    await flushPromises()

    await confirmMock.lastOptions!.accept()
    await flushPromises()
    expect(tagApiMock.deleteTag).toHaveBeenCalledWith('b')
  })

  it("splits off the tag the confirmation was asked for, and leaves the other tag's chips alone", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } })
    const wrapper = await mountEdit(queryClient)
    wrapper.findComponent(TagForm).vm.$emit('split-synonym', 'Bsyn')
    await flushPromises()
    await wrapper.setProps({ id: 'a' })
    await flushPromises()
    expect(wrapper.findComponent(TagForm).props('synonyms')).toEqual(['Asyn'])

    await confirmMock.lastOptions!.accept()
    await flushPromises()
    expect(tagApiMock.splitSynonym).toHaveBeenCalledWith('b', 'Bsyn')
    expect(wrapper.findComponent(TagForm).props('synonyms')).toEqual(['Asyn'])
    expect(toastAdd).toHaveBeenCalledWith(expect.objectContaining({ severity: 'success' }))
    // B's cached read still lists the split word; coming back to B must re-read it.
    expect(queryClient.getQueryState(['tag', 'b'])?.isInvalidated).toBe(true)
  })
})

// TEEDY-125 review: the save's own re-read is what replaces the chips; an edit made before it lands
// would vanish with it, so the lock holds until then — and a failed re-read must not hold it, nor
// turn a save the server accepted into an error.
describe('TagEdit — the chip lock spans the re-read after a save (TEEDY-125)', () => {
  const detail = {
    data: { id: 'b', name: 'Bravo', creator: 'admin', color: '#222222', parent: null, writable: true, acls: [], synonyms: ['Bsyn'] },
  }

  beforeEach(() => {
    tagApiMock.listTags.mockReset().mockResolvedValue({ data: { tags: TAGS } })
    tagApiMock.getTagStats.mockReset().mockResolvedValue({ data: { stats: {} } })
    tagApiMock.getTag.mockReset().mockResolvedValue(detail)
    tagApiMock.updateTag.mockReset().mockResolvedValue({ data: { id: 'b' } })
    toastAdd.mockReset()
  })

  async function saveColour(wrapper: Awaited<ReturnType<typeof mountEdit>>) {
    wrapper.findComponent(TagForm).vm.$emit('update:color', '00ff00')
    await flushPromises()
    await wrapper.findAll('button').find((b) => b.text().includes('Save'))!.trigger('click')
    await flushPromises()
  }

  it('keeps the chips locked until the re-read has landed', async () => {
    const wrapper = await mountEdit()
    let land: (value: unknown) => void = () => {}
    tagApiMock.getTag.mockImplementationOnce(() => new Promise((resolve) => { land = resolve }))

    await saveColour(wrapper)
    expect(tagApiMock.updateTag).toHaveBeenCalledTimes(1)
    expect(tagApiMock.getTag).toHaveBeenCalledTimes(2)
    expect(wrapper.findComponent(TagForm).props('synonymsDisabled')).toBe(true)

    land({ data: { ...detail.data, color: '#00ff00' } })
    await flushPromises()
    expect(wrapper.findComponent(TagForm).props('synonymsDisabled')).toBe(false)
  })

  it('unlocks after a failed re-read, and still reports the save as done', async () => {
    const wrapper = await mountEdit()
    tagApiMock.getTag.mockImplementationOnce(() => Promise.reject(new Error('network')))

    await saveColour(wrapper)
    expect(tagApiMock.getTag).toHaveBeenCalledTimes(2)
    expect(wrapper.findComponent(TagForm).props('synonymsDisabled')).toBe(false)
    expect(toastAdd).toHaveBeenCalledWith(expect.objectContaining({ severity: 'success' }))
    expect(toastAdd).not.toHaveBeenCalledWith(expect.objectContaining({ severity: 'error' }))
  })
})
