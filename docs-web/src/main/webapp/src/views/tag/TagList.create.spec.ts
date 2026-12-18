import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import { createRouter, createMemoryHistory } from 'vue-router'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import PrimeVue from 'primevue/config'
import ToastService from 'primevue/toastservice'
import ConfirmationService from 'primevue/confirmationservice'
import en from '../../locale/en.json'
import type { Tag } from '../../api/tag'
import TagForm from '../../components/TagForm.vue'
import TagIconField from '../../components/TagIconField.vue'

// #306 — "let permissions be set directly in the tag-management CREATE flow" (the reporter,
// off the #288 mockup review). Until now the page could only create a bare tag: name, colour,
// parent. Setting who may see it meant creating it, finding it in the tree, opening it and
// only THEN reaching a permissions section — the round trip the reporter asked to remove.
//
// The fix is parity with the #288 side panel, through the same two shared units: the
// components/TagForm.vue form (permissions section included) and the deferred-grant create
// contract — collect the grants while the tag has no id, then apply them to the id the
// server hands back.

const ICONS = [{ id: 'icon-a', name: 'Warning', mimetype: 'image/png' }]

const TAGS: Tag[] = [
  { id: 'tag-a', name: 'Alpha', color: '#111111', parent: null },
  { id: 'tag-b', name: 'Bravo', color: '#222222', parent: null },
]

const tagApi = vi.hoisted(() => ({
  listTags: vi.fn(),
  createTag: vi.fn(),
  getTagStats: vi.fn(),
  getTagMaintenance: vi.fn(),
  deleteTagSubtree: vi.fn(),
  deleteUnusedTags: vi.fn(),
  // The icon field reads the instance's uploaded set (#287); since #324 it is on the compact
  // row too, so every mount of this page asks for it.
  listTagIcons: vi.fn(),
}))
vi.mock('../../api/tag', () => tagApi)

const aclApi = vi.hoisted(() => ({
  addAcl: vi.fn(),
  deleteAcl: vi.fn(),
  searchAclTargets: vi.fn(),
}))
vi.mock('../../api/acl', () => aclApi)

const toastAdd = vi.hoisted(() => vi.fn())
vi.mock('primevue/usetoast', () => ({ useToast: () => ({ add: toastAdd }) }))
vi.mock('../../composables/useConfirmDanger', () => ({
  useConfirmDanger: () => ({ confirmDanger: vi.fn((o: { accept: () => void }) => o.accept()) }),
}))
vi.mock('../../stores/auth', () => ({ useAuthStore: () => ({ username: 'admin' }) }))

beforeAll(() => {
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
  }
})

import TagList from './TagList.vue'
import { queryKeys } from '../../api/queryKeys'

const router = createRouter({
  history: createMemoryHistory(),
  routes: [
    { path: '/', name: 'home', component: { template: '<div/>' } },
    { path: '/tags', name: 'tags', component: { template: '<div/>' } },
    { path: '/tags/:id', name: 'tag-edit', component: { template: '<div/>' }, props: true },
  ],
})

async function mountList() {
  const i18n = createI18n({ legacy: false, locale: 'en', fallbackLocale: 'en', messages: { en } })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
  router.push('/tags')
  await router.isReady()
  const wrapper = mount(TagList, {
    global: {
      plugins: [i18n, router, PrimeVue, ToastService, ConfirmationService, [VueQueryPlugin, { queryClient }]],
    },
  })
  await flushPromises()
  return { wrapper, invalidate }
}

type Wrapper = Awaited<ReturnType<typeof mountList>>['wrapper']

/** Open the full form — the affordance that carries the permissions section. */
async function openFullForm(wrapper: Wrapper) {
  await wrapper.get('.tag-new-permissions-btn').trigger('click')
  await flushPromises()
}

/** Type a name into whichever field the create card is currently showing. */
async function typeName(wrapper: Wrapper, value: string) {
  const input = wrapper.get('input[placeholder="Tag name"]')
  await input.setValue(value)
  await flushPromises()
}

/** Open one of the icon field's sources ("None", "Emoji", "Icon set") on the visible card. */
async function chooseIconSource(wrapper: Wrapper, label: string) {
  const option = wrapper
    .get('.icon-source-toggle')
    .findAll('[role="radio"], button')
    .filter((o) => o.text() === label)[0]
  await option.trigger('click')
  await flushPromises()
}

async function clickCreate(wrapper: Wrapper) {
  await wrapper.get('.tag-create-btn').trigger('click')
  await flushPromises()
}

const READ_BOB = { perm: 'READ', id: 'u-bob', name: 'bob', type: 'USER' } as const
const WRITE_CAROL = { perm: 'WRITE', id: 'u-carol', name: 'carol', type: 'USER' } as const

beforeEach(() => {
  tagApi.listTags.mockReset().mockResolvedValue({ data: { tags: TAGS } })
  tagApi.createTag.mockReset().mockResolvedValue({ data: { id: 'tag-new' } })
  tagApi.getTagStats.mockReset().mockResolvedValue({ data: { stats: {} } })
  tagApi.getTagMaintenance.mockReset().mockResolvedValue({ data: { tags: [] } })
  tagApi.deleteTagSubtree.mockReset()
  tagApi.deleteUnusedTags.mockReset()
  tagApi.listTagIcons.mockReset().mockResolvedValue({ data: { icons: ICONS } })
  aclApi.addAcl.mockReset().mockResolvedValue({})
  aclApi.searchAclTargets.mockReset().mockResolvedValue({ data: { users: [], groups: [] } })
  toastAdd.mockReset()
})

describe('TagList — reaching the permissions section while creating (#306)', () => {
  it('starts on the compact create row, with no form and no permissions section', async () => {
    // The page's resting state is deliberately unchanged: the compact row is the seeding
    // path of six e2e specs and the surface #86's German button-geometry gate measures.
    const { wrapper } = await mountList()
    expect(wrapper.findComponent(TagForm).exists()).toBe(false)
    expect(wrapper.findAll('.create-row')).toHaveLength(2)
    expect(wrapper.find('.tag-new-permissions-btn').exists(), 'the way in is offered').toBe(true)
  })

  it('opens the SHARED tag form, permissions section and all', async () => {
    const { wrapper } = await mountList()
    await openFullForm(wrapper)

    const form = wrapper.findComponent(TagForm)
    expect(form.exists(), 'the same component the #288 panel and the edit page host').toBe(true)
    expect(wrapper.find('.acl-editor').exists(), 'the permissions section is rendered').toBe(true)
    // The tag does not exist yet, so the editor must COLLECT grants rather than send them.
    expect(form.props('acl').deferred).toBe(true)
    expect(form.props('acl').writable).toBe(true)
  })

  it('shows the creator\'s own owner grant, locked, because the server will create it', async () => {
    const { wrapper } = await mountList()
    await openFullForm(wrapper)
    const rows = wrapper.findAll('.acl-row')
    expect(rows).toHaveLength(1)
    expect(rows[0].text()).toContain('admin')
    expect(rows[0].find('.acl-immutable').exists(), 'not the user\'s to drop').toBe(true)
  })

  it('carries the name already typed into the compact row over to the full form', async () => {
    const { wrapper } = await mountList()
    await typeName(wrapper, 'Insurance 2026')
    await openFullForm(wrapper)
    expect(wrapper.findComponent(TagForm).props('name')).toBe('Insurance 2026')
  })

  it('offers every tag as a parent, defaulting to root level', async () => {
    const { wrapper } = await mountList()
    await openFullForm(wrapper)
    const form = wrapper.findComponent(TagForm)
    expect(form.props('parent')).toBeNull()
    expect(form.props('parentOptions')).toEqual([
      { label: '(none — root level)', value: null },
      { label: 'Alpha', value: 'tag-a' },
      { label: 'Bravo', value: 'tag-b' },
    ])
  })
})

describe('TagList — creating a tag with its permissions (#306)', () => {
  it('applies the collected grants to the created tag, in order, only once it exists', async () => {
    const order: string[] = []
    tagApi.createTag.mockImplementation(async () => {
      order.push('create')
      return { data: { id: 'tag-new' } }
    })
    aclApi.addAcl.mockImplementation(async (_id: string, _perm: string, name: string) => {
      order.push(`grant:${name}`)
      return {}
    })

    const { wrapper } = await mountList()
    await openFullForm(wrapper)
    await typeName(wrapper, 'Insurance 2026')
    const form = wrapper.findComponent(TagForm)
    form.vm.$emit('acl-add', READ_BOB)
    form.vm.$emit('acl-add', WRITE_CAROL)
    await flushPromises()
    // Both grants are visible beside the owner row before anything is saved.
    expect(wrapper.findAll('.acl-row')).toHaveLength(3)

    await clickCreate(wrapper)

    expect(tagApi.createTag).toHaveBeenCalledWith('Insurance 2026', '#2aabd2', undefined, null)
    // The tag has to exist before a grant has anywhere to land, and the grants are applied
    // in the order they were collected.
    expect(order).toEqual(['create', 'grant:bob', 'grant:carol'])
    expect(aclApi.addAcl).toHaveBeenNthCalledWith(1, 'tag-new', 'READ', 'bob', 'USER')
    expect(aclApi.addAcl).toHaveBeenNthCalledWith(2, 'tag-new', 'WRITE', 'carol', 'USER')
    // The owner row is the SERVER's to create; re-granting it would be a wasted round trip.
    expect(aclApi.addAcl).toHaveBeenCalledTimes(2)
  })

  it('drops a collected grant again when it is removed before saving', async () => {
    const { wrapper } = await mountList()
    await openFullForm(wrapper)
    await typeName(wrapper, 'Insurance 2026')
    const form = wrapper.findComponent(TagForm)
    form.vm.$emit('acl-add', READ_BOB)
    await flushPromises()
    form.vm.$emit('acl-remove', READ_BOB)
    await flushPromises()

    await clickCreate(wrapper)
    expect(aclApi.addAcl).not.toHaveBeenCalled()
  })

  it('sends the chosen parent and colour with the tag', async () => {
    const { wrapper } = await mountList()
    await openFullForm(wrapper)
    await typeName(wrapper, 'Insurance 2026')
    const form = wrapper.findComponent(TagForm)
    form.vm.$emit('update:parent', 'tag-a')
    form.vm.$emit('update:color', 'ff8800')
    await flushPromises()

    await clickCreate(wrapper)
    expect(tagApi.createTag).toHaveBeenCalledWith('Insurance 2026', '#ff8800', 'tag-a', null)
  })

  it('refreshes the tree and clears the draft once the tag and its grants are in', async () => {
    const { wrapper, invalidate } = await mountList()
    await openFullForm(wrapper)
    await typeName(wrapper, 'Insurance 2026')
    wrapper.findComponent(TagForm).vm.$emit('acl-add', READ_BOB)
    await flushPromises()

    await clickCreate(wrapper)

    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['tags'] })
    expect(toastAdd).toHaveBeenCalledWith(
      expect.objectContaining({ severity: 'success', summary: 'Tag created' }),
    )
    // The applied grant belongs to the tag that now exists — it must not follow the next one.
    expect(wrapper.get('input[placeholder="Tag name"]').element).toHaveProperty('value', '')
    expect(wrapper.findAll('.acl-row'), 'only the owner row is left').toHaveLength(1)
  })

  it('reports a grant the server refused without pretending the tag failed', async () => {
    // The tag exists at that point — it is not rolled back, and the permissions can be
    // finished on the tag's own page.
    aclApi.addAcl.mockRejectedValue(new Error('nope'))
    const { wrapper } = await mountList()
    await openFullForm(wrapper)
    await typeName(wrapper, 'Insurance 2026')
    wrapper.findComponent(TagForm).vm.$emit('acl-add', READ_BOB)
    await flushPromises()

    await clickCreate(wrapper)

    expect(tagApi.createTag).toHaveBeenCalledTimes(1)
    expect(toastAdd).toHaveBeenCalledWith(
      expect.objectContaining({ severity: 'error', summary: 'Failed to add permission' }),
    )
  })
})

describe('TagList — a create the server refuses (#306)', () => {
  it('quotes the server\'s own reason in the card and keeps the draft', async () => {
    // The tag endpoints answer with a named client error (IllegalTagName, ValidationError,
    // ParentNotFound, and the duplicate-name case). Quoting it beside the field is the
    // difference between "fix the name" and "try again".
    tagApi.createTag.mockRejectedValue({
      response: { data: { message: 'Spaces, colons and asterisks are not allowed in tag name' } },
    })
    const { wrapper } = await mountList()
    await openFullForm(wrapper)
    await typeName(wrapper, 'bad name')
    wrapper.findComponent(TagForm).vm.$emit('acl-add', READ_BOB)
    await flushPromises()

    await clickCreate(wrapper)

    const error = wrapper.find('.tag-new-error')
    expect(error.exists(), 'the failure is surfaced where the user is looking').toBe(true)
    expect(error.text()).toContain('asterisks are not allowed')
    // Nothing is thrown away: the name and the collected grant are still there to retry with.
    expect(wrapper.findComponent(TagForm).props('name')).toBe('bad name')
    expect(wrapper.findAll('.acl-row')).toHaveLength(2)
    expect(aclApi.addAcl).not.toHaveBeenCalled()
  })

  it('falls back to a plain failure message when the server names no reason', async () => {
    tagApi.createTag.mockRejectedValue(new Error('network'))
    const { wrapper } = await mountList()
    await openFullForm(wrapper)
    await typeName(wrapper, 'Insurance 2026')
    await clickCreate(wrapper)
    expect(wrapper.get('.tag-new-error').text()).toContain('Failed to create tag')
  })

  it('clears the failure once the next attempt succeeds', async () => {
    tagApi.createTag.mockRejectedValueOnce(new Error('network'))
    const { wrapper } = await mountList()
    await openFullForm(wrapper)
    await typeName(wrapper, 'Insurance 2026')
    await clickCreate(wrapper)
    expect(wrapper.find('.tag-new-error').exists()).toBe(true)

    await clickCreate(wrapper)
    expect(wrapper.find('.tag-new-error').exists()).toBe(false)
  })
})

// A create is not instantaneous, and every field the card holds is a ref the user can still
// reach while `createTag` is in flight. Two guarantees, the same pair the #288 panel makes:
// the draft cannot be discarded out from under a running request, and the request that IS
// running carries the draft it started with rather than whatever the refs say when each
// `await` resumes.
describe('TagList — a create already in flight (#306)', () => {
  function deferred<T>() {
    let resolve!: (value: T) => void
    const promise = new Promise<T>((r) => {
      resolve = r
    })
    return { promise, resolve }
  }

  it('refuses to discard the draft while the tag is being created', async () => {
    const pending = deferred<{ data: { id: string } }>()
    tagApi.createTag.mockReturnValue(pending.promise)
    const { wrapper } = await mountList()
    await openFullForm(wrapper)
    await typeName(wrapper, 'Insurance 2026')

    await clickCreate(wrapper)
    const cancel = wrapper.get('.tag-create-cancel-btn')
    expect((cancel.element as HTMLButtonElement).disabled, 'Cancel is withdrawn').toBe(true)

    // And a cancel arriving anyway is refused rather than resetting the running draft.
    await cancel.trigger('click')
    await flushPromises()
    expect(wrapper.findComponent(TagForm).exists(), 'the form stays open').toBe(true)
    expect(wrapper.findComponent(TagForm).props('name')).toBe('Insurance 2026')

    pending.resolve({ data: { id: 'tag-new' } })
    await flushPromises()
    expect(toastAdd).toHaveBeenCalledWith(expect.objectContaining({ summary: 'Tag created' }))
  })

  it('will not start a second tag while the first create is still running', async () => {
    // Driven through the name field's Enter, not the button: the button is `loading` for the
    // duration and would refuse the second press by itself, which would prove nothing about
    // the guard. Enter reaches the handler either way.
    const pending = deferred<{ data: { id: string } }>()
    tagApi.createTag.mockReturnValue(pending.promise)
    const { wrapper } = await mountList()
    const input = wrapper.get('input[placeholder="Tag name"]')
    await input.setValue('Insurance 2026')

    await input.trigger('keydown.enter')
    await flushPromises()
    await input.trigger('keydown.enter')
    await flushPromises()

    expect(tagApi.createTag, 'one press, one tag').toHaveBeenCalledTimes(1)

    pending.resolve({ data: { id: 'tag-new' } })
    await flushPromises()
    expect(toastAdd).toHaveBeenCalledTimes(1)
  })

  it('carries the grants it started with, not the ones added while it ran', async () => {
    const pending = deferred<{ data: { id: string } }>()
    tagApi.createTag.mockReturnValue(pending.promise)
    const { wrapper } = await mountList()
    await openFullForm(wrapper)
    await typeName(wrapper, 'Insurance 2026')
    const form = wrapper.findComponent(TagForm)
    form.vm.$emit('acl-add', READ_BOB)
    await flushPromises()

    await clickCreate(wrapper)

    // The user keeps editing a card whose create has not come back yet.
    form.vm.$emit('acl-add', WRITE_CAROL)
    await flushPromises()

    pending.resolve({ data: { id: 'tag-new' } })
    await flushPromises()

    // Only the grant that was on the draft when Create was pressed reaches that tag.
    expect(aclApi.addAcl).toHaveBeenCalledTimes(1)
    expect(aclApi.addAcl).toHaveBeenCalledWith('tag-new', 'READ', 'bob', 'USER')
  })
})

describe('TagList — the compact create row still works (#306 regression)', () => {
  it('creates a tag without ever opening the full form', async () => {
    const { wrapper, invalidate } = await mountList()
    await typeName(wrapper, 'Quick tag')
    await clickCreate(wrapper)

    expect(tagApi.createTag).toHaveBeenCalledWith('Quick tag', '#2aabd2', undefined, null)
    expect(aclApi.addAcl).not.toHaveBeenCalled()
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['tags'] })
    expect(toastAdd).toHaveBeenCalledWith(
      expect.objectContaining({ severity: 'success', summary: 'Tag created' }),
    )
    expect(wrapper.get('input[placeholder="Tag name"]').element).toHaveProperty('value', '')
  })

  it('sends nothing at all for an empty name', async () => {
    const { wrapper } = await mountList()
    await typeName(wrapper, '   ')
    await clickCreate(wrapper)
    expect(tagApi.createTag).not.toHaveBeenCalled()
  })
})

// #324 — "the icon field only appears after clicking the reveal button labelled Permissions, so
// the icon feature looks missing" (the reporter). The icon was added to the SHARED form (#287)
// without the #306 quick-create row following it, which left the one control the page advertises
// as its create card unable to reach it. The row now hosts the very same field.
describe('TagList — the icon is pickable on the compact create row (#324)', () => {
  const MEDAL = '\u{1F396}\u{FE0F}'

  it('renders the icon field on the resting card, with no reveal touched', async () => {
    const { wrapper } = await mountList()
    expect(wrapper.findComponent(TagForm).exists(), 'still the compact row').toBe(false)
    expect(
      wrapper.findComponent(TagIconField).exists(),
      'the same field the full form hosts, before any reveal',
    ).toBe(true)
  })

  it('sends an emoji chosen on the compact row with the tag', async () => {
    const { wrapper } = await mountList()
    await chooseIconSource(wrapper, en.ui.tag_icon.emoji)
    await wrapper.get('#tag-new-icon-emoji').setValue(MEDAL)
    await typeName(wrapper, 'Insurance 2026')
    await clickCreate(wrapper)

    expect(wrapper.findComponent(TagForm).exists(), 'the reveal was never opened').toBe(false)
    expect(tagApi.createTag).toHaveBeenCalledWith(
      'Insurance 2026',
      '#2aabd2',
      undefined,
      `emoji:${MEDAL}`,
    )
  })

  it('carries an icon picked on the row into the full form when the reveal is opened after all', async () => {
    const { wrapper } = await mountList()
    await chooseIconSource(wrapper, en.ui.tag_icon.emoji)
    await wrapper.get('#tag-new-icon-emoji').setValue(MEDAL)
    await openFullForm(wrapper)
    expect(wrapper.findComponent(TagForm).props('icon')).toBe(`emoji:${MEDAL}`)
  })

  it('clears the icon with the rest of the draft once the tag is created', async () => {
    const { wrapper } = await mountList()
    await chooseIconSource(wrapper, en.ui.tag_icon.emoji)
    await wrapper.get('#tag-new-icon-emoji').setValue(MEDAL)
    await typeName(wrapper, 'Insurance 2026')
    await clickCreate(wrapper)
    // The icon just applied belongs to the tag that now exists — it must not follow the next one.
    expect(wrapper.find('#tag-new-icon-emoji').exists(), 'the field is back on "None"').toBe(false)
  })
})

// TEEDY-237 review: a freshly created tag has no entry in the maintenance verdict until that
// query refetches, and a tag with no entry reads as not deletable — the new, empty tag could
// not be deleted. The create must stale the verdict as well as the tag list.
describe('TagList — a created tag is deletable at once (TEEDY-237)', () => {
  it('invalidates the tag list and the maintenance verdict after the create', async () => {
    const { wrapper, invalidate } = await mountList()
    await openFullForm(wrapper)
    await typeName(wrapper, 'Fresh empty tag')
    await clickCreate(wrapper)

    expect(tagApi.createTag).toHaveBeenCalled()
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.tags() })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.tagMaintenance() })
  })
})

// #314 — "should be exactly the same function when creating a tag, like editing a tag is
// nowadays" (the reporter). The edit page's parent picker narrows as you type; the create row's
// did not, so on an instance with hundreds of tags the parent had to be found by scrolling.
describe('TagList — the create row\'s parent picker filters as you type (#314)', () => {
  it('narrows the parents to the typed text and creates the tag under the one picked', async () => {
    const { wrapper } = await mountList()
    // The overlay is teleported to <body>, so its filter and options are read from the document.
    await wrapper.get('.create-row .p-select').trigger('click')
    await flushPromises()

    const filterInput = document.querySelector<HTMLInputElement>('.p-select-filter')
    expect(filterInput, 'the create-row parent picker offers a filter field').not.toBeNull()
    filterInput!.value = 'brav'
    filterInput!.dispatchEvent(new Event('input'))
    await flushPromises()

    const options = Array.from(document.querySelectorAll<HTMLElement>('.p-select-option'))
    expect(options.map((o) => o.textContent?.trim())).toEqual(['Bravo'])

    // PrimeVue selects on mousedown (its click handler only stops propagation).
    options[0].dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    await flushPromises()
    await typeName(wrapper, 'Policy 2026')
    await clickCreate(wrapper)

    expect(tagApi.createTag).toHaveBeenCalledWith('Policy 2026', '#2aabd2', 'tag-b', null)
    wrapper.unmount()
  })
})

// #315 — a second tag with the name of one already there was created without a word, and the
// reporter only noticed the duplicate later. The page now SAYS so while the name is typed, and
// never stops the create: two same-named tags under different parents are sometimes wanted.
// The comparison runs over the tag list this page already holds — the tags the user can read —
// so a tag the user cannot see produces no signal at all (the server is never asked about a
// name, which would make this field a lookup tool for tags hidden from the user).
describe('TagList — warning when the typed name is already a visible tag (#315)', () => {
  const FINANCE: Tag = { id: 'tag-fin', name: 'Finance', color: '#333333', parent: null }
  const INVOICE: Tag = { id: 'tag-inv', name: 'Invoice', color: '#444444', parent: 'tag-fin' }
  const VISIBLE: Tag[] = [...TAGS, FINANCE, INVOICE]

  const EXPECTED_ONE =
    'A tag named “invoice” already exists among the tags you can see (Finance › Invoice). ' +
    'Creating it again adds a second, separate tag.'

  beforeEach(() => {
    tagApi.listTags.mockResolvedValue({ data: { tags: VISIBLE } })
  })

  const notice = (wrapper: Wrapper) => wrapper.find('.tag-duplicate-notice')

  it('warns on the compact row with the match\'s path, and Create still creates the tag', async () => {
    const { wrapper } = await mountList()
    await typeName(wrapper, 'invoice ')

    expect(notice(wrapper).exists(), 'the warning is shown').toBe(true)
    expect(notice(wrapper).text()).toBe(EXPECTED_ONE)
    const create = wrapper.get('.tag-create-btn')
    expect(create.attributes('disabled'), 'a warning, never a block').toBeUndefined()

    await clickCreate(wrapper)
    expect(tagApi.createTag).toHaveBeenCalledWith('invoice', '#2aabd2', undefined, null)
  })

  it('still creates on Enter in the name field while the warning shows', async () => {
    const { wrapper } = await mountList()
    await typeName(wrapper, 'Invoice')
    expect(notice(wrapper).exists()).toBe(true)
    await wrapper.get('input[placeholder="Tag name"]').trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(tagApi.createTag).toHaveBeenCalledTimes(1)
  })

  it('is described by the warning region and announces politely, never as an alert', async () => {
    const { wrapper } = await mountList()
    await typeName(wrapper, 'invoice')
    const input = wrapper.get('input[placeholder="Tag name"]')
    const regionId = input.attributes('aria-describedby')
    expect(regionId, 'the name field points at the warning').toBeTruthy()
    const region = wrapper.get(`[id="${regionId}"]`)
    expect(region.attributes('role')).toBe('status')
    expect(region.attributes('aria-live')).toBe('polite')
    expect(region.text()).toBe(EXPECTED_ONE)
    expect(wrapper.find('[role="alert"]').exists(), 'no alert fires on a keystroke').toBe(false)
  })

  it('follows the name as it is typed: it appears on a duplicate and goes when the name moves on', async () => {
    const { wrapper } = await mountList()
    await typeName(wrapper, 'Invoic')
    expect(notice(wrapper).exists()).toBe(false)
    await typeName(wrapper, 'Invoice')
    expect(notice(wrapper).exists()).toBe(true)
    await typeName(wrapper, 'Invoices')
    expect(notice(wrapper).exists()).toBe(false)
  })

  it('shows on the full form under the name field, and Create stays enabled', async () => {
    const { wrapper } = await mountList()
    await openFullForm(wrapper)
    await typeName(wrapper, 'INVOICE')

    const input = wrapper.get('#tag-new-name')
    const regionId = input.attributes('aria-describedby')
    expect(regionId).toBeTruthy()
    expect(wrapper.get(`[id="${regionId}"]`).text()).toBe(
      EXPECTED_ONE.replace('“invoice”', '“INVOICE”'),
    )
    const create = wrapper.get('.tag-create-btn')
    expect(create.attributes('disabled')).toBeUndefined()
    await clickCreate(wrapper)
    expect(tagApi.createTag).toHaveBeenCalledTimes(1)
  })

  it('lists several matches, three paths and then how many more', async () => {
    const extra: Tag[] = [
      { id: 'd1', name: 'dup', color: '#000000', parent: null },
      { id: 'd2', name: 'Dup', color: '#000000', parent: 'tag-fin' },
      { id: 'd3', name: 'DUP', color: '#000000', parent: 'tag-a' },
      { id: 'd4', name: 'dUp', color: '#000000', parent: 'tag-b' },
      { id: 'd5', name: 'duP', color: '#000000', parent: 'tag-inv' },
    ]
    tagApi.listTags.mockResolvedValue({ data: { tags: [...VISIBLE, ...extra] } })
    const { wrapper } = await mountList()
    await typeName(wrapper, 'Dup')
    expect(notice(wrapper).text()).toBe(
      'Several tags named “Dup” already exist among the tags you can see: ' +
        'dup, Finance › Dup, Alpha › DUP, +2 more. Creating it again adds another, separate tag.',
    )
  })

  it('still shows the server\'s refusal of a create, next to the warning', async () => {
    tagApi.createTag.mockRejectedValue({
      response: { data: { message: 'The name is already a synonym of another visible tag' } },
    })
    const { wrapper } = await mountList()
    await typeName(wrapper, 'Invoice')
    await clickCreate(wrapper)
    expect(wrapper.get('.tag-new-error').text()).toBe('The name is already a synonym of another visible tag')
    expect(notice(wrapper).exists(), 'the draft, and its warning, stay as they were').toBe(true)
  })

  it('warns about a tag created a moment ago, once the refreshed list arrives', async () => {
    const { wrapper } = await mountList()
    await typeName(wrapper, 'Zeta')
    expect(notice(wrapper).exists()).toBe(false)
    tagApi.listTags.mockResolvedValue({
      data: { tags: [...VISIBLE, { id: 'tag-zeta', name: 'Zeta', color: '#2aabd2', parent: null }] },
    })
    await clickCreate(wrapper)
    await flushPromises()
    await typeName(wrapper, 'zeta')
    expect(notice(wrapper).exists(), 'the list the warning reads is the live one').toBe(true)
  })

  it('gives NO signal for a tag the user cannot see: the page is identical to a brand-new name', async () => {
    // "Secret" exists on the server but is not in this user's list. What the page renders must
    // not differ from typing a name that exists nowhere, or the field would reveal it.
    const { wrapper: hidden } = await mountList()
    const listCallsBefore = tagApi.listTags.mock.calls.length
    await typeName(hidden, 'Secret')
    const fresh = (await mountList()).wrapper
    await typeName(fresh, 'Zebra42')

    expect(hidden.find('.tag-duplicate-notice').exists()).toBe(false)
    // The typed text itself is the one legitimate difference between the two cards.
    const card = (w: Wrapper, typed: string) =>
      w.findAll('.p-card')[0].html().replaceAll(`value="${typed}"`, 'value="…"')
    expect(card(hidden, 'Secret')).toBe(card(fresh, 'Zebra42'))
    // Nothing is asked of the server about the typed name: only the second mount's own list.
    expect(tagApi.listTags.mock.calls.length).toBe(listCallsBefore + 1)
    expect(tagApi.createTag).not.toHaveBeenCalled()
  })
})
