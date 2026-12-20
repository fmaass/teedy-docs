import type { Component, InjectionKey, VNodeChild } from 'vue'

export type ExampleProps = Record<string, unknown>

/** What an example's button acts on. */
export interface TriggerContext {
  /** The example's live props; a change re-renders it. */
  props: ExampleProps
  /** The mounted component, for what it exposes. */
  instance: unknown
  event: Event
}

export interface GalleryState {
  name: string
  component: Component
  props: ExampleProps
  slots?: Record<string, () => VNodeChild>
  /** What the component injects from the page it normally sits in. */
  provide?: [key: InjectionKey<unknown>, value: unknown]
  /** The host's part of an event, for a component that leaves its state to the host. */
  on?: Record<string, (props: ExampleProps, ...args: never[]) => void>
  /** A button beside the example, for a state that has to be opened or switched. */
  trigger?: { label: string; run: (context: TriggerContext) => void }
  /** The component draws nothing here, on purpose. */
  rendersNothing?: true
}

/**
 * Text below 4.5:1 in the old shell. It is exempt there only, because that shell keeps its exact look
 * until the new one replaces it; in the new shell the same text has to be there and to be readable. The
 * check of the old shell fails as soon as the text passes, so the entry cannot outlive the defect.
 */
export interface ContrastException {
  theme: 'light' | 'dark'
  /** The states it appears in. */
  states: string[]
  /** Matches the elements that hold the text, and no readable one: name the row or button state. */
  selector: string
  /** The ratio of every element it matches. Elements that differ need an entry of their own. */
  measured: number
  reason: string
}

export interface ShownComponent {
  name: string
  states: GalleryState[]
  oldShellExceptions?: ContrastException[]
}

export interface LeftOutComponent {
  name: string
  /** Why the component has no example. */
  leftOut: string
}

export type GalleryEntry = ShownComponent | LeftOutComponent
