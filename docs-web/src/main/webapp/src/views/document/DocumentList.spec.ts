import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { defineComponent, h, computed, reactive, ref, watch as vueWatch } from 'vue'

// --- Router under mock: assert the dblclick navigation target + history state ---
/**
 * The rendered markup of `el` with every COMMENT NODE removed.
 *
 * Done on the DOM, not with a regex over the HTML string. A `/<!--[\s\S]*?-->/g` replace is
 * shaped exactly like an HTML sanitizer, and CodeQL flags it as one
 * (js/incomplete-multi-character-sanitization, HIGH) because that pattern cannot be applied
 * safely to untrusted input: a single pass leaves `<!--` behind for inputs it does not fully
 * match. Nothing untrusted goes through here, but the fix is to stop writing the shape at all
 * rather than to suppress the alert on a test file.
 *
 * The element is CLONED and walked, so the mounted component is untouched and no HTML string is
 * ever re-parsed (re-parsing is what would silently drop table fragments and make the caller's
 * assertion vacuous).
 */
function markupWithoutComments(el: Element): string {
  const clone = el.cloneNode(true) as Element
  const walker = document.createTreeWalker(clone, NodeFilter.SHOW_COMMENT)
  const comments: Comment[] = []
  while (walker.nextNode()) comments.push(walker.currentNode as Comment)
  for (const comment of comments) comment.remove()
  return clone.outerHTML
}

const routerPush = vi.hoisted(() => vi.fn())
const routerReplace = vi.hoisted(() => vi.fn())
// A hoisted holder for the mutable reactive route. The reactive object itself is
// created inside the (async) vue-router mock factory — where a dynamic import of
// vue is allowed — and stashed on the holder so tests can drive workflow=me
// hydration by reassigning `routeHolder.route.query`. `reactive` lets the
// component's immediate route-query watcher fire on that reassignment, modelling a
// real Back / cold-load navigation.
const routeHolder = vi.hoisted(() => ({ route: { query: {} as Record<string, unknown> } }))
// Total the list query reports. Defaults to 2 (existing tests); the #52 tests raise
// it so the hoisted Paginator (which renders only when totalCount > pageSize) mounts.
const listTotalHolder = vi.hoisted(() => ({ total: 2 }))
vi.mock('vue-router', async () => {
  const { reactive } = await vi.importActual<typeof import('vue')>('vue')
  routeHolder.route = reactive({ query: {} as Record<string, unknown> })
  return {
    // resolve echoes the query into fullPath so a test can assert returnTo carries
    // the active filter (buildFilterQuery output), not just a bare route.
    useRouter: () => ({
      push: routerPush,
      replace: routerReplace,
      resolve: (to: { query?: Record<string, string> }) => ({
        fullPath: '/documents?' + new URLSearchParams(to.query ?? {}).toString(),
      }),
    }),
    useRoute: () => routeHolder.route,
  }
})
// Always read through the holder — the factory swaps `routeHolder.route` for a
// reactive object at mock-init time, so a captured reference would go stale.
const mockRoute = { get query() { return routeHolder.route.query }, set query(v: Record<string, unknown>) { routeHolder.route.query = v } }

// Mutable filter state so a test can switch between "no filters" and "active
// filter" without a second global mock. Read by the tagFilter store mock below.
// `filterQuery` mirrors the real store contract: buildFilterQuery preserves a
// validated workflow=me present in the route query (component-owned key).
// Same holder pattern as the route: the store mock factory swaps `state` for a
// Vue-reactive object so a test mutation of debouncedText propagates through the
// store's `combinedSearch` getter into the component's reactive queryKey — which
// makes the mocked list query REFETCH (see the vue-query mock), so a test can
// assert the params of a genuinely NEW request, not the mount-time one.
const filterHolder = vi.hoisted(() => ({
  state: {
    selectedTags: [] as { id: string; name: string }[],
    debouncedText: '',
    filterQuery: {} as Record<string, string>,
    // A candidate tag not yet on the seeded docs, so the quick-tag menu
    // renders an "add" entry (#50/#71).
    allTags: [{ id: 'tag-ctx', name: 'urgent', color: '#cc0000' }] as { id: string; name: string; color: string; synonyms?: string[] }[],
  },
}))
// Delegating accessor so tests keep the ergonomic `filterState.x = y` writes while
// always hitting the (swapped-in) reactive object.
const filterState = {
  get selectedTags() { return filterHolder.state.selectedTags },
  set selectedTags(v: { id: string; name: string }[]) { filterHolder.state.selectedTags = v },
  get debouncedText() { return filterHolder.state.debouncedText },
  set debouncedText(v: string) { filterHolder.state.debouncedText = v },
  get filterQuery() { return filterHolder.state.filterQuery },
  set filterQuery(v: Record<string, string>) { filterHolder.state.filterQuery = v },
}

vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (k: string) => k }) }))

// --- Document API: two documents in the list, none of the mutation paths exercised ---
function makeDoc(id: string) {
  return {
    id,
    title: `Doc ${id}`,
    description: '',
    create_date: 0,
    update_date: 0,
    language: 'eng',
    file_id: null,
    file_count: 0,
    tags: [],
    shared: false,
  }
}
const doc = makeDoc('doc-42')
const docB = makeDoc('doc-99')
// Reactive holder for the list query's returned documents so a test can model a
// REFETCH: TanStack Query yields a NEW array of NEW objects after an invalidation.
// The #142 tests swap this to prove the quick-tag menu binds to the live list item
// (by id) and not a stale snapshot captured at right-click time.
const listResult = reactive({ docs: [doc, docB] as Array<ReturnType<typeof makeDoc>> })
vi.mock('../../api/document', () => ({
  listDocuments: vi.fn(() => Promise.resolve({ data: { documents: [doc, docB], total: 2 } })),
  getDocument: vi.fn((id: string) => Promise.resolve({ data: makeDoc(id) })),
  updateDocument: vi.fn(),
  deleteDocument: vi.fn(() => Promise.resolve()),
}))

// --- Tag filter store: minimal surface the view reads ---
vi.mock('../../stores/tagFilter', async () => {
  const { reactive } = await vi.importActual<typeof import('vue')>('vue')
  filterHolder.state = reactive(filterHolder.state)
  return {
    useTagFilterStore: () => ({
      // LIVE getter over the reactive state (like the real store's computed):
      // a debouncedText mutation changes the component's queryKey and triggers
      // the mocked query's refetch — required for non-vacuous "params survive a
      // filter change" assertions.
      get combinedSearch() {
        const { selectedTags, debouncedText } = filterHolder.state
        return [...selectedTags.map(tag => `tag:${tag.name}`), debouncedText.trim()].filter(Boolean).join(' ')
      },
      tagMode: 'and',
      selectedTagIds: new Set(),
      get selectedTags() { return filterHolder.state.selectedTags },
      excludedTags: [],
      relatedTags: [],
      get allTags() { return filterHolder.state.allTags },
      tagCounts: { 'tag-ctx': 3 },
      get debouncedText() { return filterHolder.state.debouncedText },
      hasActiveFilters: false,
      searchText: '',
      clearFilters: vi.fn(),
      removeTag: vi.fn(),
      toggleTag: vi.fn(),
      // Mirrors the real store: the canonical serializer preserves a validated
      // workflow=me present in the route query (component-owned key), so returnTo
      // and the syncUrl rewrite never strip it.
      buildFilterQuery: () => ({
        ...filterHolder.state.filterQuery,
        ...(mockRoute.query.workflow === 'me' ? { workflow: 'me' } : {}),
      }),
    }),
  }
})

// Capture the tag mutation spies so the #50 context-menu test can assert the
// gallery right-click round-trips through the SAME add/remove-tag path the table uses.
const addTagSpy = vi.hoisted(() => vi.fn(() => Promise.resolve(null)))
const removeTagSpy = vi.hoisted(() => vi.fn(() => Promise.resolve(null)))
// The parent calls contextMenu.value?.hide() to dismiss the quick-tag menu; the stub
// exposes this spy as its hide() so the #142 close-on-leave test can assert the call.
const menuHideSpy = vi.hoisted(() => vi.fn())
// The parent calls contextMenu.value?.show(event) to raise the quick-tag menu; the
// stub exposes this spy as its show() so the #194 shift-escape test can assert the
// popover is NOT raised when the browser's own context menu must win.
const menuShowSpy = vi.hoisted(() => vi.fn())
// Holds the MouseEvent the table/gallery stubs dispatch for a right-click, so a test
// can assert whether the view called preventDefault() on it (#194).
const contextEvent = vi.hoisted(() => ({ last: null as MouseEvent | null }))
vi.mock('../../composables/useDocumentTags', () => ({
  useDocumentTags: () => ({ addTag: addTagSpy, removeTag: removeTagSpy }),
}))
// Capture the danger-confirm options so a test can drive the accept() callback (the
// real ConfirmDialog would render + await the user's click; here we invoke it directly).
const confirmDangerSpy = vi.hoisted(() => vi.fn())
vi.mock('../../composables/useConfirmDanger', () => ({
  useConfirmDanger: () => ({ confirmDanger: confirmDangerSpy }),
}))
vi.mock('../../composables/useClampedOffset', () => ({ useClampedOffset: vi.fn() }))
const toastAddSpy = vi.hoisted(() => vi.fn())
vi.mock('primevue/usetoast', () => ({ useToast: () => ({ add: toastAddSpy }) }))
// #294: the view raises a plain (non-danger) dialog when a bulk duplicate would blow the
// storage quota. Neither path is exercised here; the mock exists so mounting does not need
// PrimeVue's ConfirmationService, and the auth store does not need a live Pinia.
vi.mock('primevue/useconfirm', () => ({ useConfirm: () => ({ require: vi.fn() }) }))
vi.mock('../../stores/auth', () => ({
  useAuthStore: () => ({ user: { storage_current: 0, storage_quota: 1_000_000_000 } }),
}))

const invalidateQueriesSpy = vi.hoisted(() => vi.fn())
// cancelQueries is awaited in the delete handler, so the spy must resolve.
const cancelQueriesSpy = vi.hoisted(() => vi.fn(() => Promise.resolve()))
const removeQueriesSpy = vi.hoisted(() => vi.fn())
const slideOverErrorHolder = vi.hoisted(() => ({ ref: null as { value: unknown } | null }))

// --- vue-query: return the mocked list synchronously ---
vi.mock('@tanstack/vue-query', () => ({
  useQuery: (opts: {
    queryKey?: { value: unknown }
    enabled?: { value: boolean }
    queryFn?: (context: { signal: AbortSignal }) => unknown
  }) => {
    // The slide-over query carries an `enabled` ref; its queryKey is
    // ['document', id]. Reactively derive the currently-open doc from the key so
    // the rendered slide-over reflects WHICH row won a coalesced debounce.
    if (opts.enabled) {
      const data = computed(() => {
        if (!opts.enabled!.value) return null
        const key = opts.queryKey?.value as [string, string] | undefined
        const id = key?.[1]
        return id ? makeDoc(id) : null
      })
      // A real ref (not an inert { value } literal) so the error watcher reacts when set.
      const error = ref<unknown>(null)
      slideOverErrorHolder.ref = error
      return {
        data,
        isLoading: { value: false },
        isError: { value: false },
        error,
        refetch: vi.fn(),
      }
    }
    // The list query resolves to our documents. Invoke the real queryFn so the
    // listDocuments mock records the ACTUAL params the view sends (proving
    // search[searchworkflow]=me is threaded when the workflow filter is active).
    // Re-run on every reactive queryKey change to mirror TanStack Query's
    // refetch-on-key-change — this is what makes a Back-nav (which flips
    // workflowMe, a queryKey member) re-issue listDocuments with the new params.
    // TanStack hands the queryFn a context carrying the request's AbortSignal, which the
    // view forwards to listDocuments (#290) — so the mock must supply a real one per call.
    const runQueryFn = () => opts.queryFn?.({ signal: new AbortController().signal })
    runQueryFn()
    if (opts.queryKey && 'value' in opts.queryKey) {
      // A new object with the same key values is still the same cached query.
      vueWatch(() => JSON.stringify(opts.queryKey!.value), runQueryFn)
    }
    return {
      // total is read from the holder so the #52 tests can raise it to render the
      // Paginator; documents come from the reactive listResult so the #142 tests can
      // model a refetch (new array of new objects) and prove the menu re-resolves.
      data: computed(() => ({ documents: listResult.docs, total: listTotalHolder.total })),
      // REAL refs, not { value: false } literals. `<script setup>` unwraps a ref in the
      // template but exposes a plain object as-is, so an inert literal is TRUTHY there:
      // `v-if="documents.length || isLoading"` would win on an empty list and the
      // empty/error branches would be unreachable to every test (#308).
      isLoading: ref(false),
      isError: ref(false),
      error: ref(null),
      refetch: vi.fn(),
    }
  },
  useQueryClient: () => ({
    invalidateQueries: invalidateQueriesSpy,
    cancelQueries: cancelQueriesSpy,
    removeQueries: removeQueriesSpy,
  }),
  keepPreviousData: undefined,
}))

// A cancelable right-click, recorded so a test can inspect defaultPrevented (#194).
function rightClick(init: MouseEventInit = {}): MouseEvent {
  const event = new MouseEvent('contextmenu', { cancelable: true, ...init })
  contextEvent.last = event
  return event
}

// --- Stub child components. DocumentTable re-emits row-click / row-dblclick so we
//     can drive both interaction paths from the test without PrimeVue internals. ---
const DocumentTableStub = defineComponent({
  props: ['documents', 'selection', 'sortField', 'sortOrder'],
  emits: ['rowClick', 'rowDblclick', 'rowContextMenu', 'sort', 'update:selection'],
  setup(props, { emit }) {
    return () =>
      h('div', { class: 'doc-table-stub' }, [
        h('button', { class: 'single', onClick: () => emit('rowClick', props.documents[0]) }, 'single'),
        h('button', { class: 'single-b', onClick: () => emit('rowClick', props.documents[1]) }, 'single-b'),
        h('button', { class: 'double', onClick: () => emit('rowDblclick', props.documents[0]) }, 'double'),
        // Right-click a table row → forward a real MouseEvent + doc so the view's
        // onDocContextMenu guard (instanceof MouseEvent) accepts it (#142/#71).
        h('button', { class: 'row-context', onClick: () => emit('rowContextMenu', rightClick(), props.documents[0]) }, 'ctx'),
        // SHIFT+right-click: the browser's escape hatch back to the NATIVE context
        // menu (copy link address / open link in new tab on the title link, #194).
        h('button', { class: 'row-context-shift', onClick: () => emit('rowContextMenu', rightClick({ shiftKey: true }), props.documents[0]) }, 'ctx-shift'),
        // Drive a real multi-selection through the v-model:selection binding so the
        // parent's selectedDocs (and thus the bulk toolbar) reflects it — used by the
        // B2 gallery-clears-selection test.
        h('button', { class: 'select-one', onClick: () => emit('update:selection', [props.documents[0]]) }, 'select'),
        // Render each row title so a test can assert WHICH documents reach the table
        // (used by the #53 client-side quick-filter tests).
        ...props.documents.map((d: { id: string; title: string }) =>
          h('span', { class: 'row-title', 'data-id': d.id }, d.title),
        ),
      ])
  },
})
const passthrough = defineComponent({ setup: () => () => h('div') })

// Gallery stub mirrors the table stub's re-emit contract so a test can drive the
// open paths in gallery mode too, and so a test can assert WHICH mode is rendered.
const DocumentGalleryStub = defineComponent({
  props: ['documents'],
  emits: ['cardClick', 'cardDblclick', 'cardContextMenu'],
  setup(props, { emit }) {
    return () =>
      h('div', { class: 'doc-gallery-stub' }, [
        h('button', { class: 'card-single', onClick: () => emit('cardClick', props.documents[0]) }, 'card'),
        h('button', { class: 'card-double', onClick: () => emit('cardDblclick', props.documents[0]) }, 'card-dbl'),
        // Right-click a gallery card → forward the native event + doc (#50). We pass a
        // real MouseEvent so the view's guard (instanceof MouseEvent) accepts it.
        h(
          'button',
          {
            class: 'card-context',
            onClick: () => emit('cardContextMenu', rightClick(), props.documents[0]),
          },
          'ctx',
        ),
        h(
          'button',
          {
            class: 'card-context-shift',
            onClick: () => emit('cardContextMenu', rightClick({ shiftKey: true }), props.documents[0]),
          },
          'ctx-shift',
        ),
      ])
  },
})

// TagQuickMenu stub (#71): the compact popover that replaced the full-tree
// ContextMenu. It exposes show/hide (the parent drives it via a ref) and mirrors the
// real add/remove contract — an "add" button per assignable (not-yet-assigned) tag,
// and a "remove" button per assigned tag — so a test can invoke either path exactly
// as a real popover click would, and assert both round-trip through addTag/removeTag.
const TagQuickMenuStub = defineComponent({
  props: ['document', 'allTags', 'tagCounts'],
  emits: ['addTag', 'removeTag'],
  setup(props, { expose, emit }) {
    expose({ show: menuShowSpy, hide: menuHideSpy })
    return () => {
      const assignedIds = new Set(
        ((props.document?.tags ?? []) as Array<{ id: string }>).map((tt) => tt.id),
      )
      const assignable = (props.allTags as Array<{ id: string; name: string }>).filter(
        (tt) => !assignedIds.has(tt.id),
      )
      const assigned = (props.document?.tags ?? []) as Array<{ id: string; name: string }>
      // Surface the id of the CURRENTLY-BOUND document so a #142 test can assert the
      // menu tracks the live list item (and is null/closed once it leaves the page).
      return h('div', { class: 'tag-quick-menu-stub', 'data-doc-id': props.document?.id ?? '' }, [
        ...assignable.map((tt) =>
          h(
            'button',
            {
              class: 'tqm-add',
              'data-label': tt.name,
              onClick: () => emit('addTag', tt.id),
            },
            tt.name,
          ),
        ),
        ...assigned.map((tt) =>
          h(
            'button',
            {
              class: 'tqm-remove',
              'data-label': tt.name,
              onClick: () => emit('removeTag', tt.id),
            },
            tt.name,
          ),
        ),
      ])
    }
  },
})

// SelectButton stub: exposes the current model value and lets a test switch modes
// by emitting update:modelValue (the real control's contract).
const SelectButtonStub = defineComponent({
  props: ['modelValue', 'options'],
  emits: ['update:modelValue'],
  setup(props, { emit }) {
    return () =>
      h('div', { class: 'view-toggle-stub', 'data-mode': props.modelValue }, [
        h('button', { class: 'to-gallery', onClick: () => emit('update:modelValue', 'gallery') }, 'gallery'),
        h('button', { class: 'to-list', onClick: () => emit('update:modelValue', 'list') }, 'list'),
      ])
  },
})

// Items-per-page Select stub (#52): exposes the current page size and lets a test
// pick a new size (the real Select's update:modelValue contract). A "bad" button
// emits an out-of-range value so a test can prove the component clamps it.
const PageSizeSelectStub = defineComponent({
  props: ['modelValue', 'options'],
  emits: ['update:modelValue'],
  setup(props, { emit }) {
    return () =>
      h('div', { class: 'per-page-stub', 'data-size': props.modelValue }, [
        h('button', { class: 'size-50', onClick: () => emit('update:modelValue', 50) }, '50'),
        h('button', { class: 'size-10', onClick: () => emit('update:modelValue', 10) }, '10'),
        h('button', { class: 'size-bad', onClick: () => emit('update:modelValue', 9999) }, 'bad'),
      ])
  },
})

// Paginator stub that surfaces its `rows` prop so a test can assert the page size
// drives the paginator, and its `totalRecords`/render presence.
const PaginatorStub = defineComponent({
  props: ['rows', 'first', 'totalRecords'],
  emits: ['page'],
  setup(props, { emit }) {
    return () =>
      h('div', { class: 'paginator-stub', 'data-rows': props.rows, 'data-first': props.first }, [
        // Jump to offset 40 (page 3 at size 20) — the real Paginator emits { first }.
        h('button', { class: 'goto-page3', onClick: () => emit('page', { first: 40 }) }, 'p3'),
      ])
  },
})

import DocumentList from './DocumentList.vue'
import { listDocuments, deleteDocument, updateDocument } from '../../api/document'
const listDocumentsMock = listDocuments as unknown as ReturnType<typeof vi.fn>
const deleteDocumentMock = deleteDocument as unknown as ReturnType<typeof vi.fn>
const updateDocumentMock = updateDocument as unknown as ReturnType<typeof vi.fn>

// InputText stub: a native input that re-emits update:modelValue so a test can drive
// the client-side quick filter (#53) exactly as a user typing would.
const InputTextStub = defineComponent({
  props: ['modelValue'],
  emits: ['update:modelValue'],
  setup(props, { emit }) {
    return () =>
      h('input', {
        class: 'quick-filter-stub',
        value: props.modelValue,
        onInput: (e: Event) => emit('update:modelValue', (e.target as HTMLInputElement).value),
      })
  },
})
// IconField / InputIcon are pure presentational wrappers — render their default slot.
const slotWrapper = defineComponent({ setup: (_p, { slots }) => () => h('div', slots.default?.()) })

// EmptyState stub (#308): surfaces the two props the empty-state gate drives — the
// message and the OPTIONAL action label. The real component renders the action button
// only when `actionLabel` is set, so mirroring that here makes "no CTA" an assertion
// about the rendered affordance rather than about a prop value alone.
const EmptyStateStub = defineComponent({
  props: ['icon', 'message', 'actionLabel'],
  emits: ['action'],
  setup(props, { emit }) {
    return () =>
      h('div', { class: 'empty-state-stub', 'data-message': props.message }, [
        props.actionLabel
          ? h('button', { class: 'empty-action', onClick: () => emit('action') }, props.actionLabel)
          : null,
      ])
  },
})

function mountView() {
  return mount(DocumentList, {
    global: {
      stubs: {
        DocumentTable: DocumentTableStub,
        DocumentGallery: DocumentGalleryStub,
        SelectButton: SelectButtonStub,
        Select: PageSizeSelectStub,
        InputText: InputTextStub,
        IconField: slotWrapper,
        InputIcon: passthrough,
        Paginator: PaginatorStub,
        DocumentSlideOver: {
          props: ['visible', 'document'],
          emits: ['deleteDocument'],
          // Keep the id in its own `.slide-over` node so the existing text assertions stay clean.
          template:
            '<div v-if="visible"><span class="slide-over">{{ document?.id }}</span><button class="slide-delete" @click="$emit(\'deleteDocument\', document?.id)">del</button></div>',
        },
        DocumentSearchBar: passthrough,
        SavedFilters: passthrough,
        TagFilterChips: passthrough,
        // Re-emits the bar's add-tag contract so the view's bulk wiring is covered:
        // the stub used to be an inert div, which let any change to the emit's
        // name/payload ship green (#182).
        BulkActionBar: {
          emits: ['addTag', 'reduceTags'],
          template:
            '<div class="bulk-bar-stub"><button class="bulk-add-tag" @click="$emit(\'addTag\', \'tag-bulk\')">t</button>'
            + '<button class="bulk-reduce" @click="$emit(\'reduceTags\')">r</button></div>',
        },
        // Surfaces the selection the dialog was opened with, so a test can assert the
        // run is scoped to it — and re-emits both of its contracts.
        TagReductionDialog: {
          props: ['documents'],
          emits: ['close', 'reduced'],
          template:
            '<div class="reduction-dialog-stub" :data-ids="documents.map(d => d.id).join(\',\')">'
            + '<button class="reduction-done" @click="$emit(\'reduced\', { status: \'ok\', dryRun: false, count: 2, documents: [], skipped: [] })">go</button>'
            + '<button class="reduction-close" @click="$emit(\'close\')">x</button></div>',
        },
        EmptyState: EmptyStateStub,
        ErrorState: passthrough,
        TagQuickMenu: TagQuickMenuStub,
        ToggleButton: passthrough,
      },
      directives: { tooltip: {} },
    },
  })
}

describe('DocumentList — search order', () => {
  beforeEach(() => {
    mockRoute.query = {}
    filterState.selectedTags = []
    filterState.debouncedText = ''
    listTotalHolder.total = 100
    listDocumentsMock.mockClear()
    localStorage.clear()
  })

  afterEach(() => {
    listTotalHolder.total = 2
  })

  const lastRequest = () => listDocumentsMock.mock.calls.at(-1)![0]

  it('keeps newest first for selected tags with no typed text', async () => {
    filterState.selectedTags = [{ id: 't1', name: 'invoice' }]
    filterState.debouncedText = '   '
    mockRoute.query = { workflow: 'me', favorites: 'me' }
    const wrapper = mountView()
    const table = wrapper.getComponent(DocumentTableStub)
    expect(lastRequest()).toMatchObject({
      search: 'tag:invoice', 'search[searchworkflow]': 'me', favorites: 'me', sort_column: 3, asc: false,
    })
    expect(table.props()).toMatchObject({ sortField: 'create_date', sortOrder: -1 })

    filterState.debouncedText = 'invoice'
    await flushPromises()
    expect(lastRequest().search).toBe('tag:invoice invoice')
    expect(lastRequest().sort_column).toBeUndefined()
    expect(lastRequest().asc).toBeUndefined()
    expect(table.props('sortField')).toBeUndefined()

    filterState.debouncedText = ''
    await flushPromises()
    expect(lastRequest()).toMatchObject({ search: 'tag:invoice', sort_column: 3, asc: false })
    expect(table.props()).toMatchObject({ sortField: 'create_date', sortOrder: -1 })
    wrapper.unmount()
  })

  it('fetches a distinct page when choosing newest first from relevance', async () => {
    filterState.debouncedText = 'invoice'
    const wrapper = mountView()
    const table = wrapper.getComponent(DocumentTableStub)
    expect(lastRequest().sort_column).toBeUndefined()
    expect(lastRequest().asc).toBeUndefined()
    expect(table.props('sortField')).toBeUndefined()

    listDocumentsMock.mockClear()
    table.vm.$emit('sort', { sortField: 'create_date', sortOrder: -1 })
    await flushPromises()
    expect(listDocumentsMock).toHaveBeenCalledTimes(1)
    expect(lastRequest()).toMatchObject({ search: 'invoice', sort_column: 3, asc: false })
    expect(table.props()).toMatchObject({ sortField: 'create_date', sortOrder: -1 })

    table.vm.$emit('sort', {})
    await flushPromises()
    expect(lastRequest().sort_column).toBeUndefined()
    expect(lastRequest().asc).toBeUndefined()
    expect(table.props('sortField')).toBeUndefined()
    wrapper.unmount()
  })

  it('pages by relevance until a header choice, which lasts until leaving the list', async () => {
    filterState.debouncedText = 'invoice'
    const wrapper = mountView()
    const table = wrapper.getComponent(DocumentTableStub)
    await wrapper.get('.goto-page3').trigger('click')
    expect(lastRequest().offset).toBe(40)
    expect(lastRequest().sort_column).toBeUndefined()
    expect(lastRequest().asc).toBeUndefined()

    table.vm.$emit('sort', { sortField: 'title', sortOrder: 1 })
    await flushPromises()
    expect(lastRequest()).toMatchObject({ offset: 0, sort_column: 1, asc: true })
    expect(table.props()).toMatchObject({ sortField: 'title', sortOrder: 1 })
    filterState.debouncedText = ''
    await flushPromises()
    expect(lastRequest().search).toBeUndefined()
    expect(lastRequest()).toMatchObject({ sort_column: 1, asc: true })
    filterState.debouncedText = 'receipt'
    mockRoute.query = { favorites: 'me' }
    await flushPromises()
    await wrapper.get('.goto-page3').trigger('click')
    expect(lastRequest()).toMatchObject({
      search: 'receipt', favorites: 'me', offset: 40, sort_column: 1, asc: true,
    })
    wrapper.unmount()

    const reopened = mountView()
    expect(lastRequest().sort_column).toBeUndefined()
    expect(lastRequest().asc).toBeUndefined()
    reopened.unmount()
  })
})

describe('DocumentList — single vs double click (#25)', () => {
  beforeEach(() => {
    routerPush.mockReset()
    routerReplace.mockReset()
    mockRoute.query = {}
    filterState.selectedTags = []
    filterState.debouncedText = ''
    filterState.filterQuery = {}
    vi.useFakeTimers()
  })

  it('double-click navigates to the full document view route (carrying returnTo state)', async () => {
    const wrapper = mountView()
    await wrapper.find('button.double').trigger('click')
    expect(routerPush).toHaveBeenCalledWith({
      name: 'document-view',
      params: { id: 'doc-42' },
      state: { returnTo: '/documents?', filterLabel: undefined },
    })
    vi.useRealTimers()
  })

  it('double-click carries the ACTIVE filter as returnTo + filterLabel (no context loss)', async () => {
    // An active tag filter + free-text search — the same state openFullView sends.
    filterState.selectedTags = [{ id: 't1', name: 'invoice' }]
    filterState.debouncedText = 'report'
    filterState.filterQuery = { tags: 't1', q: 'report' }
    const wrapper = mountView()
    await wrapper.find('button.double').trigger('click')
    expect(routerPush).toHaveBeenCalledWith({
      name: 'document-view',
      params: { id: 'doc-42' },
      state: {
        returnTo: '/documents?tags=t1&q=report',
        filterLabel: 'invoice · "report"',
      },
    })
    vi.useRealTimers()
  })

  it('a single click (after the debounce window) opens the slide-over', async () => {
    const wrapper = mountView()
    await wrapper.find('button.single').trigger('click')
    // Slide-over must NOT open synchronously — it is debounced.
    expect(wrapper.find('.slide-over').exists()).toBe(false)
    vi.advanceTimersByTime(300)
    await flushPromises()
    expect(wrapper.find('.slide-over').exists()).toBe(true)
    vi.useRealTimers()
  })

  it('a double-click preceded by two single-clicks does NOT leave a stale slide-over open', async () => {
    const wrapper = mountView()
    // Simulate the native sequence: click, click, then dblclick.
    await wrapper.find('button.single').trigger('click')
    await wrapper.find('button.single').trigger('click')
    await wrapper.find('button.double').trigger('click')
    vi.advanceTimersByTime(300)
    await flushPromises()
    // Navigation happened; the pending slide-over was cancelled.
    expect(routerPush).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'document-view', params: { id: 'doc-42' } }),
    )
    expect(wrapper.find('.slide-over').exists()).toBe(false)
    vi.useRealTimers()
  })

  it('the LATEST clicked row wins a coalesced debounce (click A then B → B opens)', async () => {
    const wrapper = mountView()
    // Two single-clicks on DIFFERENT rows within the debounce window.
    await wrapper.find('button.single').trigger('click')     // doc-42
    await wrapper.find('button.single-b').trigger('click')   // doc-99
    vi.advanceTimersByTime(300)
    await flushPromises()
    const slide = wrapper.find('.slide-over')
    expect(slide.exists()).toBe(true)
    // The debounce coalesced to a single open of the LAST-clicked row.
    expect(slide.text()).toBe('doc-99')
    vi.useRealTimers()
  })

  it('a SLOW double-click (full native sequence) neither strands NOR reopens the slide-over', async () => {
    const wrapper = mountView()
    // Full slow-user native sequence:
    // 1. single-click, 250ms elapses → T1 fires → slide-over OPENS (pending=null).
    await wrapper.find('button.single').trigger('click')
    vi.advanceTimersByTime(300)
    await flushPromises()
    expect(wrapper.find('.slide-over').exists()).toBe(true)
    // 2. second single-click while open → schedules a NEW debounce timer T2.
    await wrapper.find('button.single').trigger('click')
    // 3. the browser recognises the double-click → openDocumentFull runs.
    await wrapper.find('button.double').trigger('click')
    // 4. advance past the debounce so any SURVIVING T2 would fire and reopen.
    vi.advanceTimersByTime(300)
    await flushPromises()
    // Invariant: navigation happened, the slide-over closed on navigate, and the
    // cancelled T2 did NOT reopen it over the document view.
    expect(routerPush).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'document-view', params: { id: 'doc-42' } }),
    )
    expect(wrapper.find('.slide-over').exists()).toBe(false)
    vi.useRealTimers()
  })
})

// --- #28: the "Assigned to me" (workflow=me) filter round-trip. workflowMe lives
//     in component state, but the returnTo query + the URL rewrite must carry it,
//     and the documents route must hydrate it on BOTH entry paths (in-app Back via
//     push(returnTo) AND a cold URL load). The listDocuments call must then send
//     search[searchworkflow]=me — the authoritative proof the filter is live. ---
describe('DocumentList — workflow=me returnTo round-trip (#28)', () => {
  beforeEach(() => {
    routerPush.mockReset()
    routerReplace.mockReset()
    mockRoute.query = {}
    filterState.selectedTags = []
    filterState.debouncedText = ''
    filterState.filterQuery = {}
    listDocumentsMock.mockClear()
  })

  it('with workflow=me active, returnTo carries workflow=me (Back restores it)', () => {
    mockRoute.query = { workflow: 'me' }
    filterState.filterQuery = { tags: 't1' }
    const wrapper = mountView()
    // buildDocumentViewState feeds openDocumentFull's returnTo; drive the dblclick.
    return wrapper.find('button.double').trigger('click').then(() => {
      const state = routerPush.mock.calls.at(-1)![0].state as { returnTo: string }
      expect(state.returnTo).toContain('workflow=me')
      expect(state.returnTo).toContain('tags=t1')
    })
  })

  it('a cold URL load of ?workflow=me activates the filter → listDocuments sends search[searchworkflow]=me', () => {
    mockRoute.query = { workflow: 'me' }
    mountView()
    const params = listDocumentsMock.mock.calls.at(-1)![0] as Record<string, unknown>
    expect(params['search[searchworkflow]']).toBe('me')
  })

  it('without the filter, listDocuments omits search[searchworkflow]', () => {
    mockRoute.query = {}
    mountView()
    const params = listDocumentsMock.mock.calls.at(-1)![0] as Record<string, unknown>
    expect(params['search[searchworkflow]']).toBeUndefined()
  })

  it('an in-app Back (route query changes to workflow=me) re-activates the filter', async () => {
    const wrapper = mountView()
    // Cold mount with no workflow: filter off.
    let params = listDocumentsMock.mock.calls.at(-1)![0] as Record<string, unknown>
    expect(params['search[searchworkflow]']).toBeUndefined()
    // Simulate returning to the list with the workflow filter in the URL.
    mockRoute.query = { workflow: 'me' }
    await flushPromises()
    void wrapper
    params = listDocumentsMock.mock.calls.at(-1)![0] as Record<string, unknown>
    expect(params['search[searchworkflow]']).toBe('me')
  })

  it('a free-text/tag change while workflow=me is active does NOT strip it from the NEXT request', async () => {
    mockRoute.query = { workflow: 'me' }
    mountView()
    await flushPromises()
    // Mount-time request: workflow active, no search yet.
    const callsAfterMount = listDocumentsMock.mock.calls.length
    const mountParams = listDocumentsMock.mock.calls.at(-1)![0] as Record<string, unknown>
    expect(mountParams['search[searchworkflow]']).toBe('me')
    expect(mountParams.search).toBeUndefined()

    // Change the filter dimension the store owns; workflow stays in the route.
    // The reactive store state drives the component's queryKey, so this triggers
    // a REAL refetch through the mocked query (see the vue-query mock's
    // key-change watcher) — no manual queryFn poking.
    filterState.debouncedText = 'invoice'
    filterState.filterQuery = { search: 'invoice' }
    await flushPromises()

    // Non-vacuous: a NEW request happened, and it is provably the post-change one
    // (it carries the new search) — a broken component that dropped workflow on a
    // search change fails the last assertion; one that never refetched fails the
    // count assertion.
    expect(listDocumentsMock.mock.calls.length).toBeGreaterThan(callsAfterMount)
    const params = listDocumentsMock.mock.calls.at(-1)![0] as Record<string, unknown>
    expect(params.search).toBe('invoice')
    expect(params['search[searchworkflow]']).toBe('me')
  })

  // --- Canonicalization on entry: only the scalar "me" is a valid workflow value.
  //     Any OTHER present value (unknown scalar, empty, array) must be REWRITTEN
  //     out of the URL on route-entry evaluation — otherwise ?workflow=them (etc.)
  //     sits in the URL indefinitely: the hydration watcher only turns the toggle
  //     off, the toggle watcher early-returns (off == not-'me'), and the store's
  //     rewrite only fires on tag/text/mode changes. ---
  it('cold-loading an UNKNOWN workflow value canonicalizes it out of the URL', async () => {
    mockRoute.query = { workflow: 'them' }
    mountView()
    await flushPromises()
    expect(routerReplace).toHaveBeenCalled()
    const q = routerReplace.mock.calls.at(-1)![0].query as Record<string, string>
    expect(q.workflow).toBeUndefined()
    // And the filter is NOT active.
    const params = listDocumentsMock.mock.calls.at(-1)![0] as Record<string, unknown>
    expect(params['search[searchworkflow]']).toBeUndefined()
  })

  it('canonicalizing an invalid workflow does NOT drop not-yet-hydrated dimensions (cold-load race)', async () => {
    // Cold load of ?tags=t1&workflow=them: the tag store DEFERS tag-ID hydration
    // until the tags request settles, so buildFilterQuery() returns {} at the
    // moment the canonicalizing replace fires. The replace must therefore be
    // SURGICAL — the current route query minus the workflow key — never a rebuild
    // from the (still-empty) serializer, or the valid raw tags=t1 is dropped from
    // the URL before it can hydrate.
    mockRoute.query = { tags: 't1', workflow: 'them' }
    filterState.filterQuery = {} // hydration unresolved: the serializer has nothing yet
    mountView()
    await flushPromises()
    expect(routerReplace).toHaveBeenCalled()
    const q = routerReplace.mock.calls.at(-1)![0].query as Record<string, string>
    expect(q.workflow).toBeUndefined()
    expect(q.tags).toBe('t1') // raw, not-yet-hydrated param preserved verbatim
  })

  it('empty and array workflow values are canonicalized away too', async () => {
    mockRoute.query = { workflow: '' }
    mountView()
    await flushPromises()
    expect(routerReplace).toHaveBeenCalled()
    expect(
      (routerReplace.mock.calls.at(-1)![0].query as Record<string, string>).workflow,
    ).toBeUndefined()

    routerReplace.mockClear()
    mockRoute.query = { workflow: ['me', 'me'] }
    mountView()
    await flushPromises()
    expect(routerReplace).toHaveBeenCalled()
    expect(
      (routerReplace.mock.calls.at(-1)![0].query as Record<string, string>).workflow,
    ).toBeUndefined()
  })

  it('a VALID workflow=me (and an absent key) triggers NO canonicalizing replace on entry', async () => {
    mockRoute.query = { workflow: 'me' }
    mountView()
    await flushPromises()
    expect(routerReplace).not.toHaveBeenCalled()

    mockRoute.query = {}
    mountView()
    await flushPromises()
    expect(routerReplace).not.toHaveBeenCalled()
  })
})

// --- #41: the favorites=me filter round-trip. favoritesMe lives in component state
//     (mirroring workflowMe), but the returnTo query + the URL rewrite must carry it,
//     and the documents route must hydrate it on BOTH entry paths. The listDocuments
//     call must then send favorites=me — the authoritative proof the filter is live. ---
describe('DocumentList — favorites=me filter round-trip (#41)', () => {
  beforeEach(() => {
    routerPush.mockReset()
    routerReplace.mockReset()
    mockRoute.query = {}
    filterState.selectedTags = []
    filterState.debouncedText = ''
    filterState.filterQuery = {}
    listDocumentsMock.mockClear()
  })

  it('a cold URL load of ?favorites=me activates the filter → listDocuments sends favorites=me', () => {
    mockRoute.query = { favorites: 'me' }
    mountView()
    const params = listDocumentsMock.mock.calls.at(-1)![0] as Record<string, unknown>
    expect(params.favorites).toBe('me')
  })

  it('without the filter, listDocuments omits favorites', () => {
    mockRoute.query = {}
    mountView()
    const params = listDocumentsMock.mock.calls.at(-1)![0] as Record<string, unknown>
    expect(params.favorites).toBeUndefined()
  })

  it('an in-app Back (route query changes to favorites=me) re-activates the filter', async () => {
    const wrapper = mountView()
    let params = listDocumentsMock.mock.calls.at(-1)![0] as Record<string, unknown>
    expect(params.favorites).toBeUndefined()
    mockRoute.query = { favorites: 'me' }
    await flushPromises()
    void wrapper
    params = listDocumentsMock.mock.calls.at(-1)![0] as Record<string, unknown>
    expect(params.favorites).toBe('me')
  })

  it('with favorites=me active, returnTo carries favorites=me (Back restores it)', () => {
    mockRoute.query = { favorites: 'me' }
    filterState.filterQuery = { tags: 't1' }
    const wrapper = mountView()
    return wrapper.find('button.double').trigger('click').then(() => {
      const state = routerPush.mock.calls.at(-1)![0].state as { returnTo: string }
      expect(state.returnTo).toContain('favorites=me')
      expect(state.returnTo).toContain('tags=t1')
    })
  })

  it('favorites=me composes with workflow=me: both survive in the same request and returnTo', () => {
    mockRoute.query = { favorites: 'me', workflow: 'me' }
    filterState.filterQuery = { tags: 't1' }
    const wrapper = mountView()
    const params = listDocumentsMock.mock.calls.at(-1)![0] as Record<string, unknown>
    expect(params.favorites).toBe('me')
    expect(params['search[searchworkflow]']).toBe('me')
    return wrapper.find('button.double').trigger('click').then(() => {
      const state = routerPush.mock.calls.at(-1)![0].state as { returnTo: string }
      expect(state.returnTo).toContain('favorites=me')
      expect(state.returnTo).toContain('workflow=me')
    })
  })

  it('cold-loading an UNKNOWN favorites value canonicalizes it out of the URL', async () => {
    mockRoute.query = { favorites: 'them' }
    mountView()
    await flushPromises()
    expect(routerReplace).toHaveBeenCalled()
    const q = routerReplace.mock.calls.at(-1)![0].query as Record<string, string>
    expect(q.favorites).toBeUndefined()
    const params = listDocumentsMock.mock.calls.at(-1)![0] as Record<string, unknown>
    expect(params.favorites).toBeUndefined()
  })

  it('a VALID favorites=me (and an absent key) triggers NO canonicalizing replace on entry', async () => {
    mockRoute.query = { favorites: 'me' }
    mountView()
    await flushPromises()
    expect(routerReplace).not.toHaveBeenCalled()
  })
})

// --- #39: the list ⇄ gallery view mode. A pure RENDER mode over the SAME query,
//     pagination, and filter state — persisted to localStorage; gallery is
//     browse/open-only (no selection). These assert the toggle persists and
//     restores, both modes consume identical state, and switching to gallery clears
//     any live multi-selection (B2) so the bulk toolbar is unreachable there. ---
describe('DocumentList — list ⇄ gallery view mode (#39)', () => {
  beforeEach(() => {
    routerPush.mockReset()
    routerReplace.mockReset()
    mockRoute.query = {}
    filterState.selectedTags = []
    filterState.debouncedText = ''
    filterState.filterQuery = {}
    listDocumentsMock.mockClear()
    localStorage.clear()
  })

  it('defaults to list mode and renders the table, not the gallery', () => {
    const wrapper = mountView()
    expect(wrapper.find('.doc-table-stub').exists()).toBe(true)
    expect(wrapper.find('.doc-gallery-stub').exists()).toBe(false)
  })

  it('switching to gallery renders the gallery and persists the choice to localStorage', async () => {
    const wrapper = mountView()
    await wrapper.find('.to-gallery').trigger('click')
    // The gallery now renders and the table is gone — a pure mode switch.
    expect(wrapper.find('.doc-gallery-stub').exists()).toBe(true)
    expect(wrapper.find('.doc-table-stub').exists()).toBe(false)
    // Persisted under the documented key.
    expect(localStorage.getItem('teedy_document_view_mode')).toBe('gallery')
  })

  it('restores gallery mode from localStorage on a fresh mount (reload)', () => {
    localStorage.setItem('teedy_document_view_mode', 'gallery')
    const wrapper = mountView()
    // A cold mount reads the persisted mode → gallery renders immediately.
    expect(wrapper.find('.doc-gallery-stub').exists()).toBe(true)
    expect(wrapper.find('.doc-table-stub').exists()).toBe(false)
  })

  it('both modes consume the SAME list query state (identical params, one shared query)', async () => {
    // The list query runs once at mount. Switching the render mode must NOT change
    // the params — it is a view over the same TanStack query/pagination/filters, not
    // a separate fetch. Prove it by asserting the mount-time params, then that a mode
    // switch drives the same open-document paths (same `documents` reach both modes).
    mockRoute.query = { favorites: 'me' }
    filterState.debouncedText = 'invoice'
    const wrapper = mountView()
    const listParams = listDocumentsMock.mock.calls.at(-1)![0] as Record<string, unknown>
    expect(listParams.favorites).toBe('me')
    expect(listParams.search).toBe('invoice')

    // Switch to gallery: the SAME documents render (the card carries the first doc),
    // and opening a card drives the same navigation path as a table row.
    await wrapper.find('.to-gallery').trigger('click')
    await wrapper.find('.card-double').trigger('click')
    expect(routerPush).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'document-view', params: { id: 'doc-42' } }),
    )
  })

  it('B2: switching to gallery clears an active list selection so the bulk toolbar is unreachable', async () => {
    const wrapper = mountView()
    // Make a real multi-selection in the table through the v-model:selection binding —
    // this is exactly what the production DocumentTable emits on a checkbox click.
    await wrapper.find('.select-one').trigger('click')
    await flushPromises()
    // The bulk toolbar renders while a selection is live in list mode (it renders
    // solely from selectedDocs.length).
    expect(wrapper.find('.bulk-bar-stub').exists()).toBe(true)

    // Switch to gallery: the selection is cleared, so the bulk toolbar detaches and
    // no bulk-mutation control is reachable in gallery mode.
    await wrapper.find('.to-gallery').trigger('click')
    await flushPromises()
    expect(wrapper.find('.bulk-bar-stub').exists()).toBe(false)
    // And the toolbar stays gone (selection empty) — switching back to list confirms
    // there is nothing to act on.
    await wrapper.find('.to-list').trigger('click')
    await flushPromises()
    expect(wrapper.find('.bulk-bar-stub').exists()).toBe(false)
  })

  it('#182: the bulk bar\'s add-tag emit fans out one add-tag update per selected document', async () => {
    // The view is the only listener for the bar's add-tag emit, so a change to that
    // emit's name or payload shape (e.g. one id -> a list) has to fail HERE. It also
    // pins the params the fan-out sends: title + language + the preserved tag list,
    // which is the partial-update contract POST /document/{id} requires.
    updateDocumentMock.mockReset().mockResolvedValue({ data: {} })
    const wrapper = mountView()
    await wrapper.find('.select-one').trigger('click')
    await flushPromises()
    expect(wrapper.find('.bulk-bar-stub').exists()).toBe(true)

    await wrapper.find('.bulk-add-tag').trigger('click')
    await flushPromises()

    expect(updateDocumentMock).toHaveBeenCalledTimes(1)
    const [docId, params] = updateDocumentMock.mock.calls[0] as [string, URLSearchParams]
    expect(docId).toBe('doc-42')
    expect(params.getAll('tags')).toEqual(['tag-bulk'])
    expect(params.get('title')).toBe('Doc doc-42')
    expect(params.get('language')).toBe('eng')
    expect(params.get('tags_reset')).toBeNull()
  })
})

// --- #53: the client-side quick filter. A purely LOCAL, instant filter over the
//     already-loaded page — it narrows the visible rows by a case-insensitive title
//     substring match, never hits the server, and resets when a new page arrives. ---
describe('DocumentList — client-side quick filter (#53)', () => {
  beforeEach(() => {
    routerPush.mockReset()
    routerReplace.mockReset()
    mockRoute.query = {}
    filterState.selectedTags = []
    filterState.debouncedText = ''
    filterState.filterQuery = {}
    listDocumentsMock.mockClear()
    localStorage.clear()
  })

  function tableTitles(wrapper: ReturnType<typeof mountView>) {
    return wrapper.findAll('.doc-table-stub .row-title').map((n) => n.text())
  }

  it('with no filter text, every loaded row is visible', () => {
    const wrapper = mountView()
    // Both mock docs reach the table.
    expect(tableTitles(wrapper)).toEqual(['Doc doc-42', 'Doc doc-99'])
  })

  it('typing a substring narrows the VISIBLE rows to the matching document', async () => {
    const wrapper = mountView()
    await wrapper.find('.quick-filter-stub').setValue('99')
    await flushPromises()
    expect(tableTitles(wrapper)).toEqual(['Doc doc-99'])
    // The server was NOT re-queried — the filter is purely client-side (only the
    // mount-time listDocuments call exists).
    expect(listDocumentsMock.mock.calls.length).toBe(1)
  })

  it('the filter is case-insensitive', async () => {
    const wrapper = mountView()
    // Upper-case query still matches the lower-case "doc" in every title.
    await wrapper.find('.quick-filter-stub').setValue('DOC')
    await flushPromises()
    expect(tableTitles(wrapper)).toEqual(['Doc doc-42', 'Doc doc-99'])

    // A non-matching query hides every row.
    await wrapper.find('.quick-filter-stub').setValue('nonesuch')
    await flushPromises()
    expect(tableTitles(wrapper)).toEqual([])
  })

  it('clearing the filter text restores all loaded rows', async () => {
    const wrapper = mountView()
    await wrapper.find('.quick-filter-stub').setValue('99')
    await flushPromises()
    expect(tableTitles(wrapper)).toEqual(['Doc doc-99'])
    await wrapper.find('.quick-filter-stub').setValue('')
    await flushPromises()
    expect(tableTitles(wrapper)).toEqual(['Doc doc-42', 'Doc doc-99'])
  })
})

// --- #52: items-per-page selector. The page size is user-selectable, persisted to
//     localStorage, clamped to an allowed option, drives the list query `limit` AND
//     the paginator `rows`, and resets the offset to page 1 on change. ---
describe('DocumentList — items-per-page selector (#52)', () => {
  beforeEach(() => {
    routerPush.mockReset()
    routerReplace.mockReset()
    mockRoute.query = {}
    filterState.selectedTags = []
    filterState.debouncedText = ''
    filterState.filterQuery = {}
    listDocumentsMock.mockClear()
    // A total larger than any page size so the hoisted Paginator renders.
    listTotalHolder.total = 500
    localStorage.clear()
  })

  afterEach(() => {
    listTotalHolder.total = 2
  })

  it('defaults to 20 items per page (backward-compatible) and sends it as the query limit', () => {
    mountView()
    const listParams = listDocumentsMock.mock.calls.at(-1)![0] as Record<string, unknown>
    expect(listParams.limit).toBe(20)
  })

  it('picking a size persists it to localStorage and re-queries with the new limit', async () => {
    const wrapper = mountView()
    await wrapper.find('.size-50').trigger('click')
    await flushPromises()
    expect(localStorage.getItem('teedy_document_page_size')).toBe('50')
    const listParams = listDocumentsMock.mock.calls.at(-1)![0] as Record<string, unknown>
    expect(listParams.limit).toBe(50)
  })

  it('restores the persisted page size on a fresh mount (reload)', () => {
    localStorage.setItem('teedy_document_page_size', '50')
    mountView()
    const listParams = listDocumentsMock.mock.calls.at(-1)![0] as Record<string, unknown>
    expect(listParams.limit).toBe(50)
  })

  it('clamps an out-of-range persisted value to the largest allowed option', () => {
    localStorage.setItem('teedy_document_page_size', '9999')
    mountView()
    const listParams = listDocumentsMock.mock.calls.at(-1)![0] as Record<string, unknown>
    expect(listParams.limit).toBe(100)
  })

  it('clamps an out-of-range picked value (never sends 9999)', async () => {
    const wrapper = mountView()
    await wrapper.find('.size-bad').trigger('click')
    await flushPromises()
    expect(localStorage.getItem('teedy_document_page_size')).toBe('100')
    const listParams = listDocumentsMock.mock.calls.at(-1)![0] as Record<string, unknown>
    expect(listParams.limit).toBe(100)
  })

  it('drives the paginator rows with the selected page size', async () => {
    const wrapper = mountView()
    expect(wrapper.find('.paginator-stub').attributes('data-rows')).toBe('20')
    await wrapper.find('.size-50').trigger('click')
    await flushPromises()
    expect(wrapper.find('.paginator-stub').attributes('data-rows')).toBe('50')
  })

  it('resets the offset to page 1 when the page size changes', async () => {
    const wrapper = mountView()
    // Move off page 1 by driving the hoisted Paginator's page event (real contract).
    await wrapper.find('.goto-page3').trigger('click')
    await flushPromises()
    let listParams = listDocumentsMock.mock.calls.at(-1)![0] as Record<string, unknown>
    expect(listParams.offset).toBe(40)
    // Changing the page size resets the offset to 0.
    await wrapper.find('.size-10').trigger('click')
    await flushPromises()
    listParams = listDocumentsMock.mock.calls.at(-1)![0] as Record<string, unknown>
    expect(listParams.offset).toBe(0)
    expect(listParams.limit).toBe(10)
  })
})

// --- #194: the quick-tag popover hijacks right-click, which also removes the
//     browser's own "Open link in new tab" / "Copy link address" entries for the
//     title link. Shift+right-click is the standard escape hatch back to the native
//     menu: the view must leave the event completely alone (no preventDefault, no
//     popover) on BOTH right-click surfaces (table rows and gallery cards). ---
describe('DocumentList — shift+right-click escapes to the native context menu (#194)', () => {
  beforeEach(() => {
    routerPush.mockReset()
    routerReplace.mockReset()
    menuShowSpy.mockClear()
    contextEvent.last = null
    mockRoute.query = {}
    filterState.selectedTags = []
    filterState.debouncedText = ''
    filterState.filterQuery = {}
    localStorage.clear()
  })

  afterEach(() => {
    localStorage.clear()
  })

  it.each([
    ['table row', 'list', '.row-context', '.row-context-shift'],
    ['gallery card', 'gallery', '.card-context', '.card-context-shift'],
  ])(
    'a plain right-click on a %s raises the quick-tag popover; shift+right-click does not',
    async (_label, mode, plain, shifted) => {
      localStorage.setItem('teedy_document_view_mode', mode)
      const wrapper = mountView()

      // Control: a plain right-click still owns the gesture (popover + suppressed
      // native menu) — otherwise this test would pass on a component that never
      // handles contextmenu at all.
      await wrapper.find(plain).trigger('click')
      await flushPromises()
      expect(menuShowSpy).toHaveBeenCalledTimes(1)
      expect(contextEvent.last!.defaultPrevented).toBe(true)

      // Shift+right-click: untouched — the browser renders its own menu.
      menuShowSpy.mockClear()
      await wrapper.find(shifted).trigger('click')
      await flushPromises()
      expect(menuShowSpy).not.toHaveBeenCalled()
      expect(contextEvent.last!.defaultPrevented).toBe(false)
    },
  )
})

// --- #50: right-click a GALLERY card opens the quick-tag context menu and adds /
//     removes a tag via the SAME add/remove-tag path the table row-context-menu uses. ---
describe('DocumentList — right-click tags in gallery (#50)', () => {
  beforeEach(() => {
    routerPush.mockReset()
    routerReplace.mockReset()
    addTagSpy.mockClear()
    removeTagSpy.mockClear()
    mockRoute.query = {}
    filterState.selectedTags = []
    filterState.debouncedText = ''
    filterState.filterQuery = {}
    listDocumentsMock.mockClear()
    localStorage.setItem('teedy_document_view_mode', 'gallery')
  })

  afterEach(() => {
    doc.tags = []
    localStorage.clear()
  })

  it('right-clicking a gallery card then choosing "add" calls addTag with that card + tag', async () => {
    const wrapper = mountView()
    // Confirm we are in gallery mode (the right-click surface #50 targets).
    expect(wrapper.find('.doc-gallery-stub').exists()).toBe(true)
    // Right-click the first card → the compact TagQuickMenu is populated for that doc.
    await wrapper.find('.card-context').trigger('click')
    await flushPromises()
    // The candidate tag 'urgent' is not on the doc, so the add popover offers it.
    const addItem = wrapper.find('.tqm-add[data-label="urgent"]')
    expect(addItem.exists()).toBe(true)
    await addItem.trigger('click')
    await flushPromises()
    expect(addTagSpy).toHaveBeenCalledWith('doc-42', 'tag-ctx')
    expect(removeTagSpy).not.toHaveBeenCalled()
  })

  it('right-clicking a gallery card then choosing an existing tag removes it (round-trip)', async () => {
    // Seed a tag on the first doc so the REMOVE section offers it.
    doc.tags = [{ id: 'tag-on', name: 'keep', color: '#00aa00' }]
    const wrapper = mountView()
    await wrapper.find('.card-context').trigger('click')
    await flushPromises()
    const removeItem = wrapper.find('.tqm-remove[data-label="keep"]')
    expect(removeItem.exists()).toBe(true)
    await removeItem.trigger('click')
    await flushPromises()
    expect(removeTagSpy).toHaveBeenCalledWith('doc-42', 'tag-on')
  })
})

// --- #142: the quick-tag context menu must bind to the LIVE list item, not a
//     snapshot captured at right-click time. Adding/removing a tag invalidates and
//     refetches the list, which yields a NEW array of NEW objects — a captured object
//     reference would render a STALE tag set until the menu was reopened. And a doc
//     that leaves the refetched page (e.g. under an active tag filter) must close the
//     menu rather than linger on a now-unresolvable document. ---
describe('DocumentList — quick-tag menu binds to the live document (#142)', () => {
  const urgentTag = { id: 'tag-ctx', name: 'urgent', color: '#cc0000' }

  beforeEach(() => {
    routerPush.mockReset()
    routerReplace.mockReset()
    addTagSpy.mockClear()
    removeTagSpy.mockClear()
    menuHideSpy.mockClear()
    mockRoute.query = {}
    filterState.selectedTags = []
    filterState.debouncedText = ''
    filterState.filterQuery = {}
    listDocumentsMock.mockClear()
    doc.tags = []
    docB.tags = []
    listResult.docs = [doc, docB]
    localStorage.clear()
  })

  afterEach(() => {
    doc.tags = []
    listResult.docs = [doc, docB]
  })

  it('a tag added via the menu reflects the refetched (new-object) tag set, not the stale snapshot', async () => {
    const wrapper = mountView()
    // Right-click a row → the quick-tag menu binds to that live document (doc-42),
    // which currently has no tags, so 'urgent' is offered on the ADD side.
    await wrapper.find('.row-context').trigger('click')
    await flushPromises()
    expect(wrapper.find('.tag-quick-menu-stub').attributes('data-doc-id')).toBe('doc-42')
    expect(wrapper.find('.tqm-add[data-label="urgent"]').exists()).toBe(true)
    expect(wrapper.find('.tqm-remove[data-label="urgent"]').exists()).toBe(false)

    // Add the tag. The real add invalidates + refetches the list; model that refetch
    // exactly as TanStack Query does — a NEW array of NEW objects (same id, updated
    // tags). We deliberately do NOT mutate the original `doc`: the new object is the
    // ONLY carrier of the new tag, so a stale snapshot ref could not observe it.
    await wrapper.find('.tqm-add[data-label="urgent"]').trigger('click')
    expect(addTagSpy).toHaveBeenCalledWith('doc-42', 'tag-ctx')
    listResult.docs = [{ ...makeDoc('doc-42'), tags: [urgentTag] }, docB]
    await flushPromises()

    // The menu now reflects the refetched document: 'urgent' moved ADD → REMOVE.
    // Against the old snapshot ref it would stay on the ADD side (the failing case).
    expect(wrapper.find('.tqm-remove[data-label="urgent"]').exists()).toBe(true)
    expect(wrapper.find('.tqm-add[data-label="urgent"]').exists()).toBe(false)
  })

  it('a tag removed via the menu reflects the refetched tag set (chip disappears)', async () => {
    doc.tags = [urgentTag]
    const wrapper = mountView()
    await wrapper.find('.row-context').trigger('click')
    await flushPromises()
    // The doc has 'urgent', so the menu offers it on the REMOVE side.
    expect(wrapper.find('.tqm-remove[data-label="urgent"]').exists()).toBe(true)

    await wrapper.find('.tqm-remove[data-label="urgent"]').trigger('click')
    expect(removeTagSpy).toHaveBeenCalledWith('doc-42', 'tag-ctx')
    // Refetch returns a NEW object for the same id, now WITHOUT the tag.
    listResult.docs = [{ ...makeDoc('doc-42'), tags: [] }, docB]
    await flushPromises()

    // The chip is gone from REMOVE and 'urgent' is assignable again.
    expect(wrapper.find('.tqm-remove[data-label="urgent"]').exists()).toBe(false)
    expect(wrapper.find('.tqm-add[data-label="urgent"]').exists()).toBe(true)
  })

  it('closes the context menu when the right-clicked doc leaves the refetched list', async () => {
    const wrapper = mountView()
    await wrapper.find('.row-context').trigger('click')
    await flushPromises()
    expect(wrapper.find('.tag-quick-menu-stub').attributes('data-doc-id')).toBe('doc-42')

    // A tag toggle under an active filter can drop the doc from the page: the refetch
    // returns a list WITHOUT doc-42. The menu must close, not linger on a null doc.
    listResult.docs = [docB]
    await flushPromises()

    expect(menuHideSpy).toHaveBeenCalled()
    expect(wrapper.find('.tag-quick-menu-stub').attributes('data-doc-id')).toBe('')
  })
})

// #172: the slide-over delete uses a dedicated single-document handler, not the
// selection-bound bulk path.
describe('DocumentList — single-document delete from slide-over (#172)', () => {
  beforeEach(() => {
    routerPush.mockReset()
    routerReplace.mockReset()
    confirmDangerSpy.mockReset()
    deleteDocumentMock.mockClear()
    cancelQueriesSpy.mockClear()
    removeQueriesSpy.mockClear()
    toastAddSpy.mockClear()
    mockRoute.query = {}
    filterState.selectedTags = []
    filterState.debouncedText = ''
    filterState.filterQuery = {}
    listResult.docs = [doc, docB]
    localStorage.clear()
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  async function openSlideOver(wrapper: ReturnType<typeof mountView>) {
    await wrapper.find('button.single').trigger('click')
    vi.advanceTimersByTime(300)
    await flushPromises()
  }

  it('emits through to confirmDanger with the delete-document copy', async () => {
    const wrapper = mountView()
    await openSlideOver(wrapper)
    expect(wrapper.find('.slide-over').text()).toBe('doc-42')

    await wrapper.find('.slide-delete').trigger('click')
    expect(confirmDangerSpy).toHaveBeenCalledTimes(1)
    const opts = confirmDangerSpy.mock.calls.at(-1)![0] as {
      header: string
      message: string
      accept: () => Promise<void>
    }
    expect(opts.header).toBe('ui.delete_document')
    expect(opts.message).toBe('ui.delete_document_confirm')
  })

  it('on confirm, deletes exactly the open document and closes the pane', async () => {
    const wrapper = mountView()
    await openSlideOver(wrapper)
    expect(wrapper.find('.slide-over').exists()).toBe(true)

    await wrapper.find('.slide-delete').trigger('click')
    const opts = confirmDangerSpy.mock.calls.at(-1)![0] as { accept: () => Promise<void> }
    await opts.accept()
    await flushPromises()

    expect(deleteDocumentMock).toHaveBeenCalledTimes(1)
    expect(deleteDocumentMock).toHaveBeenCalledWith('doc-42')
    expect(wrapper.find('.slide-over').exists()).toBe(false)
  })

  it('does NOT delete when the confirm is dismissed (accept never runs)', async () => {
    const wrapper = mountView()
    await openSlideOver(wrapper)
    await wrapper.find('.slide-delete').trigger('click')
    expect(confirmDangerSpy).toHaveBeenCalledTimes(1)
    expect(deleteDocumentMock).not.toHaveBeenCalled()
    expect(wrapper.find('.slide-over').exists()).toBe(true)
  })

  it('a detail 404 resolving after the delete fires no failed-to-load toast', async () => {
    const wrapper = mountView()
    await openSlideOver(wrapper)

    await wrapper.find('.slide-delete').trigger('click')
    const opts = confirmDangerSpy.mock.calls.at(-1)![0] as { accept: () => Promise<void> }
    await opts.accept()
    await flushPromises()

    expect(cancelQueriesSpy).toHaveBeenCalledWith({ queryKey: ['document', 'doc-42'] })
    expect(removeQueriesSpy).toHaveBeenCalledWith({ queryKey: ['document', 'doc-42'] })
    expect(wrapper.find('.slide-over').exists()).toBe(false)

    // Clear the delete's success toast so the final assertion only sees the late-404 path.
    toastAddSpy.mockClear()
    slideOverErrorHolder.ref!.value = new Error('Request failed with status code 404')
    await flushPromises()
    expect(toastAddSpy).not.toHaveBeenCalled()
  })
})

// #293 — the tag-reduction run over the current selection.
//
// The affordance lives in the bulk toolbar, which renders SOLELY from a non-empty selection.
// That is a baseline-safety property as much as a UX one: the document list is a captured visual
// surface (document-list-{en,de}.png × desktop/mobile) and every one of those baselines is taken
// with nothing selected, so this feature may add no default-state DOM whatsoever. The first test
// pins exactly that; the rest pin that the run is scoped to the selection and that a completed run
// refreshes what it changed.
describe('DocumentList — tag reduction over the selection (#293)', () => {
  beforeEach(() => {
    routerPush.mockReset()
    routerReplace.mockReset()
    mockRoute.query = {}
    filterState.selectedTags = []
    filterState.debouncedText = ''
    filterState.filterQuery = {}
    invalidateQueriesSpy.mockReset()
  })

  it('adds NO default-state DOM: with nothing selected there is no toolbar and no dialog', () => {
    const wrapper = mountView()

    expect(wrapper.find('.bulk-bar-stub').exists()).toBe(false)
    expect(wrapper.find('.reduction-dialog-stub').exists()).toBe(false)
    // Nothing of the feature at all — the visual baselines capture this exact state. Comments
    // are stripped first: Vue keeps template comments in a dev build (production drops them),
    // and a comment node paints nothing, so only rendered markup is the subject here.
    const rendered = markupWithoutComments(wrapper.element)
    // Non-vacuity: the stripping must not have emptied the subject, or "does not contain" would
    // pass against nothing at all.
    expect(rendered).toContain('doc-list')
    expect(rendered.toLowerCase()).not.toContain('reduc')
  })

  it('opens the dialog on the toolbar action, scoped to the selected documents', async () => {
    const wrapper = mountView()
    await wrapper.find('button.select-one').trigger('click')
    await flushPromises()
    expect(wrapper.find('.bulk-bar-stub').exists()).toBe(true)
    // Still nothing until it is asked for.
    expect(wrapper.find('.reduction-dialog-stub').exists()).toBe(false)

    await wrapper.find('.bulk-reduce').trigger('click')
    await flushPromises()

    const dialog = wrapper.find('.reduction-dialog-stub')
    expect(dialog.exists()).toBe(true)
    expect(dialog.attributes('data-ids')).toBe('doc-42')
  })

  it('closing the dialog removes it again', async () => {
    const wrapper = mountView()
    await wrapper.find('button.select-one').trigger('click')
    await wrapper.find('.bulk-reduce').trigger('click')
    await flushPromises()

    await wrapper.find('.reduction-close').trigger('click')
    await flushPromises()

    expect(wrapper.find('.reduction-dialog-stub').exists()).toBe(false)
  })

  it('refreshes the list and the tag counts once a run has actually removed something', async () => {
    const wrapper = mountView()
    await wrapper.find('button.select-one').trigger('click')
    await wrapper.find('.bulk-reduce').trigger('click')
    await flushPromises()
    invalidateQueriesSpy.mockClear()

    await wrapper.find('.reduction-done').trigger('click')
    await flushPromises()

    const invalidated = invalidateQueriesSpy.mock.calls.map((call) => JSON.stringify(call[0].queryKey))
    expect(invalidated).toContain(JSON.stringify(['documents']))
    // Tags moved off documents, so the sidebar/facet counts are stale too.
    expect(invalidated).toContain(JSON.stringify(['tagStats']))
  })
})

// --- #308: the empty-state call to action must be reachable from the CURRENT filter.
//
//     "Add your first document" is an invitation the user can act on: create a document
//     and the list stops being empty. Under the two COMPONENT-OWNED filters that is a
//     lie — a freshly created document is neither assigned to the viewer (workflow
//     assignment is route-model-driven, never set at creation) nor favorited, so it can
//     never appear in a `workflow=me` / `favorites=me` result set. The user clicks, the
//     document is created, and the list is empty again.
//
//     The store's `hasActiveFilters` covers only the tag/text dimensions it owns and
//     deliberately excludes these two toggles (they live in this component); the mocked
//     store below keeps it `false` throughout, which is exactly the production state
//     these three renders reproduce. The gate therefore has to OR the component's own
//     flags in — hence three renders of the SAME empty list, differing only in the route
//     query that hydrates the toggles. ---
describe('DocumentList — the empty-state CTA is gated on the component-owned filters (#308)', () => {
  beforeEach(() => {
    routerPush.mockReset()
    routerReplace.mockReset()
    mockRoute.query = {}
    filterState.selectedTags = []
    filterState.debouncedText = ''
    filterState.filterQuery = {}
    listDocumentsMock.mockClear()
    // The subject: a genuinely empty result set. Both must move together — the view
    // renders the empty state off `documents.length`, and a non-zero total with zero
    // rows is the separate false-empty-page case.
    listResult.docs = []
    listTotalHolder.total = 0
  })

  afterEach(() => {
    listResult.docs = [doc, docB]
    listTotalHolder.total = 2
  })

  it('with NO filters, the empty state invites the first document — and the CTA navigates', async () => {
    const wrapper = mountView()
    await flushPromises()

    const empty = wrapper.find('.empty-state-stub')
    expect(empty.exists()).toBe(true)
    expect(empty.attributes('data-message')).toBe('ui.no_documents_yet')

    // The invitation is genuinely actionable here: it is rendered, and it navigates to
    // the add-document route (the click path the ticket noted no test exercised).
    const action = wrapper.find('button.empty-action')
    expect(action.exists()).toBe(true)
    expect(action.text()).toBe('ui.add_first_document')
    await action.trigger('click')
    expect(routerPush).toHaveBeenCalledWith({ name: 'document-add' })
  })

  it('with workflow=me active and zero results, it says no documents MATCH and offers no action', async () => {
    mockRoute.query = { workflow: 'me' }
    const wrapper = mountView()
    await flushPromises()

    // Non-vacuity: the filter really is live for this render — the request carried it.
    const params = listDocumentsMock.mock.calls.at(-1)![0]
    expect(params['search[searchworkflow]']).toBe('me')

    const empty = wrapper.find('.empty-state-stub')
    expect(empty.exists()).toBe(true)
    expect(empty.attributes('data-message')).toBe('ui.no_documents_match')
    expect(wrapper.find('button.empty-action').exists()).toBe(false)
  })

  it('with favorites=me active and zero results, it says no documents MATCH and offers no action', async () => {
    mockRoute.query = { favorites: 'me' }
    const wrapper = mountView()
    await flushPromises()

    const params = listDocumentsMock.mock.calls.at(-1)![0]
    expect(params.favorites).toBe('me')

    const empty = wrapper.find('.empty-state-stub')
    expect(empty.exists()).toBe(true)
    expect(empty.attributes('data-message')).toBe('ui.no_documents_match')
    expect(wrapper.find('button.empty-action').exists()).toBe(false)
  })
})

describe('DocumentList — explains a search term that names a tag synonym (#322)', () => {
  const urgent = { id: 'tag-ctx', name: 'urgent', color: '#cc0000' }
  const defekt = { id: 'tag-d', name: 'defekt', color: '#111111', synonyms: ['kaputt'] }

  beforeEach(() => {
    mockRoute.query = {}
    filterState.selectedTags = []
    filterState.filterQuery = {}
    filterHolder.state.allTags = [urgent, defekt]
  })

  afterEach(() => {
    filterState.debouncedText = ''
    filterHolder.state.allTags = [urgent]
  })

  it('shows the hint under the search for a tag: term that is a synonym', async () => {
    filterState.debouncedText = 'tag:kaputt'
    const wrapper = mountView()
    await flushPromises()
    const hint = wrapper.find('.synonym-hint')
    expect(hint.exists()).toBe(true)
    expect(hint.attributes('aria-live')).toBe('polite')
    expect(hint.text()).toContain('ui.search.synonym_resolved')
  })

  it('shows nothing for a term the server resolves by prefix, or a plain word', async () => {
    filterState.debouncedText = 'tag:kap kaputt'
    const wrapper = mountView()
    await flushPromises()
    expect(wrapper.find('.synonym-hint').text()).toBe('')
  })

  it('follows the search as it changes', async () => {
    const wrapper = mountView()
    await flushPromises()
    expect(wrapper.find('.synonym-hint').text()).toBe('')
    filterState.debouncedText = '!tag:kaputt'
    await flushPromises()
    expect(wrapper.find('.synonym-hint').text()).toContain('ui.search.synonym_excluded')
  })
})
