import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const CLIENT_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/client.js')

/** Delegating hooks so client.js's factory-time destructuring routes into the active render harness. */
function makeHookDelegate() {
  let active = null
  const call = (name, ...args) => {
    if (!active) throw new Error(`hook ${name} called outside harness render`)
    return active[name](...args)
  }
  return {
    setActive(h) { active = h },
    Fragment: Symbol('React.Fragment'),
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: (...a) => call('useState', ...a),
    useEffect: (...a) => call('useEffect', ...a),
    useMemo: (...a) => call('useMemo', ...a),
    useCallback: (...a) => call('useCallback', ...a),
    useRef: (...a) => call('useRef', ...a),
    useId: (...a) => call('useId', ...a),
  }
}

function createHarness(delegate) {
  const stateSlots = []
  const memoSlots = []
  const effectSlots = []
  let pendingEffects = []
  let cursor = 0

  const depsChanged = (prev, next) => {
    if (!prev || !next || prev.length !== next.length) return true
    return prev.some((v, i) => !Object.is(v, next[i]))
  }

  const api = {
    useState(init) {
      const idx = cursor++
      if (stateSlots.length <= idx) stateSlots[idx] = typeof init === 'function' ? init() : init
      const setState = next => {
        stateSlots[idx] = typeof next === 'function' ? next(stateSlots[idx]) : next
      }
      return [stateSlots[idx], setState]
    },
    useRef(init) {
      const idx = cursor++
      if (!memoSlots[idx]) memoSlots[idx] = { current: init }
      return memoSlots[idx]
    },
    useId() {
      const idx = cursor++
      if (!memoSlots[idx]) memoSlots[idx] = `h-id-${idx}`
      return memoSlots[idx]
    },
    useMemo(fn, deps) {
      const idx = cursor++
      const prev = memoSlots[idx]
      if (!prev || depsChanged(prev.deps, deps)) {
        memoSlots[idx] = { value: fn(), deps: [...(deps ?? [])] }
      }
      return memoSlots[idx].value
    },
    useCallback(fn, deps) {
      return api.useMemo(() => fn, deps)
    },
    useEffect(fn, deps) {
      const idx = cursor++
      const prev = effectSlots[idx]
      if (!prev || depsChanged(prev.deps, deps)) {
        effectSlots[idx] = { deps: [...(deps ?? [])], cleanup: prev?.cleanup ?? null }
        pendingEffects.push(() => {
          const prevCleanup = effectSlots[idx]?.cleanup
          if (prevCleanup) prevCleanup()
          const cleanup = fn()
          if (effectSlots[idx]) {
            effectSlots[idx].cleanup = typeof cleanup === 'function' ? cleanup : null
          }
        })
      }
    },
  }

  let lastComponent
  let lastProps

  function render(Component, props) {
    lastComponent = Component
    lastProps = props
    return renderNow()
  }

  function renderNow() {
    cursor = 0
    pendingEffects = []
    delegate.setActive(api)
    let result
    try {
      result = lastComponent(lastProps)
    } finally {
      delegate.setActive(null)
    }
    const toRun = pendingEffects
    pendingEffects = []
    for (const runEffect of toRun) runEffect()
    return result
  }

  return {
    render,
    rerender: () => renderNow(),
    dispose() {
      for (const s of effectSlots) if (s?.cleanup) s.cleanup()
    },
  }
}

function makeFakeTimers() {
  let nextId = 1
  const tasks = new Map()
  return {
    tasks,
    setTimeout(fn, ms) {
      const id = nextId++
      tasks.set(id, { fn, ms })
      return id
    },
    clearTimeout(id) {
      tasks.delete(id)
    },
    runAll() {
      const batch = [...tasks.values()]
      tasks.clear()
      for (const t of batch) t.fn()
      return batch.map(t => t.ms)
    },
  }
}

function loadClientModule(delegate, clipboardWrites = [], timers = makeFakeTimers()) {
  const code = fs.readFileSync(CLIENT_FILE, 'utf8')
  let registered
  const context = vm.createContext({
    window: {
      __ModuleLoader__: {
        load(entry) { registered = entry },
      },
    },
    navigator: {
      clipboard: {
        writeText: async (text) => { clipboardWrites.push(text); return true },
      },
    },
    Set,
    Map,
    Object,
    Array,
    String,
    Number,
    Boolean,
    Promise,
    Error,
    RegExp,
    encodeURIComponent,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
  })
  vm.runInContext(code, context, { filename: CLIENT_FILE })
  return registered
}

function MockMarkdownText() {
  return null
}

function mountClient({ clipboardWrites = [], configFormsMock, remoteApi, primitives } = {}) {
  const delegate = makeHookDelegate()
  const timers = makeFakeTimers()
  const entry = loadClientModule(delegate, clipboardWrites, timers)
  const resolvedPrimitives = primitives !== undefined ? primitives : { MarkdownText: MockMarkdownText }
  const plugin = entry.factory(mod => mod === 'react' ? delegate : resolvedPrimitives)

  const slotRegistrations = []
  let localeRegistered = null

  const ctx = {
    configForms: configFormsMock,
    effect(fn) {
      fn()
      return () => {}
    },
    locale: {
      register(ns, dicts) {
        localeRegistered = { ns, dicts }
        return () => {}
      },
    },
    slots: {
      inject(_owner, cb) {
        cb()
        return () => {}
      },
      register(spec, component) {
        slotRegistrations.push({ spec, component })
        return () => {}
      },
    },
    get(key) {
      if (key === 'remote') return remoteApi?.remote
      if (key === 'remote.sessionAddressing') return remoteApi?.api
      return undefined
    },
  }

  plugin.apply(ctx)
  return {
    plugin,
    localeRegistered,
    slotRegistrations,
    timers,
    createHarness: () => createHarness(delegate),
  }
}

function walkTree(node, visit, seen = new Set()) {
  if (node === null || node === undefined || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const item of node) walkTree(item, visit, seen)
    return
  }
  if (seen.has(node)) return
  seen.add(node)
  visit(node)
  if (typeof node.type === 'function') {
    walkTree(node.type(node.props), visit, seen)
    return
  }
  for (const k of node.children ?? []) walkTree(k, visit, seen)
}

function findAll(node, predicate) {
  const out = []
  walkTree(node, (n) => { if (predicate(n)) out.push(n) })
  return out
}

function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  return (node.children ?? []).map(textOf).join('')
}

async function flushAsync() {
  await new Promise(resolve => setTimeout(resolve, 0))
  await new Promise(resolve => setTimeout(resolve, 0))
}

function defaultSettingsSnapshot() {
  return {
    status: 'ready',
    writable: true,
    revision: 3,
    user: {},
    base: { autoHydrate: true, reasoningPreviewChars: 200, maxHydrateUris: 5, maxHydrateChars: 12000, maxAutoSpan: 6 },
    value: { autoHydrate: true, reasoningPreviewChars: 200, maxHydrateUris: 5, maxHydrateChars: 12000, maxAutoSpan: 6 },
  }
}

function makeFormScope(initial = defaultSettingsSnapshot()) {
  let snapshot = structuredClone(initial)
  const listeners = new Set()
  const calls = []
  return {
    calls,
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    async mutate(ops, revision) {
      calls.push({ ops, revision })
      const nextValue = { ...snapshot.value }
      const nextUser = { ...snapshot.user }
      for (const op of ops) {
        if (op.op === 'set') { nextValue[op.path[0]] = op.value; nextUser[op.path[0]] = op.value }
        if (op.op === 'unset') { nextValue[op.path[0]] = snapshot.base?.[op.path[0]]; delete nextUser[op.path[0]] }
      }
      snapshot = { ...snapshot, value: nextValue, user: nextUser, revision: snapshot.revision + 1 }
      for (const fn of listeners) fn()
      return true
    },
  }
}

test('client bundle registers lazy factory, theme-token CSS, updated locale, 6 slots (no turnTail) and settings namespace', (t) => {
  const formScope = makeFormScope()
  let requestedNamespace
  const configFormsMock = { get: (id) => { requestedNamespace = id; return formScope } }
  const m = mountClient({ configFormsMock, t })

  assert.deepEqual([...m.plugin.inject], ['slots', 'locale', 'configForms'])
  assert.equal(m.localeRegistered.ns, 'sessionAddressing')
  assert.equal(m.localeRegistered.dicts.zh['selection.citeUri'], '复制会话地址')
  assert.equal(m.localeRegistered.dicts.en['selection.citeUri'], 'Copy session address')
  assert.equal(m.localeRegistered.dicts.zh['card.copyContent'], undefined)
  assert.equal(m.localeRegistered.dicts.zh['card.copyUri'], undefined)
  assert.equal(m.localeRegistered.dicts.zh['card.cite'], undefined)
  assert.equal(requestedNamespace, 'session-addressing')

  const slotNames = m.slotRegistrations.map(r => `${r.spec.name}${r.spec.key ? `:${r.spec.key}` : ''}`)
  assert.deepEqual(slotNames, [
    'conversation.chat.markdown.fence:session',
    'conversation.chat.markdown.fence:session-ref',
    'conversation.chat.assistant-actions',
    'conversation.chat.user-actions',
    'conversation.chat.selection-actions',
    'plugins.bundle.config:dsh-session-addressing',
  ])
  assert.ok(!slotNames.some(s => s.startsWith('conversation.chat.turnTail')), 'bare URI tail cards must be disabled')

  const sourceText = fs.readFileSync(CLIENT_FILE, 'utf8')
  assert.doesNotMatch(sourceText, /rgba\(128,\s*128,\s*128/u)
  assert.match(sourceText, /--dsw-alias-bg-layer-1/u)
  assert.doesNotMatch(sourceText, /insertIntoComposer|insertText\(/u)
  assert.match(sourceText, /@keyframes dshsa-check-draw/u)
  assert.match(sourceText, /prefers-reduced-motion: reduce/u)
})

test('projection card defaults to Markdown preview with raw/preview toggle, and keeps context buttons and paging', async (t) => {
  const resolveCalls = []
  const sampleText = '**可直接选中复制的正文**'
  const remoteApi = {
    remote: { $mount: async () => {} },
    api: {
      resolve: async (sessionId, uri, before, after) => {
        resolveCalls.push({ sessionId, uri, before, after })
        return {
          ok: true,
          sessionId: 'sess-01',
          sessionTitle: '排查会话',
          hasMoreBefore: true,
          hasMoreAfter: true,
          prevUri: 'session://sess-01/events/1',
          nextUri: 'session://sess-01/events/3',
          neighbors: { before: [], after: [] },
          fragments: [{ blockType: 'text', text: sampleText, turn: 1, role: 'assistant', eventSeq: 2 }],
        }
      },
      locateMessage: async () => ({ ok: true, uri: 'session://sess-01/events/2' }),
    },
  }
  const configFormsMock = { get: () => makeFormScope() }
  const m = mountClient({ configFormsMock, remoteApi })
  const fence = m.slotRegistrations.find(r => r.spec.name === 'conversation.chat.markdown.fence')
  const harness = m.createHarness()
  t.after(() => harness.dispose())

  const stackTree = fence.component({ streaming: false, code: 'session://sess-01/events/2', sessionId: 'sess-01', t: undefined })
  const cardElement = stackTree.children.flat(Infinity)[0]
  let tree = harness.render(cardElement.type, cardElement.props)
  await flushAsync()
  tree = harness.rerender()

  const buttonTexts = () => findAll(tree, n => n.type === 'button').map(b => textOf(b)).filter(Boolean)
  for (const forbidden of ['复制内容', '复制思考', '复制地址', '插入输入框']) {
    assert.ok(!buttonTexts().includes(forbidden), `card must not contain button "${forbidden}"`)
  }
  assert.ok(buttonTexts().includes('▲ 更早上下文'))
  assert.ok(buttonTexts().includes('▼ 更晚上下文'))

  // Default: rendered via official MarkdownText with compact variant; no raw <pre> for text fragment
  const mdNodes = findAll(tree, n => n.type === MockMarkdownText)
  assert.equal(mdNodes.length, 1)
  assert.equal(mdNodes[0].props.text, sampleText)
  assert.equal(mdNodes[0].props.variant, 'compact')
  assert.equal(mdNodes[0].props.streaming, false)
  assert.equal(findAll(tree, n => n.type === 'pre' && n.props.className === 'dshsa-text').length, 0)

  // Click 原文 -> switches to exact raw source <pre>
  const rawBtn = findAll(tree, n => n.type === 'button').find(b => textOf(b) === '原文')
  assert.ok(rawBtn, '原文 toggle button shown')
  assert.equal(rawBtn.props['aria-pressed'], false)
  rawBtn.props.onClick()
  tree = harness.rerender()
  assert.equal(findAll(tree, n => n.type === MockMarkdownText).length, 0)
  const rawPres = findAll(tree, n => n.type === 'pre' && n.props.className === 'dshsa-text')
  assert.equal(rawPres.length, 1)
  assert.equal(textOf(rawPres[0]), sampleText)
  const previewBtn = findAll(tree, n => n.type === 'button').find(b => textOf(b) === '预览')
  assert.ok(previewBtn, '预览 button shown after switching to raw')
  assert.equal(previewBtn.props['aria-pressed'], true)

  // Click 预览 -> back to Markdown rendered view
  previewBtn.props.onClick()
  tree = harness.rerender()
  assert.equal(findAll(tree, n => n.type === MockMarkdownText).length, 1)

  const earlierBtn = findAll(tree, n => n.type === 'button').find(b => textOf(b) === '▲ 更早上下文')
  earlierBtn.props.onClick()
  await flushAsync()
  harness.rerender()
  assert.equal(resolveCalls.at(-1).before, 2)
})

test('projection card falls back to plain raw text without toggle when MarkdownText module is unavailable', async (t) => {
  const remoteApi = {
    remote: { $mount: async () => {} },
    api: {
      resolve: async () => ({
        ok: true,
        sessionId: 'sess-01',
        hasMoreBefore: false,
        hasMoreAfter: false,
        neighbors: { before: [], after: [] },
        fragments: [{ blockType: 'text', text: '原始 **文本**', turn: 1, role: 'assistant', eventSeq: 2 }],
      }),
    },
  }
  const m = mountClient({ configFormsMock: { get: () => makeFormScope() }, remoteApi, primitives: {} })
  const fence = m.slotRegistrations.find(r => r.spec.name === 'conversation.chat.markdown.fence')
  const harness = m.createHarness()
  t.after(() => harness.dispose())

  const stackTree = fence.component({ streaming: false, code: 'session://sess-01/events/2', sessionId: 'sess-01' })
  const cardElement = stackTree.children.flat(Infinity)[0]
  harness.render(cardElement.type, cardElement.props)
  await flushAsync()
  const tree = harness.rerender()
  const pre = findAll(tree, n => n.type === 'pre' && n.props.className === 'dshsa-text')
  assert.equal(pre.length, 1)
  assert.equal(textOf(pre[0]), '原始 **文本**')
  const btns = findAll(tree, n => n.type === 'button').map(b => textOf(b))
  assert.ok(!btns.includes('原文'))
})

test('selection menu copies address, shows animated check feedback before delayed dismiss, and preserves selection', async (t) => {
  const clipboardWrites = []
  const locateArgs = []
  const remoteApi = {
    remote: { $mount: async () => {} },
    api: {
      locateMessage: async (sessionId, messageId, selected) => {
        locateArgs.push({ sessionId, messageId, selected })
        if (selected === 'FAIL') return { ok: false, error: 'not-found' }
        return { ok: true, uri: 'session://sess-01/events/1?offset=0&limit=6' }
      },
    },
  }
  const m = mountClient({
    clipboardWrites,
    remoteApi,
    configFormsMock: { get: () => makeFormScope() },
    t,
  })
  const slot = m.slotRegistrations.find(r => r.spec.name === 'conversation.chat.selection-actions')
  const harness = m.createHarness()
  t.after(() => harness.dispose())

  let cleared = 0
  let dismissed = 0
  let selectedText = '重试幂等'
  const props = {
    sessionId: 'sess-01',
    readText: () => selectedText,
    clearSelection: () => { cleared++ },
    dismiss: () => { dismissed++ },
    inputActions: {
      captureInsertion: () => { throw new Error('composer must not be touched') },
      insertText: () => { throw new Error('composer must not be touched') },
    },
    useInput: () => { throw new Error('draft subscription must not be used') },
    t: undefined,
  }
  let tree = harness.render(slot.component, props)
  assert.equal(textOf(tree), '复制会话地址')
  assert.equal(tree.props['data-copied'], undefined)

  await tree.props.onClick()
  tree = harness.rerender()

  // Immediately after click: confirmation visible, pill NOT dismissed yet, selection NOT cleared
  assert.deepEqual(locateArgs, [{ sessionId: 'sess-01', messageId: null, selected: '重试幂等' }])
  assert.deepEqual(clipboardWrites, ['session://sess-01/events/1?offset=0&limit=6'])
  assert.equal(textOf(tree), '已复制')
  assert.equal(tree.props['data-copied'], 'ok')
  assert.ok(findAll(tree, n => n.type === 'path' && n.props.className === 'dshsa-check-path').length >= 1, 'animated check icon rendered')
  assert.equal(cleared, 0, 'copy must not clear user text selection')
  assert.equal(dismissed, 0, 'pill must stay visible during confirmation feedback')

  // Scheduled timer dismisses after feedback window
  const firedDelays = m.timers.runAll()
  assert.deepEqual(firedDelays, [1200])
  assert.equal(dismissed, 1)
  assert.equal(cleared, 0)

  // Failure branch shows error feedback before dismissing instead of silently vanishing
  selectedText = 'FAIL'
  tree = harness.render(slot.component, props)
  await tree.props.onClick()
  tree = harness.rerender()
  assert.equal(textOf(tree), '复制失败')
  assert.equal(tree.props['data-copied'], 'err')
  assert.equal(dismissed, 1, 'failure also stays visible until feedback timer fires')
  assert.deepEqual(m.timers.runAll(), [1400])
  assert.equal(dismissed, 2)
})

test('bundle settings form renders 5 controls, validates bounds, saves only changed ops and supports reset drafts', async (t) => {
  const formScope = makeFormScope()
  const m = mountClient({ configFormsMock: { get: () => formScope }, t })
  const slot = m.slotRegistrations.find(r => r.spec.name === 'plugins.bundle.config')
  assert.equal(slot.spec.key, 'dsh-session-addressing')
  assert.equal(slot.component({ view: 'summary', t: undefined }), null)

  const harness = m.createHarness()
  t.after(() => harness.dispose())

  const outerEl = slot.component({ view: 'page', t: undefined })
  let tree = harness.render(outerEl.type, outerEl.props)
  tree = harness.rerender()
  assert.equal(tree.props['data-session-addressing-settings'], 'true')

  const numberInputs = findAll(tree, n => n.type === 'input' && n.props.type === 'number')
  assert.equal(numberInputs.length, 4)
  const checkboxes = findAll(tree, n => n.type === 'input' && n.props.type === 'checkbox')
  assert.equal(checkboxes.length, 1)
  assert.equal(checkboxes[0].props.checked, true)

  let buttons = findAll(tree, n => n.type === 'button')
  const saveBtn = () => buttons.find(b => textOf(b) === '保存')
  const resetBtn = () => buttons.find(b => textOf(b) === '重置为默认')
  assert.ok(saveBtn(), 'save button rendered')
  assert.equal(saveBtn().props.disabled, true, 'clean form disables save')

  // Invalid out-of-range input disables save and shows inline error
  findAll(tree, n => n.props.id === 'dshsa-setting-reasoningPreviewChars')[0].props.onChange({ target: { value: '10' } })
  tree = harness.rerender()
  assert.equal(findAll(tree, n => n.props.id === 'dshsa-setting-reasoningPreviewChars')[0].props['aria-invalid'], 'true')
  buttons = findAll(tree, n => n.type === 'button')
  assert.equal(saveBtn().props.disabled, true)

  // Valid edit of preview size + autoHydrate toggle off
  findAll(tree, n => n.props.id === 'dshsa-setting-reasoningPreviewChars')[0].props.onChange({ target: { value: '360' } })
  tree = harness.rerender()
  findAll(tree, n => n.props.type === 'checkbox')[0].props.onChange({ target: { checked: false } })
  tree = harness.rerender()
  buttons = findAll(tree, n => n.type === 'button')
  assert.equal(saveBtn().props.disabled, false)

  await saveBtn().props.onClick()
  tree = harness.rerender()
  assert.equal(formScope.calls.length, 1)
  assert.equal(formScope.calls[0].revision, 3)
  const sortedOps = JSON.parse(JSON.stringify([...formScope.calls[0].ops].sort((a, b) => a.path[0].localeCompare(b.path[0]))))
  assert.deepEqual(sortedOps, [
    { op: 'set', path: ['autoHydrate'], value: false },
    { op: 'set', path: ['reasoningPreviewChars'], value: 360 },
  ])
  assert.ok(findAll(tree, n => n.props.role === 'status').some(n => textOf(n).includes('已保存')))

  // Reset restores defaults to drafts; saving back to base unsets user overrides
  buttons = findAll(tree, n => n.type === 'button')
  resetBtn().props.onClick()
  tree = harness.rerender()
  assert.equal(findAll(tree, n => n.props.id === 'dshsa-setting-reasoningPreviewChars')[0].props.value, '200')
  assert.equal(findAll(tree, n => n.props.type === 'checkbox')[0].props.checked, true)
  buttons = findAll(tree, n => n.type === 'button')
  assert.equal(saveBtn().props.disabled, false)
  await saveBtn().props.onClick()
  assert.equal(formScope.calls.length, 2)
  const resetOps = JSON.parse(JSON.stringify([...formScope.calls[1].ops].sort((a, b) => a.path[0].localeCompare(b.path[0]))))
  assert.deepEqual(resetOps, [
    { op: 'unset', path: ['autoHydrate'] },
    { op: 'unset', path: ['reasoningPreviewChars'] },
  ])
})
