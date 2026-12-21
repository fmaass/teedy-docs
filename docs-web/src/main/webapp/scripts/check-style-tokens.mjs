#!/usr/bin/env node
// Rejects new hard-coded colours, font sizes, spacing, radii and breakpoints in the
// stylesheets and in the style blocks of the components, and selectors in scoped blocks that
// Vue compiles to something else because a part of them is lost to `:global()`.
//
// The violations that predate the check are listed in style-baseline/, one file per source
// file. The tree must match that list exactly, and the list must not contain anything the
// base revision's list does not. The second comparison is what makes it shrink-only: without
// it, editing the list along with the code would admit any new value. A partial `:global()` is
// never listed.
//
//   check-style-tokens.mjs           compare the tree with the baseline, and that with the base
//   check-style-tokens.mjs --prune   drop the entries whose violation is gone, add nothing
//   check-style-tokens.mjs --init    write the first baseline; refused once HEAD or the base has one
//
// The base revision is STYLE_BASELINE_BASE when set (CI resolves it per event, see
// style-tokens/ci-base-revision.sh), otherwise the nearest revision that is on origin/main or
// an origin/release/* branch. A base without a baseline is an error, because nothing would be
// compared; for the one exception see FIRST_LINE.
//
// Exit codes: 0 clean, 1 violations, 2 the check could not be carried out.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import stylelint from 'stylelint'
import { parse } from 'vue/compiler-sfc'
import { partialGlobalRule, plugins, ruleNames } from './style-tokens/rules.mjs'

const BASELINE = 'style-baseline'
// Marks a baseline that exists, even after its last entry is gone. Without it, the state
// "everything fixed" would look like "no baseline yet", which accepts anything.
const MANIFEST = 'manifest.json'
const MANIFEST_CONTENT = '{"format":1}\n'
const TOKEN_DEFINITIONS = 'src/assets/teedy-tokens.css'
// The line that got the first baseline, while main had none. The change that brings it to main
// finds nothing on main to be compared with, so it is compared with this line instead.
const FIRST_LINE = 'refs/remotes/origin/release/3.9'

const FETCH_HINT =
  "On a workstation, run git fetch origin '+refs/heads/main:refs/remotes/origin/main' '+refs/heads/release/*:refs/remotes/origin/release/*', with --unshallow in a shallow clone, or name a revision in STYLE_BASELINE_BASE."

class CannotCheck extends Error {}
class BaseUnreadable extends Error {}

const byCodePoint = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
const listFiles = (dir) =>
  fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name).split(path.sep).join('/'))
    .sort(byCodePoint)

// ── Violations: key -> { file, rule, violation, count, lines } ──

const keyOf = (file, rule, violation) => [file, rule, violation].join('\0')

function add(entries, file, rule, violation, count, line) {
  const key = keyOf(file, rule, violation)
  const entry = entries.get(key) ?? { file, rule, violation, count: 0, lines: [] }
  entry.count += count
  if (line) entry.lines.push(line)
  entries.set(key, entry)
}

function styleBlocks(file) {
  const source = fs.readFileSync(file, 'utf8')
  if (file.endsWith('.css')) return [{ code: source, scoped: false }]
  // Padding keeps each block at its original line.
  const { descriptor, errors } = parse(source, { filename: file, pad: 'line', sourceMap: false })
  if (errors.length) throw new CannotCheck(`${file}: ${errors[0].message}`)
  return descriptor.styles.map((block) => {
    if (block.src) throw new CannotCheck(`${file}: <style src> is not supported, import the stylesheet instead`)
    if (block.lang && block.lang !== 'css') throw new CannotCheck(`${file}: <style lang="${block.lang}"> is not supported`)
    return { code: block.content, scoped: Boolean(block.scoped) }
  })
}

async function scan() {
  const files = fs.existsSync('src')
    ? listFiles('src').filter((file) => /\.(?:css|vue)$/.test(file) && file !== TOKEN_DEFINITIONS)
    : []
  const found = new Map()
  const blocks = files.flatMap((file) => styleBlocks(file).map((block) => ({ file, ...block })))
  if (!blocks.length) throw new CannotCheck('no stylesheet or style block found under src')
  const config = (rules) => ({ plugins, rules: Object.fromEntries(rules.map((rule) => [rule, true])) })
  const unscopedConfig = config(ruleNames)
  const scopedConfig = config([...ruleNames, partialGlobalRule])
  const reports = await Promise.all(
    // An inline disable comment would be a way around the baseline.
    blocks.map(({ code, scoped }) =>
      stylelint.lint({ code, config: scoped ? scopedConfig : unscopedConfig, ignoreDisables: true }),
    ),
  )
  reports.forEach(({ results }, index) => {
    const { file } = blocks[index]
    const [result] = results
    const broken = [
      ...result.warnings.filter(({ rule }) => !ruleNames.includes(rule) && rule !== partialGlobalRule),
      ...result.parseErrors,
      ...result.invalidOptionWarnings,
    ]
    if (broken.length) throw new CannotCheck(`${file}:${broken[0].line ?? 1}: ${broken[0].text}`)
    for (const { rule, text, line } of result.warnings) {
      // stylelint appends the rule name to every message.
      add(found, file, rule, text.replace(` (${rule})`, () => ''), 1, line)
    }
  })
  return { found, files: files.length }
}

// ── Baseline files ──

function readShard(entries, shard, content) {
  const invalid = (why) => new CannotCheck(`${BASELINE}/${shard}: ${why}`)
  let list
  try {
    list = JSON.parse(content)
  } catch (error) {
    throw invalid(error.message)
  }
  if (!Array.isArray(list)) throw invalid('not a list')
  for (const { rule, violation, count } of list.map((entry) => entry ?? {})) {
    if (rule === partialGlobalRule) throw invalid(`${rule} cannot be listed, correct the selector instead`)
    if (!ruleNames.includes(rule) || typeof violation !== 'string' || !Number.isInteger(count) || count < 1) {
      throw invalid('malformed entry')
    }
    add(entries, shard.replace(/\.json$/, ''), rule, violation, count)
  }
}

const isShard = (name) => name.endsWith('.json') && name !== MANIFEST

function readBaseline() {
  if (!fs.existsSync(path.join(BASELINE, MANIFEST))) {
    throw new CannotCheck(`${BASELINE}/${MANIFEST} is missing. Restore the baseline from the base revision; only a tree whose base never had one may run npm run lint:tokens:init`)
  }
  const entries = new Map()
  for (const file of listFiles(BASELINE)) {
    const name = file.slice(BASELINE.length + 1)
    if (isShard(name)) readShard(entries, name, fs.readFileSync(file, 'utf8'))
  }
  return entries
}

// One entry per line, sorted, so that branches fixing different violations merge cleanly.
function serialise(entries) {
  const lines = entries
    .sort((a, b) => byCodePoint(a.rule, b.rule) || byCodePoint(a.violation, b.violation))
    .map(({ rule, violation, count }) => JSON.stringify({ rule, violation, count }))
  return `[\n${lines.join(',\n')}\n]\n`
}

function writeBaseline(entries) {
  fs.rmSync(BASELINE, { recursive: true, force: true })
  fs.mkdirSync(BASELINE)
  fs.writeFileSync(path.join(BASELINE, MANIFEST), MANIFEST_CONTENT)
  const byFile = Map.groupBy(entries, ({ file }) => file)
  for (const [file, list] of byFile) {
    const target = path.join(BASELINE, `${file}.json`)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, serialise(list))
  }
}

// ── Base revision ──

// git sets GIT_DIR for hooks, and then takes the current directory for the top of the
// repository: the baseline would be looked up in the wrong place and appear to be absent.
const GIT_ENV = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
const git = (args, options) =>
  execFileSync('git', args, { env: GIT_ENV, stdio: 'pipe', maxBuffer: 64 * 1024 * 1024, ...options })

const resolveCommit = (name) =>
  git(['rev-parse', '--verify', '--end-of-options', `${name}^{commit}`]).toString().trim()

// With several commits git takes the best base among all of them.
function mergeBase(...commits) {
  try {
    return git(['merge-base', 'HEAD', ...commits]).toString().trim()
  } catch (error) {
    // git says nothing at all when there is no common commit.
    if (error.status === 1 && !error.stderr.length) throw new Error(`HEAD has no common history with ${commits.join(', ')}`)
    throw error
  }
}

function readBaselineAt(revision) {
  const tree = git(['ls-tree', '-r', '-z', revision, '--', BASELINE]).toString().split('\0').filter(Boolean)
  if (!tree.length) return null
  const shards = tree
    .map((line) => line.match(/^\d+ blob ([\da-f]+)\t(.+)$/s))
    .filter(Boolean)
    .map(([, object, file]) => ({ object, name: file.slice(BASELINE.length + 1) }))
    .filter(({ name }) => isShard(name))
  const entries = new Map()
  let blobs = git(['cat-file', '--batch'], { input: shards.map(({ object }) => `${object}\n`).join('') })
  for (const { object, name } of shards) {
    const header = blobs.subarray(0, blobs.indexOf('\n')).toString()
    const size = Number(header.match(/^[\da-f]+ blob (\d+)$/)?.[1] ?? Number.NaN)
    if (!header.startsWith(object) || Number.isNaN(size)) throw new Error(`cannot read ${name}`)
    const start = header.length + 1
    readShard(entries, name, blobs.subarray(start, start + size).toString())
    blobs = blobs.subarray(start + size + 1)
  }
  return entries
}

function nearestRevisionOnALine() {
  const lines = git(['for-each-ref', '--format=%(refname)', 'refs/remotes/origin/main', 'refs/remotes/origin/release/'])
    .toString()
    .split('\n')
    .filter(Boolean)
  if (!lines.length) throw new Error('there is no origin/main and no origin/release/* branch')
  return mergeBase(...lines)
}

// Where the tree left the first line; or, when it was squashed and shares no such history,
// that line itself.
function firstLineRevisions() {
  if (!git(['for-each-ref', '--format=%(refname)', FIRST_LINE]).toString().trim()) return []
  return [mergeBase(FIRST_LINE), resolveCommit(FIRST_LINE)]
}

// Returns the baseline to compare with and its revision, or null entries when there is none.
function readBase() {
  const inCi = Boolean(process.env.CI) && process.env.CI !== 'false'
  let revision = process.env.STYLE_BASELINE_BASE
  if (!revision && inCi) throw new BaseUnreadable('STYLE_BASELINE_BASE is not set')
  try {
    revision = resolveCommit(revision || nearestRevisionOnALine())
    const entries = readBaselineAt(revision)
    if (entries) return { revision, entries }
    for (const other of firstLineRevisions()) {
      const first = readBaselineAt(other)
      if (first) return { revision: other, entries: first }
    }
    return { revision, entries: null }
  } catch (error) {
    const detail = error.stderr?.toString().trim() || error.message
    throw new BaseUnreadable(`cannot read the baseline of ${revision || 'the base revision'}: ${detail}. ${FETCH_HINT}`)
  }
}

// ── Commands ──

const totals = (entries) =>
  ruleNames
    .map((rule) => {
      const count = [...entries.values()].reduce((sum, entry) => sum + (entry.rule === rule ? entry.count : 0), 0)
      return `${rule.replace('teedy/', '')} ${count}`
    })
    .join(', ')

async function init() {
  // Asked first, because the base can be unreadable or lack a baseline that is committed here.
  if (readBaselineAt('HEAD')) {
    throw new CannotCheck('HEAD already has a baseline, which may only shrink. Use npm run lint:tokens:prune')
  }
  const base = readBase()
  if (base.entries) {
    throw new CannotCheck(`the base revision ${base.revision} already has a baseline, which may only shrink. Use npm run lint:tokens:prune`)
  }
  const { found } = await scan()
  writeBaseline([...found.values()].filter(({ rule }) => ruleNames.includes(rule)))
  console.log(`Wrote the first baseline: ${totals(found)}.`)
  return 0
}

async function prune() {
  const { found } = await scan()
  const baseline = readBaseline()
  const kept = new Map()
  let dropped = 0
  for (const [key, entry] of baseline) {
    const count = Math.min(entry.count, found.get(key)?.count ?? 0)
    dropped += entry.count - count
    if (count) kept.set(key, { ...entry, count })
  }
  writeBaseline([...kept.values()])
  console.log(`Removed ${dropped} entries from the baseline. Left: ${totals(kept)}.`)
  return 0
}

async function check() {
  const { found, files } = await scan()
  const baseline = readBaseline()
  let failures = 0
  const broken = new Set()
  const fail = (label, where, entry, detail) => {
    failures++
    console.error(`[${label}] ${where} ${entry.rule} ${entry.violation}${detail ? ` (${detail})` : ''}`)
  }
  for (const [key, entry] of found) {
    const allowed = baseline.get(key)?.count ?? 0
    if (entry.count <= allowed) continue
    broken.add(entry.rule)
    for (const line of entry.lines) {
      fail('new-violation', `${entry.file}:${line}`, entry, allowed && `${entry.count} found, ${allowed} in the baseline`)
    }
  }
  if (broken.delete(partialGlobalRule)) {
    console.error('Vue replaces the whole selector with the first one inside :global(). Write the ancestor as a plain selector (.dark-mode .x), or put all of it inside :global(), and give each selector of a list its own.')
  }
  if (broken.size) console.error('Use a --teedy-* or --p-* token, or a breakpoint from scripts/style-tokens/breakpoints.mjs.')
  let stale = false
  for (const [key, entry] of baseline) {
    const present = found.get(key)?.count ?? 0
    if (present >= entry.count) continue
    stale = true
    fail('stale-entry', entry.file, entry, `${present} found, ${entry.count} in the baseline`)
  }
  if (stale) console.error('The violation is gone. Run npm run lint:tokens:prune and commit the result.')

  let status = 0
  let comparison
  try {
    const base = readBase()
    if (!base.entries) {
      throw new BaseUnreadable(`the base revision ${base.revision} has no style baseline to compare this one with. ${FETCH_HINT}`)
    }
    comparison = `no larger than at ${base.revision}`
    let grew = false
    for (const [key, entry] of baseline) {
      const before = base.entries.get(key)?.count ?? 0
      if (entry.count <= before) continue
      grew = true
      fail('baseline-grew', entry.file, entry, `${entry.count} in the baseline, ${before} at ${base.revision}`)
    }
    if (grew) console.error('The baseline may only shrink. Replace the hard-coded value instead of listing it.')
  } catch (error) {
    if (!(error instanceof BaseUnreadable)) throw error
    console.error(`[base-unreadable] ${error.message}`)
    status = 2
  }
  if (failures) status ||= 1
  if (!status) console.log(`Style tokens: ${files} files match the baseline (${totals(found)}); baseline ${comparison}.`)
  return status
}

const commands = { '': check, '--prune': prune, '--init': init }
try {
  const option = process.argv.slice(2).join(' ')
  if (!Object.hasOwn(commands, option)) throw new CannotCheck(`unknown option ${option}`)
  process.exitCode = await commands[option]()
} catch (error) {
  const label = error instanceof BaseUnreadable ? 'base-unreadable' : 'cannot-check'
  console.error(`[${label}] ${error instanceof CannotCheck || error instanceof BaseUnreadable ? error.message : error.stack}`)
  process.exitCode = 2
}
