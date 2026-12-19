// Every component in src/components, either with the states the gallery shows or with the reason it
// has none. The gallery page and its browser checks read this list; registry.spec.ts compares it with
// the files.
import { h, ref, type Component, type VNode } from 'vue'
import AccessCountBadge from '../../components/AccessCountBadge.vue'
import AclEditor from '../../components/AclEditor.vue'
import AdminNavPanel from '../../components/AdminNavPanel.vue'
import BulkActionBar from '../../components/BulkActionBar.vue'
import CameraCaptureButton from '../../components/CameraCaptureButton.vue'
import DefaultPasswordBanner from '../../components/DefaultPasswordBanner.vue'
import DocumentGallery from '../../components/DocumentGallery.vue'
import DocumentSearchBar from '../../components/DocumentSearchBar.vue'
import DocumentSlideOver from '../../components/DocumentSlideOver.vue'
import DocumentTable from '../../components/DocumentTable.vue'
import DocumentTitleCell from '../../components/DocumentTitleCell.vue'
import EmptyState from '../../components/EmptyState.vue'
import ErrorState from '../../components/ErrorState.vue'
import FavoriteStar from '../../components/FavoriteStar.vue'
import FileActionMenu from '../../components/FileActionMenu.vue'
import FileConflictDialog from '../../components/FileConflictDialog.vue'
import FileExtraActions from '../../components/FileExtraActions.vue'
import FileListTable from '../../components/FileListTable.vue'
import RichDescriptionEditor from '../../components/RichDescriptionEditor.vue'
import SearchHelpContent from '../../components/SearchHelpContent.vue'
import SearchSynonymHint from '../../components/SearchSynonymHint.vue'
import SynonymToggle from '../../components/SynonymToggle.vue'
import TagBadge from '../../components/TagBadge.vue'
import TagDuplicateNotice from '../../components/TagDuplicateNotice.vue'
import TagFilterChips from '../../components/TagFilterChips.vue'
import TagForm from '../../components/TagForm.vue'
import TagIconField from '../../components/TagIconField.vue'
import TagIconMark from '../../components/TagIconMark.vue'
import TagOverflow from '../../components/TagOverflow.vue'
import TagPicker from '../../components/TagPicker.vue'
import TagQuickMenu from '../../components/TagQuickMenu.vue'
import TagSynonymsInline from '../../components/TagSynonymsInline.vue'
import TagTreePanel from '../../components/TagTreePanel.vue'
import TotpQrCode from '../../components/TotpQrCode.vue'
import UploadProgressList from '../../components/UploadProgressList.vue'
import WorkflowStepEditor from '../../components/WorkflowStepEditor.vue'
import type { AclEntry } from '../../api/acl'
import type { Tag } from '../../api/tag'
import { setTagIconsVisible, tagIconsVisible } from '../../composables/useTagIcons'
import { useAuthStore } from '../../stores/auth'
import { DocumentKey } from '../../views/document/documentKey'
import * as fixtures from './fixtures'
import type { ContrastException, ExampleProps, GalleryEntry, GalleryState, ShownComponent } from './types'

type Extras = Omit<GalleryState, 'name' | 'component' | 'props'>

/** One state, with its props checked against the component's own. */
function state<C extends Component & (new (...args: never[]) => { $props: object })>(
  component: C,
  name: string,
  props: InstanceType<C>['$props'],
  extras: Extras = {},
): GalleryState {
  return { name, component, props: props as ExampleProps, ...extras }
}

/** The same muted text passes on white and fails on the grey these components put behind it. */
const MUTED_ON_GREY = 'Muted text on a grey background of its own.'
const FADED_EXCLUDED = 'The whole row of an excluded tag is faded.'
const FADED_NO_MATCH = 'The whole row of a tag without a match is faded.'
const DANGER_BUTTON = 'The red of danger buttons is too light for text on a white or pale surface, and for white text on it.'

function toggleLabel(...states: string[]): ContrastException {
  return {
    theme: 'light',
    states,
    selector: '.p-togglebutton-checked .p-togglebutton-label',
    measured: 4.46,
    reason: 'The chosen option is written in the brand colour on a tinted surface.',
  }
}

/** The help table's dark colours are lost: its `:global(.dark-mode) …` selector is compiled to `.dark-mode`. */
function searchHelpCode(state: string): ContrastException {
  return {
    theme: 'dark',
    states: [state],
    selector: 'code',
    measured: 1.09,
    reason: 'The code samples keep their light background in the dark theme.',
  }
}

const open = (props: ExampleProps) => {
  props.visible = true
}

const { insurance, car, invoices, taxes, contracts, health, tags, documents, files } = fixtures
const [policy, invoice] = documents

function adminNavPanel(): ShownComponent {
  return {
    name: 'AdminNavPanel',
    states: [
      state(AdminNavPanel, 'settings, administrator', {
        mode: 'settings',
        isAdmin: true,
        currentRouteName: 'settings-account',
      }),
      state(AdminNavPanel, 'settings, other user', { mode: 'settings', isAdmin: false }),
      state(AdminNavPanel, 'tags', { mode: 'tag', isAdmin: false, currentRouteName: 'tags' }),
    ],
    contrastExceptions: [
      {
        theme: 'light',
        states: ['settings, administrator', 'tags'],
        selector: '.admin-nav-link.active span',
        measured: 3.85,
        reason: 'The current page is written in the brand colour on a tint of it.',
      },
    ],
  }
}

function aclEditor(): ShownComponent {
  return {
    name: 'AclEditor',
    states: [
      state(AclEditor, 'empty', { sourceId: policy.id, acls: [], writable: false }),
      state(AclEditor, 'read-only', { sourceId: policy.id, acls: fixtures.acls, writable: false }),
      state(AclEditor, 'editable, with a fixed owner', {
        sourceId: policy.id,
        acls: fixtures.acls,
        writable: true,
        immutable: (acl: AclEntry) => acl.name === 'admin',
      }),
      state(
        AclEditor,
        'collecting grants for something not saved yet',
        { sourceId: '', acls: [], writable: true, deferred: true },
        {
          on: {
            add: (props, acl: AclEntry) => {
              props.acls = [...(props.acls as AclEntry[]), acl]
            },
            remove: (props, acl: AclEntry) => {
              props.acls = (props.acls as AclEntry[]).filter(({ id }) => id !== acl.id)
            },
          },
        },
      ),
    ],
  }
}

function tagDuplicateNotice(): ShownComponent {
  // The same name under five parents, so the list of paths is cut short.
  const parents = [invoices, taxes, contracts, health, insurance]
  const copies: Tag[] = parents.map((parent) => ({
    id: `${parent.id}-copy`,
    name: 'Archive',
    color: parent.color,
    parent: parent.id,
  }))
  const all = [...tags, ...copies]
  return {
    name: 'TagDuplicateNotice',
    states: [
      state(TagDuplicateNotice, 'no duplicate', { id: 'duplicate-none', tags: all, name: 'New' }, { rendersNothing: true }),
      state(TagDuplicateNotice, 'one duplicate', { id: 'duplicate-one', tags: all, name: 'Car' }),
      state(TagDuplicateNotice, 'more duplicates than it lists', { id: 'duplicate-many', tags: all, name: 'Archive' }),
    ],
    contrastExceptions: [
      {
        theme: 'light',
        states: ['one duplicate', 'more duplicates than it lists'],
        selector: '.p-message-text',
        measured: 2.83,
        reason: 'The text colour of warning messages is too light.',
      },
    ],
  }
}

function tagForm(): ShownComponent {
  const parentOptions = tags.map((tag) => ({ label: tag.name, value: tag.id }))
  return {
    name: 'TagForm',
    states: [
      state(TagForm, 'creating, flat', {
        name: '',
        color: '1d4ed8',
        parent: null,
        parentOptions,
        idPrefix: 'gallery-create',
        acl: { sourceId: '', entries: [], writable: true, deferred: true },
        namePlaceholder: 'Tag name',
        flat: true,
      }),
      state(TagForm, 'editing, with synonyms', {
        name: insurance.name,
        color: insurance.color.slice(1),
        icon: insurance.icon,
        parent: null,
        parentOptions,
        idPrefix: 'gallery-edit',
        acl: { sourceId: insurance.id, entries: fixtures.acls, writable: true },
        maxWidth: '480px',
        synonyms: insurance.synonyms,
        storedSynonyms: insurance.synonyms,
        synonymTags: tags,
        synonymTagId: insurance.id,
      }),
    ],
    contrastExceptions: [
      toggleLabel('creating, flat', 'editing, with synonyms'),
    ],
  }
}

function tagTreePanel(): ShownComponent {
  const node = (tag: Tag, children: Tag[] = []): { key: string; label: string; data: Tag; children: never[] } => ({
    key: tag.id,
    label: tag.name,
    data: tag,
    children: children.map((child) => node(child)) as never[],
  })
  const common = {
    tagMode: 'and' as const,
    modeOptions: [
      { label: 'All', value: 'and' as const },
      { label: 'Any', value: 'or' as const },
    ],
    expandedKeys: { [insurance.id]: true },
    selectedTagIds: new Set<string>(),
    excludedTagIds: new Set<string>(),
    tagCounts: fixtures.tagCounts,
    subtreeCounts: fixtures.subtreeCounts,
  }
  const tree = [node(insurance, [car]), node(invoices), node(taxes), node(contracts)]
  return {
    name: 'TagTreePanel',
    states: [
      state(TagTreePanel, 'no tags', { ...common, tagTreeNodes: [] }),
      state(TagTreePanel, 'tree', { ...common, viewMode: 'tree', tagTreeNodes: tree }),
      state(TagTreePanel, 'filtering, with an excluded tag', {
        ...common,
        viewMode: 'tree',
        tagTreeNodes: tree,
        selectedTagIds: new Set([insurance.id, car.id]),
        excludedTagIds: new Set([invoices.id]),
      }),
      state(TagTreePanel, 'facets, with more than it lists', {
        ...common,
        viewMode: 'facets',
        tagTreeNodes: [
          {
            ...node(insurance),
            children: [
              { ...node(invoices), key: `${insurance.id}__${invoices.id}` },
              { key: `${insurance.id}__more`, label: '', data: { kind: 'overflow', hiddenCount: 3 }, children: [] },
            ],
          },
        ],
      }),
    ],
    contrastExceptions: [
      toggleLabel('no tags', 'tree', 'filtering, with an excluded tag', 'facets, with more than it lists'),
      {
        theme: 'light',
        states: ['tree', 'filtering, with an excluded tag', 'facets, with more than it lists'],
        selector: '.tag-tree-node:not(.tag-excluded, .tag-dimmed) .tag-count',
        measured: 4.34,
        reason: MUTED_ON_GREY,
      },
      {
        theme: 'light',
        states: ['filtering, with an excluded tag'],
        selector: '.tag-excluded .tag-count',
        measured: 2.55,
        reason: FADED_EXCLUDED,
      },
      {
        theme: 'light',
        states: ['filtering, with an excluded tag'],
        selector: '.tag-excluded .tag-name',
        measured: 3.96,
        reason: FADED_EXCLUDED,
      },
      {
        theme: 'light',
        states: ['filtering, with an excluded tag'],
        selector: '.tag-dimmed .tag-count',
        measured: 1.63,
        reason: FADED_NO_MATCH,
      },
      {
        theme: 'light',
        states: ['filtering, with an excluded tag'],
        selector: '.tag-dimmed .tag-name',
        measured: 2.11,
        reason: FADED_NO_MATCH,
      },
      {
        theme: 'light',
        states: ['filtering, with an excluded tag'],
        selector: '.tag-active .tag-synonyms',
        measured: 3.9,
        reason: 'Muted text on the tint of a chosen tag.',
      },
      {
        theme: 'dark',
        states: ['filtering, with an excluded tag'],
        selector: '.tag-excluded .tag-count',
        measured: 3.59,
        reason: FADED_EXCLUDED,
      },
      {
        theme: 'dark',
        states: ['filtering, with an excluded tag'],
        selector: '.tag-dimmed .tag-count',
        measured: 2.03,
        reason: FADED_NO_MATCH,
      },
      {
        theme: 'dark',
        states: ['filtering, with an excluded tag'],
        selector: '.tag-dimmed .tag-name',
        measured: 3.81,
        reason: FADED_NO_MATCH,
      },
    ],
  }
}

function tagQuickMenu(): ShownComponent {
  const trigger = {
    label: 'Open the menu',
    run: ({ instance, event }: { instance: unknown; event: Event }) =>
      void (instance as { show: (event: Event) => Promise<void> }).show(event),
  }
  const common = { allTags: tags, tagCounts: fixtures.tagCounts }
  return {
    name: 'TagQuickMenu',
    states: [
      state(TagQuickMenu, 'some tags assigned', { ...common, document: invoice }, { trigger, rendersNothing: true }),
      state(
        TagQuickMenu,
        'every tag assigned',
        { ...common, document: { ...policy, tags: tags.map(({ id, name, color }) => ({ id, name, color })) } },
        { trigger, rendersNothing: true },
      ),
    ],
  }
}

function documentTable(): ShownComponent {
  const common = { documents, totalRecords: documents.length, rows: 10, first: 0 }
  return {
    name: 'DocumentTable',
    states: [
      state(DocumentTable, 'single selection, sorted', { ...common, sortField: 'title', sortOrder: 1 }),
      state(DocumentTable, 'multiple selection', { ...common, selectable: true, selection: [policy] }),
      state(DocumentTable, 'loading', { ...common, loading: true }),
      state(DocumentTable, 'empty', { ...common, documents: [], totalRecords: 0 }),
    ],
    contrastExceptions: [
      {
        theme: 'light',
        states: ['single selection, sorted'],
        selector: '.p-datatable-column-sorted .p-datatable-column-title',
        measured: 4.46,
        reason: 'The sorted column is written in the brand colour on a tinted header.',
      },
    ],
  }
}

function documentSlideOver(): ShownComponent {
  const closed = { visible: false, loading: false, document: fixtures.documentDetail, availableTags: tags }
  const extras: Extras = {
    rendersNothing: true,
    trigger: { label: 'Open the panel', run: ({ props }) => open(props) },
  }
  return {
    name: 'DocumentSlideOver',
    states: [
      state(DocumentSlideOver, 'editable document', closed, extras),
      state(
        DocumentSlideOver,
        'read-only document without files',
        {
          ...closed,
          document: { ...fixtures.documentDetail, writable: false, file_id: null, files: [], tags: [], description: null },
        },
        extras,
      ),
      state(DocumentSlideOver, 'loading', { ...closed, loading: true, document: null }, extras),
    ],
    contrastExceptions: [
      {
        theme: 'light',
        states: ['editable document'],
        selector: '.slide-delete-btn .p-button-label',
        measured: 3.76,
        reason: DANGER_BUTTON,
      },
    ],
  }
}

function fileConflictDialog(): ShownComponent {
  const extras: Extras = {
    rendersNothing: true,
    trigger: { label: 'Open the dialog', run: ({ props }) => open(props) },
    on: {
      decide: (props) => {
        props.visible = false
      },
    },
  }
  return {
    name: 'FileConflictDialog',
    states: [
      state(FileConflictDialog, 'one conflict', { visible: false, fileName: 'policy.pdf', remaining: 1 }, extras),
      state(FileConflictDialog, 'several conflicts', { visible: false, fileName: 'policy.pdf', remaining: 3 }, extras),
    ],
  }
}

function defaultPasswordBanner(): ShownComponent {
  return {
    name: 'DefaultPasswordBanner',
    states: [
      state(DefaultPasswordBanner, 'default password in use', {}, {
        trigger: {
          label: 'Change or restore the password',
          run: () => {
            const { user } = useAuthStore()
            if (user) user.is_default_password = !user.is_default_password
          },
        },
      }),
    ],
    contrastExceptions: [
      {
        theme: 'light',
        states: ['default password in use'],
        selector: '.banner-text *',
        measured: 2.83,
        reason: 'The text colour of warning messages is too light.',
      },
      {
        theme: 'light',
        states: ['default password in use'],
        selector: '.default-password-banner .p-button-label',
        measured: 1.74,
        reason: 'The button is a link, and the app-wide link colour overrides its own.',
      },
      {
        theme: 'dark',
        states: ['default password in use'],
        selector: '.default-password-banner .p-button-label',
        measured: 1.04,
        reason: 'The button is a link, and the app-wide link colour overrides its own.',
      },
    ],
  }
}

function tagPicker(): ShownComponent {
  const common = {
    tags,
    placeholder: 'Choose tags',
    filterPlaceholder: 'Search tags',
    clearFilterLabel: 'Clear',
    ariaLabel: 'Tags',
  }
  return {
    name: 'TagPicker',
    states: [
      state(TagPicker, 'nothing selected', { ...common, modelValue: [] }),
      state(TagPicker, 'tags selected', { ...common, modelValue: [insurance.id, invoices.id] }),
      state(TagPicker, 'limited to one tag', { ...common, modelValue: [car.id], selectionLimit: 1 }),
      state(TagPicker, 'offering to create a tag', {
        ...common,
        modelValue: [],
        createTagLabel: (name: string) => `Create "${name}"`,
        viaLabel: (name: string, synonym: string) => `${name} (via ${synonym})`,
      }),
    ],
  }
}

function fileActionMenu(): ShownComponent {
  const common = { file: files[0], documentId: policy.id }
  const extra = (): VNode => h('button', { type: 'button' }, 'Extra')
  return {
    name: 'FileActionMenu',
    states: [
      state(FileActionMenu, 'read-only', { ...common, writable: false }),
      state(FileActionMenu, 'editable', { ...common, writable: true }),
      state(FileActionMenu, 'editable cover file, with an extra action', { ...common, writable: true, isCover: true }, {
        slots: { extra },
      }),
    ],
  }
}

function fileExtraActions(): ShownComponent {
  const extras: Extras = { provide: [DocumentKey, ref(fixtures.documentDetail)] }
  return {
    name: 'FileExtraActions',
    states: [
      state(FileExtraActions, 'PDF', { file: files[0], writable: true }, extras),
      state(FileExtraActions, 'other file', { file: files[1], writable: true }, extras),
    ],
  }
}

function workflowStepEditor(): ShownComponent {
  return {
    name: 'WorkflowStepEditor',
    states: [
      state(WorkflowStepEditor, 'no steps', { modelValue: [] }),
      state(WorkflowStepEditor, 'validate, then approve', {
        modelValue: [
          {
            name: 'Check the amount',
            type: 'VALIDATE',
            target: { type: 'USER', name: 'anna' },
            actions: { VALIDATED: [{ type: 'ADD_TAG', tag: invoices.id }] },
          },
          {
            name: 'Approve the payment',
            type: 'APPROVE',
            target: { type: 'GROUP', name: 'family' },
            actions: { APPROVED: [{ type: 'PROCESS_FILES' }], REJECTED: [] },
          },
        ],
      }),
    ],
  }
}

export const registry: GalleryEntry[] = [
  { name: 'AboutDialog', leftOut: 'Reads the diagnostics of the running instance and holds administrator actions.' },
  {
    name: 'AccessCountBadge',
    states: [
      state(AccessCountBadge, 'still loading', { count: undefined, kind: 'document' }, { rendersNothing: true }),
      state(AccessCountBadge, 'never opened', { count: 0, kind: 'file' }, { rendersNothing: true }),
      state(AccessCountBadge, 'document, once', { count: 1, kind: 'document' }),
      state(AccessCountBadge, 'file, many times', { count: 1234, kind: 'file' }),
    ],
  },
  aclEditor(),
  { name: 'ActivityTable', leftOut: 'A whole page in one component: it loads, filters and pages the audit log itself.' },
  adminNavPanel(),
  { name: 'AppHeader', leftOut: 'Part of the signed-in page frame; its actions change the session and the account.' },
  {
    name: 'BulkActionBar',
    states: [
      state(BulkActionBar, 'documents selected', { count: 3, tags, progress: null, downloading: false }),
      state(BulkActionBar, 'applying a change', { count: 3, tags, progress: [1, 3], downloading: false }),
      state(BulkActionBar, 'preparing a download', { count: 3, tags, progress: null, downloading: true }),
    ],
    contrastExceptions: [
      {
        theme: 'light',
        states: ['documents selected'],
        selector: '.p-button-danger .p-button-label',
        measured: 3.76,
        reason: DANGER_BUTTON,
      },
      {
        theme: 'light',
        states: ['applying a change'],
        selector: '.bulk-progress-label',
        measured: 4.34,
        reason: MUTED_ON_GREY,
      },
    ],
  },
  {
    name: 'CameraCaptureButton',
    states: [
      state(CameraCaptureButton, 'enabled', { disabled: false }),
      state(CameraCaptureButton, 'disabled', { disabled: true }),
    ],
  },
  defaultPasswordBanner(),
  {
    name: 'DocumentGallery',
    states: [
      state(DocumentGallery, 'documents', { documents }),
      state(DocumentGallery, 'loading', { documents: [policy], loading: true }),
      state(DocumentGallery, 'empty', { documents: [] }, { rendersNothing: true }),
    ],
  },
  {
    name: 'DocumentSearchBar',
    states: [
      state(DocumentSearchBar, 'empty', { modelValue: '', hasActiveFilters: false, totalCount: 0 }),
      state(DocumentSearchBar, 'searching', { modelValue: 'insurance', hasActiveFilters: true, totalCount: 12 }),
    ],
    contrastExceptions: [
      searchHelpCode('empty'),
    ],
  },
  documentSlideOver(),
  documentTable(),
  {
    name: 'DocumentTitleCell',
    states: [
      state(DocumentTitleCell, 'plain', { document: policy }),
      state(DocumentTitleCell, 'long title, awaiting action', { document: invoice }),
    ],
  },
  {
    name: 'EmptyState',
    states: [
      state(EmptyState, 'message only', { message: 'No documents yet' }),
      state(EmptyState, 'own icon and action', { message: 'No tags yet', icon: 'pi pi-tags', actionLabel: 'Add a tag' }),
      state(EmptyState, 'own content', { message: 'Nothing found' }, {
        slots: { default: () => h('a', { href: '#/__component-gallery' }, 'Search again') },
      }),
    ],
  },
  {
    name: 'ErrorState',
    states: [
      state(ErrorState, 'default text', {}),
      state(ErrorState, 'own text and icon', { message: 'The file could not be read', icon: 'pi pi-file' }),
    ],
  },
  {
    name: 'FavoriteStar',
    states: [
      state(FavoriteStar, 'not a favourite', { documentId: policy.id, favorite: false }),
      state(FavoriteStar, 'favourite, large', { documentId: policy.id, favorite: true, large: true }),
      state(FavoriteStar, 'server refuses the change', { documentId: fixtures.refusedDocumentId, favorite: false }),
    ],
  },
  fileActionMenu(),
  fileConflictDialog(),
  fileExtraActions(),
  {
    name: 'FileListTable',
    states: [
      state(FileListTable, 'empty', { files: [], writable: false, documentId: policy.id }),
      state(FileListTable, 'read-only', { files, writable: false, documentId: policy.id }),
      state(FileListTable, 'editable, with a cover and access counts', {
        files,
        writable: true,
        documentId: policy.id,
        coverFileId: files[1].id,
        accessCounts: { [files[0].id]: 4 },
      }),
    ],
    contrastExceptions: [
      {
        theme: 'light',
        states: ['read-only', 'editable, with a cover and access counts'],
        selector: '.file-order-indicator',
        measured: 4.34,
        reason: MUTED_ON_GREY,
      },
    ],
  },
  { name: 'FilePreviewDialog', leftOut: 'Fetches file content and hands it to one of several viewers.' },
  { name: 'FileVersionsDialog', leftOut: 'Loads the version history from the server and changes it.' },
  { name: 'PdfPageOrganizer', leftOut: 'Needs a real PDF. Its button is shown with FileExtraActions.' },
  { name: 'PdfPageThumbnail', leftOut: 'Draws a page of a PDF the organizer has already opened.' },
  { name: 'PdfViewer', leftOut: 'Needs a real PDF, the PDF.js worker and a canvas.' },
  {
    name: 'RichDescriptionEditor',
    states: [
      state(RichDescriptionEditor, 'empty', { modelValue: '', ariaLabel: 'Description' }),
      state(RichDescriptionEditor, 'formatted text', {
        modelValue:
          '<h2>Contract</h2><p>Valid until <strong>December</strong>.</p><ul><li>First</li><li>Second</li></ul><blockquote>Quoted</blockquote>',
        ariaLabel: 'Description',
      }),
    ],
  },
  { name: 'SavedFilters', leftOut: 'Owns the stored filters of the signed-in user and the address of the document list.' },
  {
    name: 'SearchHelpContent',
    states: [state(SearchHelpContent, 'help text', {})],
    contrastExceptions: [searchHelpCode('help text')],
  },
  {
    name: 'SearchSynonymHint',
    states: [
      state(SearchSynonymHint, 'no synonym', { searchText: 'tag:Insurance', tags }, { rendersNothing: true }),
      state(SearchSynonymHint, 'synonym of a tag', { searchText: 'tag:Versicherung', tags }),
      state(SearchSynonymHint, 'synonym of an excluded tag', { searchText: '!tag:Versicherung', tags }),
    ],
  },
  { name: 'SynonymToggle', states: [state(SynonymToggle, 'follows the stored setting', {})] },
  {
    name: 'TagBadge',
    states: [
      state(TagBadge, 'plain', { name: invoices.name, color: invoices.color }),
      state(TagBadge, 'light colour', { name: 'Receipts', color: '#fde68a' }),
      state(TagBadge, 'clickable', { name: car.name, color: car.color, clickable: true }),
      state(TagBadge, 'removable, emoji icon', { name: insurance.name, color: insurance.color, icon: insurance.icon, removable: true }),
      state(TagBadge, 'uploaded icon', { name: taxes.name, color: taxes.color, icon: taxes.icon }),
    ],
  },
  { name: 'TagCreatePanel', leftOut: 'Creates a tag and then its permissions on the server. Its fields are shown with TagForm.' },
  tagDuplicateNotice(),
  {
    name: 'TagFilterChips',
    states: [
      state(TagFilterChips, 'no filter', { selectedTags: [], excludedTags: [], relatedTags: [] }, { rendersNothing: true }),
      state(TagFilterChips, 'included, excluded and related tags', {
        selectedTags: [insurance],
        excludedTags: [invoices],
        relatedTags: [{ tag: car, count: 12 }],
      }),
    ],
    contrastExceptions: [
      {
        theme: 'light',
        states: ['included, excluded and related tags'],
        selector: '.pill-count',
        measured: 2.65,
        reason: 'The count is faded on top of its muted colour.',
      },
      {
        theme: 'dark',
        states: ['included, excluded and related tags'],
        selector: '.pill-count',
        measured: 4.25,
        reason: 'The count is faded on top of its muted colour.',
      },
    ],
  },
  tagForm(),
  {
    name: 'TagIconField',
    states: [
      state(TagIconField, 'no icon', { icon: null, idPrefix: 'gallery-icon-none' }),
      state(TagIconField, 'emoji', { icon: 'emoji:\u{1F4C1}', idPrefix: 'gallery-icon-emoji' }),
      state(TagIconField, 'uploaded icon', { icon: `set:${fixtures.tagIcons[0].id}`, idPrefix: 'gallery-icon-set' }),
    ],
    contrastExceptions: [
      toggleLabel('no icon', 'emoji', 'uploaded icon'),
    ],
  },
  {
    name: 'TagIconMark',
    states: [
      state(TagIconMark, 'no icon', { icon: null }, { rendersNothing: true }),
      state(TagIconMark, 'emoji', { icon: 'emoji:\u{1F4C1}' }, {
        trigger: { label: 'Hide or show all icons', run: () => setTagIconsVisible(!tagIconsVisible.value) },
      }),
      state(TagIconMark, 'uploaded icon', { icon: `set:${fixtures.tagIcons[1].id}` }),
      state(TagIconMark, 'uploaded icon that is gone', { icon: `set:${fixtures.missingId}` }, { rendersNothing: true }),
    ],
  },
  { name: 'TagIconSetManager', leftOut: 'Uploads and deletes the icons of the whole instance.' },
  { name: 'TagMergeDialog', leftOut: 'Asks the server what a merge would change as soon as it opens, and then merges.' },
  { name: 'TagOverflow', states: [state(TagOverflow, 'two more tags', { tags: [contracts, health] })] },
  tagPicker(),
  tagQuickMenu(),
  { name: 'TagReductionDialog', leftOut: 'Shows the result of a server calculation and applies it to documents.' },
  {
    name: 'TagSynonymsInline',
    states: [
      state(TagSynonymsInline, 'one synonym', { synonyms: ['auto'] }),
      state(TagSynonymsInline, 'more synonyms than it lists', { synonyms: insurance.synonyms ?? [] }),
    ],
  },
  tagTreePanel(),
  {
    name: 'TotpQrCode',
    states: [
      state(TotpQrCode, 'made-up secret', {
        secret: 'JBSWY3DPEHPK3PXP',
        issuer: 'Teedy',
        account: 'admin',
        alt: 'Code for the authenticator app',
      }),
    ],
  },
  {
    name: 'UploadProgressList',
    states: [
      state(UploadProgressList, 'no files', { names: [], progress: {} }, { rendersNothing: true }),
      state(UploadProgressList, 'waiting, running and done', {
        names: ['policy.pdf', 'photo.png', 'notes.txt'],
        progress: { 1: 45, 2: 100 },
      }),
    ],
  },
  workflowStepEditor(),
]
