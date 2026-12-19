import { describe, expect, it } from 'vitest'
import { registry } from './registry'

// Discovered, never listed: a component added to the folder fails here until it has an entry.
const files = Object.keys(import.meta.glob('../../components/*.vue')).map((path) =>
  path.replace(/^.*\/|\.vue$/g, ''),
)
const names = registry.map((entry) => entry.name)

describe('component gallery registry', () => {
  it('finds the shared components', () => {
    expect(files).toContain('TagBadge')
  })

  it('has an entry for every shared component', () => {
    expect(files.filter((name) => !names.includes(name))).toEqual([])
  })

  it('has no entry for a component that no longer exists', () => {
    expect(names.filter((name) => !files.includes(name))).toEqual([])
  })

  it('lists each component once', () => {
    expect(names.filter((name, i) => names.indexOf(name) !== i)).toEqual([])
  })

  it('shows every component with named states, or says why it is left out', () => {
    for (const entry of registry) {
      if ('leftOut' in entry) {
        expect(entry.leftOut.trim().length, `${entry.name}: reason`).toBeGreaterThan(20)
        continue
      }
      const states = entry.states.map((state) => state.name)
      expect(states.length, `${entry.name}: states`).toBeGreaterThan(0)
      expect(states.every((name) => name.trim()), `${entry.name}: every state is named`).toBe(true)
      expect(new Set(states).size, `${entry.name}: state names are unique`).toBe(states.length)
    }
  })

  it('renders the component the entry is named after', () => {
    for (const entry of registry) {
      if ('leftOut' in entry) continue
      for (const state of entry.states) {
        expect((state.component as { __name?: string }).__name, `${entry.name} / ${state.name}`).toBe(entry.name)
      }
    }
  })
})
