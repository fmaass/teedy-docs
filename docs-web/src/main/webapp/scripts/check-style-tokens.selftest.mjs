#!/usr/bin/env node
// Asserts that the style token check still FIRES, and fires for the right reason.
//
// `npm run lint:tokens` proves the tree matches its baseline. Without this, a rule that
// stopped matching, a baseline comparison that stopped comparing, or a parser that crashed
// and reported nothing would look exactly as clean. Every case runs the real command as a
// child process on a throwaway project in a throwaway git repository, and requires the named
// failure, not just a non-zero exit: 1 means "violations found", 2 means "could not check".
import { execFile, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPTS = path.dirname(fileURLToPath(import.meta.url))
const CHECKER = path.join(SCRIPTS, 'check-style-tokens.mjs')
const CI_BASE = path.join(SCRIPTS, 'style-tokens/ci-base-revision.sh')
const APP = 'app'

// git exports GIT_DIR and friends to hooks. Inherited, they would point every git command
// below at the repository being pushed instead of at the throwaway one.
const ENV = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !/^(GIT_|GITHUB_|CI$|STYLE_BASELINE_|PUSH_BEFORE$)/.test(name)),
)
Object.assign(ENV, {
  GIT_CONFIG_GLOBAL: os.devNull,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Self Test',
  GIT_AUTHOR_EMAIL: 'selftest@example.invalid',
  GIT_COMMITTER_NAME: 'Self Test',
  GIT_COMMITTER_EMAIL: 'selftest@example.invalid',
})

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'style-tokens-'))
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }))

const WIDGET = `<template><div class="box" /></template>
<style scoped>
.box { padding: 1rem; border-radius: 4px; }
.box .inner { border-radius: 8px; }
.dot { margin: 2px; }
.dot { margin: 2px; }
</style>
`
const THEME = `body { margin: 0; color: var(--p-text-color); }
.old { font-size: 0.75rem; }
`
// Literals here are the definitions the rest of the tree is meant to reference.
const TOKENS = `:root { --teedy-tag-text: #ffffff; --teedy-radius: var(--p-content-border-radius, 6px); }
.demo { padding: 4px; }
@media (max-width: 333px) { .demo { font-size: 1rem; } }
`

class Project {
  constructor(name) {
    this.repo = path.join(tmp, name)
    this.root = path.join(this.repo, APP)
  }
  git(...args) {
    return execFileSync('git', args, { cwd: this.repo, env: ENV, encoding: 'utf8', stdio: 'pipe' }).trim()
  }
  write(file, content) {
    const target = path.join(this.root, file)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, content)
  }
  read(file) {
    return fs.readFileSync(path.join(this.root, file), 'utf8')
  }
  edit(file, from, to) {
    const before = this.read(file)
    if (!before.includes(from)) throw new Error(`self-test fixture ${file} does not contain ${from}`)
    this.write(file, before.replace(from, () => to))
  }
  commit(message) {
    this.git('add', '-A')
    this.git('commit', '-q', '--allow-empty', '-m', message)
    return this.git('rev-parse', 'HEAD')
  }
  run(args = [], env = {}) {
    return new Promise((resolve) => {
      execFile(
        process.execPath,
        [CHECKER, ...args],
        { cwd: this.root, env: { ...ENV, ...env }, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
        (error, stdout, stderr) => resolve({ code: error ? error.code : 0, out: stdout + stderr }),
      )
    })
  }
}

// A repository whose main carries sources but no baseline yet.
function bare(name) {
  const p = new Project(name)
  fs.mkdirSync(p.root, { recursive: true })
  p.git('init', '-q', '-b', 'main')
  p.write('src/Widget.vue', WIDGET)
  p.write('src/assets/teedy-theme.css', THEME)
  p.write('src/assets/teedy-tokens.css', TOKENS)
  p.commit('sources')
  p.git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  return p
}

// The normal state: origin/main carries the sources and the matching baseline.
async function established(name) {
  const p = bare(name)
  expect(await p.run(['--init']), 0)
  p.commit('baseline')
  p.git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  return p
}

const LABELS = ['new-violation', 'stale-entry', 'baseline-grew', 'cannot-check', 'base-unreadable']

// Requires the exit code, and exactly the given set of labelled findings.
function expect(result, code, ...labels) {
  const seen = LABELS.filter((label) => result.out.includes(`[${label}]`))
  const wanted = LABELS.filter((label) => labels.includes(label))
  if (result.code !== code || seen.join() !== wanted.join()) {
    throw new Error(
      `expected exit ${code} with [${wanted}], got exit ${result.code} with [${seen}]\n${result.out.trim()}`,
    )
  }
  return result
}
function expectText(result, ...texts) {
  for (const text of texts) {
    if (!result.out.includes(text)) throw new Error(`output does not mention ${JSON.stringify(text)}\n${result.out.trim()}`)
  }
}
function check(condition, message) {
  if (!condition) throw new Error(message)
}

const cases = []
const test = (name, body) => cases.push({ name, body })

// ── What each rule rejects and accepts ──
//
// Each line of a fixture that ends in `/* ! rule */` must be reported for that rule, at that
// line; every other line must not be reported at all.

const RULE_FIXTURE = `<script setup lang="ts">
const decoy = '<style>.x { color: #123456 }</style>'
</script>
<template><div style="padding: 3px">{{ decoy }}</div></template>
<style scoped>
/* .commented { color: #fff; padding: 4px; } */
.color {
  color: #fff; /* ! color */
  color: RED; /* ! color */
  color: rgb(0 0 0 / 50%); /* ! color */
  color: hsla(0, 0%, 0%, 0.5); /* ! color */
  color: oklch(0.5 0.1 20); /* ! color */
  color: CanvasText; /* ! color */
  background: no-repeat url("a.png") black; /* ! color */
  background: linear-gradient(to right, var(--p-surface-0), white); /* ! color */
  background: color-mix(in srgb, var(--p-primary-color) 15%, black); /* ! color */
  border: 1px solid var(--p-red-400, #f87171); /* ! color */
  color: var(--p-a, var(--p-b, #abc)); /* ! color */
  box-shadow: 0 4px 24px rgba(0, 0, 0, 0.08); /* ! color */
  text-shadow: 0 1px 2px #000; /* ! color */
  --local-scrim: rgba(0, 0, 0, 0.5); /* ! color */
  --local-ink: #1234; /* ! color */
  color: rgb(from #fff r g b / 50%); /* ! color */
  color: rgb(from red r g b); /* ! color */
  color: rgb(from rgb(0 0 0) r g b); /* ! color */
  color: rgb(from var(--teedy-brand, #fff) r g b); /* ! color */
  color: hsl(from var(--local-ink) h s l); /* ! color */
  color: transparent;
  color: currentColor;
  color: CURRENTCOLOR;
  color: inherit;
  color: var(--teedy-brand);
  color: var(--p-a, var(--teedy-b, transparent));
  color: rgb(from var(--teedy-brand) r g b / 50%);
  color: hsl(from var(--teedy-brand) h s calc(l + 10));
  color: oklch(FROM var(--p-primary-color) l c h);
  background: color-mix(in srgb, var(--p-primary-color) 15%, transparent);
  background: url("#fff.svg");
  background: url(#red);
  background: url(data:image/svg+xml;fill=#fff);
  border: 1px solid var(--p-content-border-color);
  content: "#fff red";
  white-space: nowrap;
  animation-name: red;
  font-family: Tan, "Snow";
  will-change: color;
  grid-area: gold;
}
.font {
  font-size: 14px; /* ! font-size */
  font-size: 0.875rem; /* ! font-size */
  font-size: .5em; /* ! font-size */
  font-size: small; /* ! font-size */
  font-size: larger; /* ! font-size */
  font-size: clamp(1rem, 2vw, 3rem); /* ! font-size */
  font-size: calc(var(--teedy-font-sm) + 1px); /* ! font-size */
  font-size: var(--teedy-font-sm, 12px); /* ! font-size */
  font-size: var(--my-size); /* ! font-size */
  font: 600 1rem/1.5 sans-serif; /* ! font-size */
  font: italic 14px "Segoe UI", sans-serif; /* ! font-size */
  font: var(--teedy-weight) 14px/var(--teedy-line) sans-serif; /* ! font-size */
  font: 600 var(--teedy-font-sm, 12px) sans-serif; /* ! font-size */
  font: medium serif; /* ! font-size */
  font: var(--teedy-weight) var(--teedy-size, medium) sans-serif; /* ! font-size */
  font: var(--teedy-weight) var(--teedy-size, var(--p-size, Larger)) sans-serif; /* ! font-size */
  font-size: normal; /* ! font-size */
  font-size: env(safe-area-inset-top); /* ! font-size */
  font-size: inherit;
  font-size: 100%;
  font-size: var(--teedy-font-sm);
  font-size: var(--p-font-size, var(--teedy-font-sm));
  font-size: calc(var(--teedy-font-sm) * 1.25);
  font: inherit;
  font: 600 var(--teedy-font-sm)/1.5 sans-serif;
  font: var(--teedy-weight) var(--teedy-size) sans-serif;
  font: var(--teedy-weight, 600) var(--teedy-size, var(--p-size)) sans-serif;
  font: 600 var(--teedy-font-sm)/20px "14px", sans-serif;
  font-weight: 600;
  line-height: 20px;
  letter-spacing: 1px;
}
.spacing {
  margin: 4px; /* ! spacing */
  margin: 0 auto 1rem; /* ! spacing */
  margin-right: -3px; /* ! spacing */
  MARGIN-TOP: 1REM; /* ! spacing */
  margin-inline-start: 0.25rem; /* ! spacing */
  margin-block: 1em; /* ! spacing */
  padding: 1rem !important; /* ! spacing */
  padding-inline-end: 2vw; /* ! spacing */
  gap: 0.5rem; /* ! spacing */
  row-gap: 1px; /* ! spacing */
  column-gap: 1px; /* ! spacing */
  grid-gap: 1px; /* ! spacing */
  padding: calc(100% - 1rem); /* ! spacing */
  padding: calc(1px * 4); /* ! spacing */
  padding: calc(1px*4); /* ! spacing */
  padding: max(var(--teedy-space-1), 3px); /* ! spacing */
  padding: var(--teedy-space-1, var(--p-x, 4px)); /* ! spacing */
  padding: var(--my-space); /* ! spacing */
  padding: normal; /* ! spacing */
  padding-bottom: env(safe-area-inset-bottom, 12px); /* ! spacing */
  padding-bottom: max(env(safe-area-inset-bottom, 1rem), var(--teedy-space-1)); /* ! spacing */
  padding-bottom: calc(env(safe-area-inset-bottom) + 4px); /* ! spacing */
  padding-bottom: env(keyboard-inset-height); /* ! spacing */
  padding: 0 0px 0.0rem;
  margin: 0 auto;
  margin: -0px;
  margin: revert-layer;
  padding: 5%;
  padding: var(--teedy-space-1) var(--p-space-2);
  padding: var( --teedy-space-1 , 0 );
  margin: calc(-1 * var(--teedy-space-1));
  margin: calc(100% - var(--teedy-space-1));
  margin: calc((var(--teedy-space-1) + var(--teedy-space-2)) / 2);
  gap: min(var(--teedy-space-1), 5%);
  gap: normal;
  row-gap: normal;
  gap: NORMAL var(--teedy-space-1);
  padding-bottom: env(safe-area-inset-bottom);
  padding-bottom: env(safe-area-inset-bottom, 0px);
  padding: 0 env(safe-area-inset-right, var(--teedy-space-1)) 0 env(safe-area-inset-left);
  padding-bottom: calc(env(safe-area-inset-bottom) + var(--teedy-space-1));
  padding-bottom: max(env(safe-area-inset-bottom, 0), var(--teedy-space-1));
  width: 12px;
  top: 4px;
  inset: 4px;
  border: 1px solid;
  border-width: 2px;
  outline-offset: 2px;
  --card-height: 400px;
}
.radius {
  border-radius: 4px; /* ! radius */
  border-radius: 999px; /* ! radius */
  border-radius: 0 0 4px 4px / 50%; /* ! radius */
  border-radius: var(--p-content-border-radius, 6px); /* ! radius */
  border-top-left-radius: 4px; /* ! radius */
  border-end-start-radius: 4px; /* ! radius */
  border-radius: env(safe-area-inset-top); /* ! radius */
  -webkit-border-radius: 4px; /* ! radius */
  border-radius: 0;
  border-radius: 50%;
  border-radius: var(--teedy-radius);
  border-radius: 0 var(--teedy-radius) / 50%;
}
/* stylelint-disable */
.disabled { padding: 7px; } /* ! spacing */
/* stylelint-enable */
@media (max-width: 641px) { .a { top: 0; } } /* ! breakpoint */
@media screen and (MIN-WIDTH:602PX) { .a { top: 0; } } /* ! breakpoint */
@media (width >= 601px) { .a { top: 0; } } /* ! breakpoint */
@media (400px <= width <= 700px) { .a { top: 0; } } /* ! breakpoint */
@media (max-width: 601px) { .a { top: 0; } } /* ! breakpoint */
@media (min-width: 640px) { .a { top: 0; } } /* ! breakpoint */
@media (max-width: 640px) and (max-width: 641px) { .a { top: 0; } } /* ! breakpoint */
@media (max-width: 640px) { .a { top: 0; } }
@media (min-width: 601px) and (max-width:1024px) { .a { top: 0; } }
@media print { .a { top: 0; } }
@media (prefers-reduced-motion: reduce) { .a { top: 0; } }
@media (min-height: 500px) { .a { top: 0; } }
@media (max-width: 640px) { .a { padding: 9px; } } /* ! spacing */
:global(.dark-mode) .a { top: 0; } /* ! partial-global */
::v-global(.dark-mode) .a { top: 0; } /* ! partial-global */
.a :global(.b) { top: 0; } /* ! partial-global */
:global(.a):hover { top: 0; } /* ! partial-global */
:global(.a)/**/.b { top: 0; } /* ! partial-global */
:global(.a) :deep(.b) { top: 0; } /* ! partial-global */
:is(:global(.a), .b) .c { top: 0; } /* ! partial-global */
:global(:global(.a) .b) { top: 0; } /* ! partial-global */
:global .a { top: 0; } /* ! partial-global */
:global(.a, .b) { top: 0; } /* ! partial-global */
.a, ::v-global(.b .c, .d) { top: 0; } /* ! partial-global */
.a, :global(.b) .c { top: 0; } /* ! partial-global */
.a,
/* why */ :global(.b) .c, /* ! partial-global */
.d { top: 0; }
@media (max-width: 1024px) { :global(.a) .b { top: 0; } } /* ! partial-global */
.a { :global(.b) & { top: 0; } } /* ! partial-global */
/* stylelint-disable-next-line */
:global(.a) .b { top: 0; } /* ! partial-global */
:global(.a .b > .c) { top: 0; }
::v-global(.a .b) { top: 0; }
/* why */ :global( .a ) /* why */ { top: 0; }
.a, :global(.b .c) { top: 0; }
@media (max-width: 1024px) { :global(.a .b) { top: 0; } }
.dark-mode .a :deep(.b) { top: 0; }
[title=":global(.a) b"] .c { top: 0; }
:global(.a), :global(.b) { top: 0; }
:global(:is(.a, .b) .c) { top: 0; }
:global([title="a, b"]) { top: 0; }
.a /* :global(.b) */ .c { top: 0; }
.a::after { content: ":global(.b) c"; }
</style>
<style>
.second-block { color: #010203; } /* ! color */
:global(.dark-mode) .a { top: 0; }
</style>
<style scoped>
:global(.dark-mode) .a { top: 0; } /* ! partial-global */
</style>
`
const RULES = ['color', 'font-size', 'spacing', 'radius', 'breakpoint', 'partial-global']

test('every rule rejects and accepts exactly the marked lines, at their original line', async () => {
  const p = await established('rules')
  p.write('src/views/Rules.vue', RULE_FIXTURE)
  const result = expect(await p.run(), 1, 'new-violation')
  const reported = [...result.out.matchAll(/^\[new-violation\] src\/views\/Rules\.vue:(\d+) teedy\/([a-z-]+) /gm)]
    .map(([, line, rule]) => `${line} ${rule}`)
  const marked = RULE_FIXTURE.split('\n').flatMap((text, index) => {
    const rule = text.match(/\/\* ! ([a-z-]+) \*\/$/)?.[1]
    return rule ? [`${index + 1} ${rule}`] : []
  })
  for (const rule of RULES) check(marked.some((m) => m.endsWith(` ${rule}`)), `fixture plants no ${rule} violation`)
  const describe = (entry) => `${entry}: ${RULE_FIXTURE.split('\n')[Number(entry.split(' ')[0]) - 1].trim()}`
  const missed = marked.filter((m) => !reported.includes(m)).map(describe)
  const spurious = reported.filter((r) => !marked.includes(r)).map(describe)
  check(!missed.length && !spurious.length, `missed:\n  ${missed.join('\n  ')}\nspurious:\n  ${spurious.join('\n  ')}`)
})

for (const [rule, css, violation] of [
  ['color', '.n { color: #fff; }', 'color: #fff'],
  ['font-size', '.n { font-size: 14px; }', 'font-size: 14px'],
  ['spacing', '.n { margin: 5px; }', 'margin: 5px'],
  ['radius', '.n { border-radius: 5px; }', 'border-radius: 5px'],
  ['breakpoint', '@media (max-width: 777px) { .n { top: 0; } }', '(max-width: 777px)'],
]) {
  test(`one new ${rule} violation in a stylesheet fails`, async () => {
    const p = await established(`new-${rule}`)
    p.write('src/assets/teedy-theme.css', `${THEME}${css}\n`)
    const result = expect(await p.run(), 1, 'new-violation')
    expectText(result, `[new-violation] src/assets/teedy-theme.css:3 teedy/${rule} `, violation)
    check(result.out.match(/\[new-violation\]/g).length === 1, `expected one finding\n${result.out}`)
  })
}

const PARTIAL = ':global(.dark-mode) .box { top: 0; }'

test('a partial :global() fails in a scoped block only, and names the selector', async () => {
  const p = await established('partial-global')
  p.edit('src/Widget.vue', '</style>', `.dot, ${PARTIAL}\n</style>`)
  const result = expect(await p.run(), 1, 'new-violation')
  expectText(result, 'src/Widget.vue:7 teedy/partial-global :global(.dark-mode) .box', 'Write the ancestor as a plain selector')
  check(result.out.match(/\[new-violation\]/g).length === 1, `expected one finding\n${result.out}`)
  p.edit('src/Widget.vue', '<style scoped>', '<style>')
  expect(await p.run(), 0)
})

test('no baseline excuses a partial :global()', async () => {
  const p = bare('partial-global-listed')
  p.edit('src/Widget.vue', '</style>', `${PARTIAL}\n</style>`)
  expect(await p.run(['--init']), 0)
  check(!snapshot(p).includes('partial-global'), 'the first baseline lists it')
  p.commit('baseline')
  p.git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  expect(await p.run(), 1, 'new-violation')
  expect(await p.run(['--prune']), 0)
  expect(await p.run(), 1, 'new-violation')
  // Listed by hand, and on the base revision as well, so that no growth gives it away.
  const entry = { rule: 'teedy/partial-global', violation: ':global(.dark-mode) .box', count: 1 }
  p.edit('style-baseline/src/Widget.vue.json', '[\n', `[\n${JSON.stringify(entry)},\n`)
  p.commit('listed')
  p.git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  expectText(expect(await p.run(), 2, 'cannot-check'), 'teedy/partial-global cannot be listed')
  expect(await p.run(['--prune']), 2, 'cannot-check')
})

// ── The baseline ──

test('positive control: an unchanged tree passes', async () => {
  const p = await established('clean')
  expect(await p.run(), 0)
  expect(await p.run([], { CI: 'true', STYLE_BASELINE_BASE: p.git('rev-parse', 'HEAD') }), 0)
})

test('positive control: moved lines, reordered rules and reformatting pass', async () => {
  const p = await established('moved')
  p.write(
    'src/Widget.vue',
    `<script setup>\nconst x = 1\n</script>\n\n\n<style scoped>\n.dot{margin:2px}\n\n.box\n  .inner {\n  border-radius:8px;\n}\n` +
      `.box {\n  /* why */\n  border-radius:  4px;\n  padding: /* inline */ 1rem;\n}\n.dot { margin: 2px }\n</style>\n`,
  )
  expect(await p.run(), 0)
})

test('swapping one violation for another under the same rule fails', async () => {
  const p = await established('swap')
  p.edit('src/Widget.vue', 'border-radius: 4px', 'border-radius: 5px')
  expectText(expect(await p.run(), 1, 'new-violation', 'stale-entry'), 'border-radius: 5px', 'border-radius: 4px')
})

test('swapping the selector of a violation fails', async () => {
  const p = await established('swap-selector')
  p.edit('src/Widget.vue', '.box .inner', '.box .other')
  expect(await p.run(), 1, 'new-violation', 'stale-entry')
})

test('moving a violation under a media query fails', async () => {
  const p = await established('swap-scope')
  p.edit('src/Widget.vue', '.box .inner { border-radius: 8px; }', '@media (max-width: 640px) { .box .inner { border-radius: 8px; } }')
  expect(await p.run(), 1, 'new-violation', 'stale-entry')
})

test('a swap with the baseline edited to match fails against the base revision', async () => {
  const p = await established('swap-edited')
  p.edit('src/Widget.vue', 'border-radius: 4px', 'border-radius: 5px')
  p.edit('style-baseline/src/Widget.vue.json', 'border-radius: 4px', 'border-radius: 5px')
  expectText(expect(await p.run(), 1, 'baseline-grew'), 'border-radius: 5px')
  p.commit('swap')
  expect(await p.run(), 1, 'baseline-grew')
})

test('one more copy of a known violation fails, with or without a raised count', async () => {
  const p = await established('multiplicity')
  p.edit('src/Widget.vue', '</style>', '.dot { margin: 2px; }\n</style>')
  expect(await p.run(), 1, 'new-violation')
  p.edit('style-baseline/src/Widget.vue.json', '"count":2', '"count":3')
  expect(await p.run(), 1, 'baseline-grew')
})

test('an entry whose violation is gone fails until it is pruned', async () => {
  const p = await established('gone')
  p.edit('src/Widget.vue', '.dot { margin: 2px; }\n', '')
  expectText(expect(await p.run(), 1, 'stale-entry'), 'margin: 2px')
  expect(await p.run(['--prune']), 0)
  expect(await p.run(), 0)
})

test('a deleted source file leaves stale entries, and pruning removes its baseline file', async () => {
  const p = await established('deleted')
  fs.rmSync(path.join(p.root, 'src/Widget.vue'))
  expect(await p.run(), 1, 'stale-entry')
  expect(await p.run(['--prune']), 0)
  check(!fs.existsSync(path.join(p.root, 'style-baseline/src/Widget.vue.json')), 'the baseline file survived')
  expect(await p.run(), 0)
})

test('pruning never admits a new violation', async () => {
  const p = await established('prune-only-removes')
  p.edit('src/Widget.vue', 'border-radius: 4px', 'border-radius: 5px')
  expect(await p.run(['--prune']), 0)
  check(!p.read('style-baseline/src/Widget.vue.json').includes('5px'), 'prune added an entry')
  expect(await p.run(), 1, 'new-violation')
})

test('a baseline pruned to nothing still counts as a baseline', async () => {
  const p = await established('empty')
  p.write('src/Widget.vue', '<template><i /></template>\n')
  p.write('src/assets/teedy-theme.css', 'body { margin: 0; }\n')
  expect(await p.run(['--prune']), 0)
  expect(await p.run(), 0)
  p.commit('all clean')
  p.git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  p.write('src/assets/teedy-theme.css', THEME)
  expect(await p.run(['--init']), 2, 'cannot-check')
  expect(await p.run(), 1, 'new-violation')
})

test('a deleted baseline fails instead of starting over', async () => {
  const p = await established('baseline-deleted')
  fs.rmSync(path.join(p.root, 'style-baseline'), { recursive: true })
  expect(await p.run(), 2, 'cannot-check')
  expect(await p.run(['--init']), 2, 'cannot-check')
})

test('branches that each fix a different file merge without a conflict', async () => {
  const p = await established('parallel')
  p.git('checkout', '-q', '-b', 'one')
  p.edit('src/Widget.vue', 'border-radius: 4px; ', '')
  expect(await p.run(['--prune']), 0)
  p.commit('one')
  p.git('checkout', '-q', '-b', 'two', 'main')
  p.edit('src/assets/teedy-theme.css', '0.75rem', 'inherit')
  expect(await p.run(['--prune']), 0)
  p.commit('two')
  p.git('merge', '-q', '-m', 'merge', 'one')
  expect(await p.run(), 0)
})

// ── The first baseline ──

test('the first baseline is written deterministically, then refused once it is committed', async () => {
  const p = bare('init')
  expect(await p.run(), 2, 'cannot-check')
  expect(await p.run(['--init']), 0)
  const first = snapshot(p)
  expectText(
    { out: first },
    '{"rule":"teedy/spacing","violation":".dot | margin: 2px","count":2}',
    '{"rule":"teedy/radius","violation":".box .inner | border-radius: 8px","count":1}',
  )
  check(first.includes('src/Widget.vue.json') && !first.includes('teedy-tokens'), `unexpected baseline:\n${first}`)
  // Listing everything the tree contains proves nothing until a base revision has the list too.
  expectText(expect(await p.run(), 2, 'base-unreadable'), 'has no style baseline')
  // Regenerating over a leftover file must give the same result as writing from nothing.
  p.write('style-baseline/src/Removed.vue.json', '[]\n')
  expect(await p.run(['--init']), 0)
  check(snapshot(p) === first, 'two runs of --init differ')
  p.commit('baseline')
  expect(await p.run(['--init']), 2, 'cannot-check')
  p.git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  expect(await p.run(['--init']), 2, 'cannot-check')
  check(snapshot(p) === first, 'a refused --init changed the baseline')
})

function snapshot(p) {
  const dir = path.join(p.root, 'style-baseline')
  return fs
    .readdirSync(dir, { recursive: true })
    .filter((f) => fs.statSync(path.join(dir, f)).isFile())
    .sort()
    .map((f) => `${f}\n${fs.readFileSync(path.join(dir, f), 'utf8')}`)
    .join('\n')
}

// ── Cannot check is never a verdict ──

const TEMPLATE = '<template><i /></template>\n'
for (const [name, file, content, reason] of [
  ['an unclosed CSS block', 'src/assets/broken.css', '.a { color: #fff; \n', 'Unclosed block'],
  ['an unclosed block in a component', 'src/Broken.vue', `${TEMPLATE}<style>\n.a { color: #fff;\n</style>\n`, 'Unclosed block'],
  ['a component that does not parse', 'src/Broken.vue', `<template><div></template>\n<style>\n.a { color: #fff; }\n</style>\n`, 'missing end tag'],
  ['a preprocessor style block', 'src/Broken.vue', `${TEMPLATE}<style lang="scss">\n.a { color: #fff; }\n</style>\n`, 'lang="scss"'],
  ['an external style block', 'src/Broken.vue', `${TEMPLATE}<style src="./other.css"></style>\n`, '<style src>'],
]) {
  test(`${name} is reported as unchecked, not as a violation`, async () => {
    const p = await established(`crash-${name.replace(/\W+/g, '-')}`)
    p.write(file, content)
    expectText(expect(await p.run(), 2, 'cannot-check'), `[cannot-check] ${file}`, reason)
    expect(await p.run(['--prune']), 2, 'cannot-check')
  })
}

test('an empty source tree, a broken baseline file and an unknown option are errors', async () => {
  const p = await established('unusable')
  expect(await p.run(['--update']), 2, 'cannot-check')
  const shard = p.read('style-baseline/src/Widget.vue.json')
  p.write('style-baseline/src/Widget.vue.json', '[{"rule":')
  expect(await p.run(), 2, 'cannot-check')
  p.write('style-baseline/src/Widget.vue.json', shard.replace('"count":2', '"count":-2'))
  expect(await p.run(), 2, 'cannot-check')
  p.write('style-baseline/src/Widget.vue.json', shard)
  fs.rmSync(path.join(p.root, 'src'), { recursive: true })
  expect(await p.run(), 2, 'cannot-check')
})

// ── The base revision ──

test('an unreadable base fails, in CI and on a workstation', async () => {
  const p = await established('no-base')
  p.git('update-ref', '-d', 'refs/remotes/origin/main')
  expectText(expect(await p.run(), 2, 'base-unreadable'), 'git fetch origin')
  expect(await p.run([], { CI: 'true' }), 2, 'base-unreadable')
  expect(await p.run(['--init']), 2, 'cannot-check')
  const missing = { STYLE_BASELINE_BASE: '1'.repeat(40) }
  expect(await p.run([], missing), 2, 'base-unreadable')
  expect(await p.run([], { STYLE_BASELINE_BASE: p.git('rev-parse', 'HEAD'), CI: 'true' }), 0)
})

test('the base is the merge base, so an entry fixed on main since is not a growth', async () => {
  const p = await established('merge-base')
  p.git('checkout', '-q', '-b', 'topic')
  p.git('checkout', '-q', 'main')
  p.edit('src/Widget.vue', 'border-radius: 4px; ', '')
  expect(await p.run(['--prune']), 0)
  p.commit('fixed on main')
  p.git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  p.git('checkout', '-q', 'topic')
  expect(await p.run(), 0)
})

test('inside a git hook the base is still the one of the checked tree', async () => {
  const p = await established('hook')
  p.edit('src/Widget.vue', 'border-radius: 4px', 'border-radius: 5px')
  p.edit('style-baseline/src/Widget.vue.json', 'border-radius: 4px', 'border-radius: 5px')
  // git sets these for hooks; with GIT_DIR alone it takes any directory for the top level.
  expect(await p.run([], { GIT_DIR: path.join(p.repo, '.git') }), 1, 'baseline-grew')
  expect(await p.run([], { GIT_DIR: '.git', GIT_PREFIX: '' }), 1, 'baseline-grew')
})

// Replays the shallow checkout a workflow run starts from, and returns the base revision the
// workflow resolves together with the verdict against it.
const ZEROS = '0'.repeat(40)
const UNKNOWN = '1'.repeat(40)
let replays = 0
async function replay(p, ref, event, { before = '', target = '' } = {}) {
  const clone = new Project(`replay-${++replays}`)
  fs.mkdirSync(clone.repo)
  clone.git('init', '-q')
  clone.git('remote', 'add', 'origin', `file://${p.repo}`)
  clone.git('fetch', '-q', '--no-tags', '--depth=1', 'origin', `+${ref}:refs/remotes/ci/ref`)
  clone.git('checkout', '-q', '--detach', 'refs/remotes/ci/ref')
  const env = { ...ENV, CI: 'true', GITHUB_EVENT_NAME: event, GITHUB_REF: ref, GITHUB_BASE_REF: target, PUSH_BEFORE: before }
  const base = execFileSync('bash', [CI_BASE], { cwd: clone.root, env, encoding: 'utf8', stdio: 'pipe' }).trim()
  return { base, result: await clone.run([], { CI: 'true', STYLE_BASELINE_BASE: base }) }
}
async function expectReplay(p, ref, event, options, base, code, ...labels) {
  const seen = await replay(p, ref, event, options)
  const what = `${event} of ${ref}`
  if (base) check(seen.base === base, `${what}: base is ${seen.base}, expected ${base}`)
  try {
    return expect(seen.result, code, ...labels)
  } catch (error) {
    throw new Error(`${what}: ${error.message}`)
  }
}
async function expectNoBase(p, ref, event, options, reason) {
  let seen
  try {
    seen = await replay(p, ref, event, options)
  } catch (error) {
    check(error.message.startsWith(`Command failed: bash ${CI_BASE}`), error.message)
    return expectText({ out: error.stderr }, reason)
  }
  throw new Error(`${event} of ${ref} with ${JSON.stringify(options)} resolved to ${seen.base}`)
}

// Swaps a listed value for an unlisted one, and lists it.
function grow(p) {
  p.edit('src/Widget.vue', 'border-radius: 4px', 'border-radius: 5px')
  p.edit('style-baseline/src/Widget.vue.json', 'border-radius: 4px', 'border-radius: 5px')
}
// What a pull request is checked out as: the merge of its branch into the target.
function pullRequest(p, number, target, topic) {
  p.git('checkout', '-q', '--detach', target)
  p.git('merge', '-q', '--no-ff', '-m', 'merge', topic)
  p.git('update-ref', `refs/pull/${number}/merge`, 'HEAD')
  return `refs/pull/${number}/merge`
}

test('CI finds the base of a pull request, a push to main, a tag and a manual run', async () => {
  const p = await established('events')
  const atMain = p.git('rev-parse', 'HEAD')
  p.git('checkout', '-q', '-b', 'topic')
  grow(p)
  p.commit('swap with matching baseline')
  const topic = p.commit('a second commit')
  p.git('checkout', '-q', 'main')
  p.write('README', 'main moved on')
  const mainTip = p.commit('main moved on')
  p.git('tag', '-a', '-m', 'release', 'v1.0.0')
  const pr = pullRequest(p, 7, 'main', 'topic')
  // Merging the topic unreviewed, as a push of two commits to main.
  p.git('checkout', '-q', '-b', 'pushed', 'main')
  p.git('merge', '-q', '-m', 'merged', 'topic')
  const pushed = p.git('rev-parse', 'HEAD')

  await expectReplay(p, pr, 'pull_request', { target: 'main' }, mainTip, 1, 'baseline-grew')
  await expectReplay(p, 'refs/heads/topic', 'workflow_dispatch', {}, atMain, 1, 'baseline-grew')
  await expectReplay(p, 'refs/heads/topic', 'push', { before: topic }, atMain, 1, 'baseline-grew')
  await expectReplay(p, 'refs/heads/topic', 'push', { before: ZEROS }, atMain, 1, 'baseline-grew')
  await expectReplay(p, 'refs/tags/v1.0.0', 'push', { before: ZEROS }, mainTip, 0)
  await expectReplay(p, 'refs/heads/main', 'workflow_dispatch', {}, mainTip, 0)
  p.git('update-ref', 'refs/heads/main', pushed)
  await expectReplay(p, 'refs/heads/main', 'push', { before: mainTip }, mainTip, 1, 'baseline-grew')
  for (const before of ['', ZEROS]) {
    await expectNoBase(p, 'refs/heads/main', 'push', { before }, `names no previous revision (PUSH_BEFORE='${before}')`)
  }
  await expectNoBase(p, 'refs/heads/main', 'push', { before: UNKNOWN }, `not our ref ${UNKNOWN}`)
  await expectNoBase(p, pr, 'pull_request', { target: 'release/none' }, 'refs/remotes/origin/release/none')
  await expectNoBase(p, pr, 'pull_request', { target: '' }, 'GITHUB_BASE_REF')
})

// ── A release line that has the baseline while main has none ──

// main and release/3.9 have both moved on since the fork, and main was merged once.
async function releaseLine(name) {
  const p = bare(name)
  p.git('checkout', '-q', '-b', 'release/3.9')
  expect(await p.run(['--init']), 0)
  p.commit('baseline')
  p.git('checkout', '-q', 'main')
  p.write('README', 'a fix')
  p.commit('a fix on main')
  p.git('checkout', '-q', 'release/3.9')
  p.git('merge', '-q', '-m', 'merge main', 'main')
  p.write('NOTES', 'release work')
  p.commit('release work')
  trackRemote(p)
  return p
}
function trackRemote(p) {
  for (const line of ['main', 'release/3.9']) p.git('update-ref', `refs/remotes/origin/${line}`, line)
}

test('a branch from a release line is compared with that line while main has no baseline', async () => {
  const p = await releaseLine('line-local')
  expect(await p.run(['--init']), 2, 'cannot-check')
  p.git('checkout', '-q', '-b', 'topic')
  expect(await p.run(), 0)
  grow(p)
  expect(await p.run(), 1, 'baseline-grew')
  p.commit('swap with matching baseline')
  expect(await p.run(), 1, 'baseline-grew')
  expect(await p.run(['--init']), 2, 'cannot-check')
})

test('a committed baseline cannot be written anew, whatever it would be compared with', async () => {
  const p = await releaseLine('line-only-main')
  const main = p.git('rev-parse', 'main')
  grow(p)
  const grown = snapshot(p)
  expect(await p.run(['--init'], { STYLE_BASELINE_BASE: main }), 2, 'cannot-check')
  p.git('update-ref', '-d', 'refs/remotes/origin/release/3.9')
  expect(await p.run(['--init']), 2, 'cannot-check')
  expect(await p.run(['--init'], { STYLE_BASELINE_BASE: main }), 2, 'cannot-check')
  check(snapshot(p) === grown, 'a refused --init changed the baseline')
  // Nor after deleting it from the working tree only.
  fs.rmSync(path.join(p.root, 'style-baseline'), { recursive: true })
  expect(await p.run(['--init']), 2, 'cannot-check')
})

test('CI rejects a raised count on a release line', async () => {
  const p = await releaseLine('line-count')
  const line = p.git('rev-parse', 'HEAD')
  p.git('checkout', '-q', '-b', 'fix/count')
  p.edit('src/Widget.vue', '</style>', '.dot { margin: 2px; }\n</style>')
  p.edit('style-baseline/src/Widget.vue.json', '"count":2', '"count":3')
  const raised = p.commit('one more copy, listed')
  const pr = pullRequest(p, 1, 'release/3.9', 'fix/count')
  const reason = `3 in the baseline, 2 at ${line}`
  expectText(await expectReplay(p, pr, 'pull_request', { target: 'release/3.9' }, line, 1, 'baseline-grew'), reason)
  p.git('update-ref', 'refs/heads/release/3.9', raised)
  expectText(await expectReplay(p, 'refs/heads/release/3.9', 'push', { before: line }, line, 1, 'baseline-grew'), reason)
})

test('merging a newer main into a release line still compares with the release line', async () => {
  const p = await releaseLine('line-sync')
  p.git('checkout', '-q', 'main')
  p.write('README', 'another fix')
  p.commit('another fix on main')
  // The line has since dropped an entry the topic still has, so its tip is not the base.
  p.git('checkout', '-q', '-b', 'topic', 'release/3.9')
  p.git('checkout', '-q', 'release/3.9')
  p.edit('src/Widget.vue', '.dot { margin: 2px; }\n', '')
  expect(await p.run(['--prune']), 0)
  p.commit('fixed on the line')
  trackRemote(p)
  p.git('checkout', '-q', 'topic')
  p.git('merge', '-q', '-m', 'merge main', 'main')
  expect(await p.run(), 0)
  grow(p)
  expect(await p.run(), 1, 'baseline-grew')
})

test('an entry a later release line has dropped cannot be listed there again', async () => {
  const p = await releaseLine('line-later')
  p.git('checkout', '-q', '-b', 'release/4.0')
  const list = 'style-baseline/src/Widget.vue.json'
  const [source, listed] = [p.read('src/Widget.vue'), p.read(list)]
  p.edit('src/Widget.vue', 'border-radius: 4px; ', '')
  expect(await p.run(['--prune']), 0)
  const line = p.commit('fixed on the later line')
  p.git('update-ref', 'refs/remotes/origin/release/4.0', 'HEAD')
  p.git('checkout', '-q', '-b', 'fix/again')
  p.write('src/Widget.vue', source)
  p.write(list, listed)
  p.commit('bring it back')
  expect(await p.run(), 1, 'baseline-grew')
  await expectReplay(p, 'refs/heads/fix/again', 'push', { before: ZEROS }, line, 1, 'baseline-grew')
})

test('a shallow clone that lacks the common history fails', async () => {
  const p = await releaseLine('line-shallow')
  p.git('checkout', '-q', '-b', 'topic')
  p.commit('on the topic')
  const clone = new Project('line-shallow-clone')
  fs.mkdirSync(clone.repo)
  clone.git('init', '-q')
  clone.git('fetch', '-q', '--depth=1', `file://${p.repo}`, 'topic:topic', '+release/3.9:refs/remotes/origin/release/3.9')
  clone.git('checkout', '-q', 'topic')
  expectText(expect(await clone.run(), 2, 'base-unreadable'), 'no common history', '--unshallow')
})

test('CI compares every kind of event on a release line with a revision that has the baseline', async () => {
  const p = await releaseLine('line-events')
  const line = p.git('rev-parse', 'HEAD')
  p.git('checkout', '-q', '-b', 'fix/clean')
  p.write('NOTES', 'more work')
  const clean = p.commit('nothing listed')
  p.git('checkout', '-q', '-b', 'fix/grown', 'release/3.9')
  grow(p)
  const grown = p.commit('swap with matching baseline')
  const grew = [1, 'baseline-grew']

  await expectReplay(p, pullRequest(p, 1, 'release/3.9', 'fix/clean'), 'pull_request', { target: 'release/3.9' }, line, 0)
  await expectReplay(p, pullRequest(p, 2, 'release/3.9', 'fix/grown'), 'pull_request', { target: 'release/3.9' }, line, ...grew)
  await expectReplay(p, 'refs/heads/fix/clean', 'push', { before: ZEROS }, line, 0)
  await expectReplay(p, 'refs/heads/fix/grown', 'push', { before: ZEROS }, line, ...grew)
  await expectReplay(p, 'refs/heads/fix/grown', 'push', { before: line }, line, ...grew)
  await expectReplay(p, 'refs/heads/fix/grown', 'workflow_dispatch', {}, line, ...grew)
  await expectReplay(p, 'refs/heads/release/3.9', 'workflow_dispatch', {}, line, 0)
  p.git('tag', '-a', '-m', 'release', 'v3.9.0', line)
  p.git('tag', '-a', '-m', 'release', 'v3.9.1', grown)
  await expectReplay(p, 'refs/tags/v3.9.0', 'push', { before: ZEROS }, line, 0)
  await expectReplay(p, 'refs/tags/v3.9.1', 'push', { before: ZEROS }, line, ...grew)
  // A new line is compared with the one it left, not with itself.
  p.git('update-ref', 'refs/heads/release/4.0', grown)
  await expectReplay(p, 'refs/heads/release/4.0', 'push', { before: ZEROS }, line, ...grew)
  p.git('update-ref', '-d', 'refs/heads/release/4.0')
  await expectNoBase(p, 'refs/heads/release/3.9', 'push', { before: '' }, "names no previous revision (PUSH_BEFORE='')")
  await expectNoBase(p, 'refs/heads/release/3.9', 'push', { before: UNKNOWN }, `not our ref ${UNKNOWN}`)
  p.git('update-ref', 'refs/heads/release/3.9', clean)
  await expectReplay(p, 'refs/heads/release/3.9', 'push', { before: line }, line, 0)
  p.git('update-ref', 'refs/heads/release/3.9', grown)
  await expectReplay(p, 'refs/heads/release/3.9', 'push', { before: line }, line, ...grew)
})

test('a baseline removed from its release line and listed anew is not accepted', async () => {
  const p = await releaseLine('line-restart')
  p.git('rm', '-rq', `${APP}/style-baseline`)
  const removed = p.commit('drop the baseline')
  p.edit('src/Widget.vue', 'border-radius: 4px', 'border-radius: 5px')
  expect(await p.run(['--init']), 2, 'cannot-check')
  p.git('update-ref', 'refs/remotes/origin/release/3.9', 'HEAD')
  // With the removal on the line, no revision in sight has a list: one can be written, but
  // the check accepts it neither here nor in CI. The way back is to restore the old one.
  expect(await p.run(['--init']), 0)
  expect(await p.run(), 2, 'base-unreadable')
  p.commit('list everything anew')
  await expectReplay(p, 'refs/heads/release/3.9', 'push', { before: removed }, removed, 2, 'base-unreadable')
})

test('main receives its first baseline from the release line, and only without additions', async () => {
  const p = await releaseLine('line-to-main')
  const line = p.git('rev-parse', 'release/3.9')
  const main = p.git('rev-parse', 'main')
  p.git('checkout', '-q', '-b', 'topic')
  grow(p)
  const grown = p.commit('swap with matching baseline')

  await expectReplay(p, pullRequest(p, 1, 'main', 'release/3.9'), 'pull_request', { target: 'main' }, main, 0)
  await expectReplay(p, pullRequest(p, 2, 'main', 'topic'), 'pull_request', { target: 'main' }, main, 1, 'baseline-grew')
  const merged = (topic) => p.git('commit-tree', `${topic}^{tree}`, '-p', main, '-p', topic, '-m', 'merge')
  const squashed = (topic) => p.git('commit-tree', `${topic}^{tree}`, '-p', main, '-m', 'squash')
  for (const [tip, code, ...labels] of [
    [merged(line), 0],
    [squashed(line), 0],
    [line, 0],
    [merged(grown), 1, 'baseline-grew'],
    [squashed(grown), 1, 'baseline-grew'],
  ]) {
    p.git('checkout', '-q', '--detach', tip)
    expect(await p.run(), code, ...labels)
    p.git('update-ref', 'refs/heads/main', tip)
    await expectReplay(p, 'refs/heads/main', 'push', { before: main }, main, code, ...labels)
  }

  // From then on main is compared with itself, whether or not the release line still exists.
  const first = squashed(line)
  p.git('update-ref', 'refs/heads/main', first)
  p.git('update-ref', 'refs/remotes/origin/main', first)
  p.git('update-ref', '-d', 'refs/heads/release/3.9')
  p.git('update-ref', '-d', 'refs/remotes/origin/release/3.9')
  p.git('checkout', '-q', '-b', 'later', first)
  expect(await p.run(['--init']), 2, 'cannot-check')
  expect(await p.run(), 0)
  grow(p)
  expect(await p.run(), 1, 'baseline-grew')
  const later = p.commit('swap with matching baseline')
  await expectReplay(p, pullRequest(p, 3, 'main', 'later'), 'pull_request', { target: 'main' }, first, 1, 'baseline-grew')
  p.git('update-ref', 'refs/heads/main', later)
  await expectReplay(p, 'refs/heads/main', 'push', { before: first }, first, 1, 'baseline-grew')
  // Without the release line there is nothing a first baseline could be compared with.
  p.git('update-ref', 'refs/heads/main', first)
  await expectReplay(p, 'refs/heads/main', 'push', { before: main }, main, 2, 'base-unreadable')
})

// ── Run ──

let failed = 0
const queue = [...cases]
async function worker() {
  for (let next = queue.shift(); next; next = queue.shift()) {
    try {
      await next.body()
      console.log(`ok   ${next.name}`)
    } catch (error) {
      failed++
      console.error(`FAIL ${next.name}\n     ${String(error.message).replaceAll('\n', '\n     ')}`)
    }
  }
}
await Promise.all(Array.from({ length: 4 }, worker))
console.log(`style token self-test: ${cases.length - failed} passed, ${failed} failed.`)
process.exit(failed || !cases.length ? 1 : 0)
