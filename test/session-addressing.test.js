import assert from 'node:assert/strict'
import test from 'node:test'
import {
  Config,
  REMOTE_SERVICE_KEY,
  TOOL_NAME,
  apply,
  dereferenceSessionUri,
  extractSessionUris,
  formatSessionUri,
  hydrateMessages,
  locateSessionMessage,
  parseSessionUri,
  resolveSettings,
} from '../src/index.js'

function makeSampleEvents() {
  const longReasoning = `分析鉴权超时根因：${'A'.repeat(260)}结论是连接池耗尽。`
  return [
    { seq: 0, time: 1000, type: 'turn/start', data: { turn: 1 } },
    {
      seq: 1,
      time: 1010,
      type: 'user/message',
      data: {
        id: 'msg-u1',
        role: 'user',
        source: { kind: 'user' },
        content: [{ type: 'text', text: '请排查网关鉴权超时，注意保留重试幂等性 🚀' }],
      },
    },
    {
      seq: 2,
      time: 1020,
      type: 'assistant/message',
      data: {
        turn: 1,
        step: 1,
        message: {
          id: 'msg-a1',
          role: 'assistant',
          source: { kind: 'model', provider: 'deepseek', model: 'v4' },
          content: [
            { type: 'reasoning', text: longReasoning },
            { type: 'text', text: '已定位到 auth-pool 默认上限为 4，高并发下排队超时。' },
          ],
        },
        stream: [],
      },
    },
    { seq: 3, time: 1030, type: 'tool/call', data: { turn: 1, step: 2, callId: 'c1', name: 'read', arguments: '{}' } },
    { seq: 4, time: 1040, type: 'tool/result', data: { turn: 1, step: 2, name: 'read', message: { role: 'tool', isError: false } } },
    { seq: 5, time: 1050, type: 'turn/start', data: { turn: 2 } },
    {
      seq: 6,
      time: 1060,
      type: 'user/message',
      data: {
        id: 'msg-u2',
        role: 'user',
        source: { kind: 'user' },
        content: [{ type: 'text', text: '把上限改成可配置，先别动超时阈值。' }],
      },
    },
    {
      seq: 7,
      time: 1070,
      type: 'assistant/message',
      data: {
        turn: 2,
        step: 1,
        message: {
          id: 'msg-a2',
          role: 'assistant',
          source: { kind: 'model', provider: 'deepseek', model: 'v4' },
          content: [{ type: 'text', text: '已在 config.ts 增加 maxPoolSize 并补齐单测。' }],
        },
        stream: [],
      },
    },
  ]
}

function makeFakeHost(sessionsMap = {}) {
  const services = new Map()
  const listeners = new Map()
  const tools = new Map()
  const disposers = []

  const sessionQuery = {
    async readSession(id) {
      const entry = sessionsMap[id]
      if (!entry) throw new Error('not found')
      return { session: entry.header, events: entry.events }
    },
    async readTitle(id) {
      const title = sessionsMap[id]?.title
      return title ? { title, eventSeq: 1, updatedAt: 1 } : undefined
    },
    async listSessions() {
      return Object.values(sessionsMap).map(entry => ({ header: entry.header, live: true, persisted: true }))
    },
  }
  services.set('sessionQuery', sessionQuery)

  const sessionsService = {
    get: id => sessionsMap[id]?.live,
    list: () => Object.values(sessionsMap).map(s => s.live).filter(Boolean),
  }
  services.set('sessions', sessionsService)

  const ctx = {
    tools: {
      register(def) {
        tools.set(def.name, def)
        return () => tools.delete(def.name)
      },
    },
    sessions: sessionsService,
    get: key => services.get(key),
    provide(key, value) {
      services.set(key, value)
      return () => services.delete(key)
    },
    on(event, fn) {
      const list = listeners.get(event) ?? []
      list.push(fn)
      listeners.set(event, list)
      return () => {
        const idx = list.indexOf(fn)
        if (idx >= 0) list.splice(idx, 1)
      }
    },
    effect(fn) {
      const cleanup = fn()
      if (typeof cleanup === 'function') disposers.push(cleanup)
      return cleanup
    },
  }

  return { ctx, services, listeners, tools, disposers }
}

test('URI parser, formatter and inline extractor handle canonical addresses and exclude fenced blocks when asked', () => {
  const parsed = parseSessionUri('session://sess-01/events/2?type=reasoning&block=1&offset=0&limit=50')
  assert.equal(parsed.error, undefined)
  assert.equal(parsed.sessionId, 'sess-01')
  assert.equal(parsed.anchor, 'events')
  assert.equal(parsed.from, 2)
  assert.equal(parsed.type, 'reasoning')
  assert.equal(parsed.canonical, 'session://sess-01/events/2?type=reasoning&block=1&offset=0&limit=50')

  assert.equal(parseSessionUri('session://sess-01/events/1-5?type=reasoning').error, 'ambiguous-range')
  assert.equal(parseSessionUri('file://a.js').error, 'unsupported-scheme')

  const prose = [
    '请参考上游排查结论 session://sess-01/events/2，以及约束 (session://sess-01/turn/2/message/1)。',
    '```session',
    'session://sess-01/events/7',
    '```',
  ].join('\n')

  assert.deepEqual(
    extractSessionUris(prose).map(u => u.canonical),
    ['session://sess-01/events/2', 'session://sess-01/turn/2/message/1', 'session://sess-01/events/7'],
  )
  assert.deepEqual(
    extractSessionUris(prose, { excludeFenced: true }).map(u => u.canonical),
    ['session://sess-01/events/2', 'session://sess-01/turn/2/message/1'],
  )
})

test('dereferenceSessionUri provides progressive disclosure (text + bounded reasoning preview -> full reasoning) and neighbor links', async () => {
  const events = makeSampleEvents()
  const { ctx } = makeFakeHost({
    'sess-01': {
      title: '网关鉴权排查',
      header: { id: 'sess-01', version: 4, cwd: '/repo' },
      events,
    },
  })

  const previewRes = await dereferenceSessionUri(ctx, 'session://sess-01/events/2', {
    beforeOverride: 1,
    afterOverride: 1,
    reasoningPreviewChars: 80,
  })
  assert.equal(previewRes.ok, true)
  assert.equal(previewRes.sessionTitle, '网关鉴权排查')
  assert.equal(previewRes.prevUri, 'session://sess-01/events/1')
  assert.equal(previewRes.nextUri, 'session://sess-01/events/3')
  assert.equal(previewRes.neighbors.before.length, 1)
  assert.equal(previewRes.neighbors.after.length, 1)
  assert.equal(previewRes.fragments.length, 2)

  const [textFrag, reasoningFrag] = previewRes.fragments
  assert.equal(textFrag.blockType, 'text')
  assert.match(textFrag.text, /auth-pool/)
  assert.equal(reasoningFrag.blockType, 'reasoning')
  assert.equal(reasoningFrag.preview, true)
  assert.equal(reasoningFrag.truncated, true)
  assert.equal(reasoningFrag.chars, 80)
  assert.equal(reasoningFrag.uri, 'session://sess-01/events/2?type=reasoning&block=1')

  const fullReasoning = await dereferenceSessionUri(ctx, reasoningFrag.uri)
  assert.equal(fullReasoning.ok, true)
  assert.equal(fullReasoning.fragments.length, 1)
  assert.equal(fullReasoning.fragments[0].preview, false)
  assert.equal(fullReasoning.fragments[0].truncated, false)
  assert.match(fullReasoning.fragments[0].text, /结论是连接池耗尽/)
})

test('locateSessionMessage resolves exact message, Markdown-normalized DOM selections, and Unicode code-point URIs', async () => {
  const events = makeSampleEvents()
  events.push({
    seq: 8,
    time: 1080,
    type: 'assistant/message',
    data: {
      turn: 2,
      step: 2,
      message: {
        id: 'msg-md',
        role: 'assistant',
        source: { kind: 'model', provider: 'deepseek', model: 'v4' },
        content: [{ type: 'text', text: '核心参数：\n- **maxPoolSize**: 默认 `16`\n- **retryIdempotent**: 保持开启' }],
      },
      stream: [],
    },
  })
  const { ctx } = makeFakeHost({
    'sess-02': {
      header: { id: 'sess-02', version: 4 },
      events,
    },
  })

  const byId = await locateSessionMessage(ctx, 'sess-02', 'msg-a1', null)
  assert.equal(byId.ok, true)
  assert.equal(byId.uri, 'session://sess-02/events/2')

  const bySelection = await locateSessionMessage(ctx, 'sess-02', null, '重试幂等性 🚀')
  assert.equal(bySelection.ok, true)
  const roundTrip = await dereferenceSessionUri(ctx, bySelection.uri)
  assert.equal(roundTrip.ok, true)
  assert.equal(roundTrip.fragments[0].text, '重试幂等性 🚀')

  // Simulated DOM selection where Markdown bold/code markers were stripped and newlines collapsed
  const byDomSelection = await locateSessionMessage(ctx, 'sess-02', null, 'maxPoolSize: 默认 16 retryIdempotent')
  assert.equal(byDomSelection.ok, true)
  assert.equal(byDomSelection.eventSeq, 8)
  const mdRoundTrip = await dereferenceSessionUri(ctx, byDomSelection.uri)
  assert.equal(mdRoundTrip.ok, true)
  assert.match(mdRoundTrip.fragments[0].text, /\*\*maxPoolSize\*\*: 默认 `16`/)
})

test('hydrateMessages auto-hydrates inbound session:// pointers once per session and skips recursive unfurling', async () => {
  const { ctx } = makeFakeHost({
    upstream: {
      title: '上游架构讨论',
      header: { id: 'upstream', version: 4 },
      events: [
        { seq: 0, type: 'turn/start', data: { turn: 1 } },
        {
          seq: 1,
          type: 'user/message',
          data: {
            id: 'u1',
            role: 'user',
            source: { kind: 'user' },
            content: [{ type: 'text', text: '注意参考更早的 session://ancient/events/1 并且不要改超时配置' }],
          },
        },
      ],
    },
    ancient: {
      header: { id: 'ancient', version: 4 },
      events: [
        { seq: 0, type: 'turn/start', data: { turn: 1 } },
        {
          seq: 1,
          type: 'user/message',
          data: { id: 'old', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'ANCIENT_SECRET' }] },
        },
      ],
    },
  })

  const childSession = { id: 'child-01', snapshotEvents: () => [] }
  const seen = new Set()
  const inbound = [{
    id: 'm1',
    role: 'user',
    source: { kind: 'agent-message', form: 'relay' },
    content: [{ type: 'text', text: '请按 session://upstream/events/1 的约束落地实现。' }],
  }]

  const step1 = await hydrateMessages(ctx, childSession, inbound, { seenUris: seen })
  assert.deepEqual(step1.hydratedUris, ['session://upstream/events/1'])
  assert.equal(step1.messages.length, 2)
  assert.match(step1.injection.content[0].text, /不要改超时配置/)
  assert.doesNotMatch(step1.injection.content[0].text, /ANCIENT_SECRET/)

  // Second step with the same URI + the injected message itself does not re-hydrate or recurse into ancient
  const step2 = await hydrateMessages(ctx, childSession, step1.messages, { seenUris: seen })
  assert.deepEqual(step2.hydratedUris, [])
  assert.equal(step2.messages.length, 2)
})

test('Host plugin apply wires session_read tool, Remote service, and agent/pre-step waterfall', async () => {
  const host = makeFakeHost({
    'sess-01': {
      title: '排查会话',
      header: { id: 'sess-01', version: 4 },
      events: makeSampleEvents(),
    },
  })
  apply(host.ctx, { reasoningPreviewChars: 60 })

  const tool = host.tools.get(TOOL_NAME)
  assert.ok(tool)
  const searchOut = JSON.parse((await tool.execute({ action: 'search', sessionId: 'sess-01', query: 'maxPoolSize' }, {})).text)
  assert.equal(searchOut.ok, true)
  assert.equal(searchOut.hits[0].uri, 'session://sess-01/events/7')

  const remote = host.services.get(REMOTE_SERVICE_KEY)
  assert.ok(remote)
  const resolved = await remote.resolve(
    'sess-01',
    formatSessionUri({ sessionId: 'sess-01', anchor: 'events', from: 2, to: 2 }),
    1,
    0,
  )
  assert.equal(resolved.ok, true)
  assert.equal(resolved.neighbors.before.length, 1)
  const mismatched = await remote.resolve('other-session', 'session://sess-01/events/2')
  assert.equal(mismatched.ok, false)
  assert.equal(mismatched.error, 'session-id-mismatch')

  const [preStep] = host.listeners.get('agent/pre-step')
  const agent = { id: 'worker-1', session: { id: 'worker-1', snapshotEvents: () => [] } }
  const claimed = [{
    id: 'task-1',
    role: 'user',
    source: { kind: 'user' },
    content: [{ type: 'text', text: '看看这个思路 session://sess-01/events/2' }],
  }]
  const decision = await preStep(
    { agent, messages: claimed, turn: 1, step: 1 },
    async () => ({ kind: 'enter', messages: claimed, startsRequestSeries: true }),
  )
  assert.equal(decision.kind, 'enter')
  assert.equal(decision.startsRequestSeries, true)
  assert.equal(decision.messages.length, 2)
  assert.equal(decision.messages[1].source.kind, 'session-addressing')
})

test('Config schema declares all 5 live settings as volatile fields with bounded defaults', () => {
  const expectedKeys = ['autoHydrate', 'maxAutoSpan', 'maxHydrateChars', 'maxHydrateUris', 'reasoningPreviewChars']
  assert.deepEqual(Object.keys(Config.dict).sort(), expectedKeys)
  for (const key of expectedKeys) {
    assert.equal(Config.dict[key].meta.volatile, true, `${key} must be volatile`)
  }

  const refs = Config({})
  assert.equal(refs.autoHydrate.get(), true)
  assert.equal(refs.reasoningPreviewChars.get(), 200)
  assert.equal(refs.maxHydrateUris.get(), 5)
  assert.equal(refs.maxHydrateChars.get(), 12000)
  assert.equal(refs.maxAutoSpan.get(), 6)
  assert.deepEqual(resolveSettings(refs), {
    autoHydrate: true,
    reasoningPreviewChars: 200,
    maxHydrateUris: 5,
    maxHydrateChars: 12000,
    maxAutoSpan: 6,
  })

  for (const bad of [
    { reasoningPreviewChars: 20 },
    { reasoningPreviewChars: 9999 },
    { reasoningPreviewChars: 60.5 },
    { maxHydrateUris: 0 },
    { maxHydrateChars: 100 },
    { maxAutoSpan: 0 },
  ]) {
    assert.ok(Config['~standard'].validate(bad).issues, `expected invalid config to fail: ${JSON.stringify(bad)}`)
  }
})

test('volatile settings changes apply live via loader/volatile-update to session_read, Remote and pre-step expansion', async () => {
  const host = makeFakeHost({
    'sess-01': {
      title: '排查会话',
      header: { id: 'sess-01', version: 4 },
      events: makeSampleEvents(),
    },
  })
  const reasoningRef = { value: 60, get() { return this.value } }
  apply(host.ctx, { reasoningPreviewChars: reasoningRef })

  const remote = host.services.get(REMOTE_SERVICE_KEY)
  const tool = host.tools.get(TOOL_NAME)
  const uri = 'session://sess-01/events/2'

  const beforeRemote = await remote.resolve('sess-01', uri, 0, 0)
  assert.equal(beforeRemote.fragments.find(f => f.blockType === 'reasoning').chars, 60)
  const beforeTool = JSON.parse((await tool.execute({ action: 'read', uri }, { agent: { session: { id: 'caller' } } })).text)
  assert.equal(beforeTool.fragments.find(f => f.blockType === 'reasoning').chars, 60)

  reasoningRef.value = 150
  for (const fn of host.listeners.get('loader/volatile-update') ?? []) fn()

  const afterRemote = await remote.resolve('sess-01', uri, 0, 0)
  assert.equal(afterRemote.fragments.find(f => f.blockType === 'reasoning').chars, 150)
  const afterTool = JSON.parse((await tool.execute({ action: 'read', uri }, { agent: { session: { id: 'caller' } } })).text)
  assert.equal(afterTool.fragments.find(f => f.blockType === 'reasoning').chars, 150)

  const [preStep] = host.listeners.get('agent/pre-step')
  const claimed = [{
    id: 'm-after',
    role: 'user',
    source: { kind: 'user' },
    content: [{ type: 'text', text: `参考 ${uri}` }],
  }]
  const decision = await preStep(
    { agent: { id: 'w-after', session: { id: 'w-after', snapshotEvents: () => [] } } },
    async () => ({ kind: 'enter', messages: claimed }),
  )
  assert.match(decision.messages.at(-1).content[0].text, /reasoning preview 0-150\//)
})

test('pre-step self-reference resolves the just-finished assistant reply despite lagging lastStepStartSeq', async () => {
  const selected = '少一步工具调用'
  const longReply = `${'前文铺垫。'.repeat(40)}${selected}${'后续说明。'.repeat(20)}`
  const offset = Array.from(`${'前文铺垫。'.repeat(40)}`).length
  const events = [
    { seq: 0, type: 'turn/start', data: { turn: 1 } },
    { seq: 1, type: 'step/start', data: { turn: 1, step: 1 } },
    { seq: 2, type: 'assistant/message', data: { turn: 1, step: 1, message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: '先查一下目录' }] } } },
    { seq: 3, type: 'step/end', data: { turn: 1, step: 1 } },
    { seq: 4, type: 'step/start', data: { turn: 1, step: 2 } },
    { seq: 5, type: 'assistant/message', data: { turn: 1, step: 2, message: { id: 'm2', role: 'assistant', content: [{ type: 'text', text: longReply }] } } },
    { seq: 6, type: 'step/end', data: { turn: 1, step: 2 } },
    { seq: 7, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
    // Turn 2 begins: turn/start committed, agent/pre-step runs BEFORE new step/start is appended
    { seq: 8, type: 'turn/start', data: { turn: 2 } },
  ]
  const host = makeFakeHost({
    'self-s': { header: { id: 'self-s', version: 4 }, events },
  })
  // During pre-step, turnBoundaryOf still reports the previous turn's last step/start (seq 4)
  host.services.set('agents', { turnBoundaryOf: () => ({ lastStepStartSeq: 4 }) })

  const targetUri = `session://self-s/events/5?type=text&offset=${offset}&limit=${Array.from(selected).length}`
  const receiverSession = {
    id: 'self-s',
    readEvents: async () => events,
    snapshotEvents: () => events,
  }

  // Sanity check: tool-path dereference WITHOUT pre-step override still reproduces the old cut-off
  const withoutOverride = await dereferenceSessionUri(host.ctx, targetUri, { callerSession: receiverSession })
  assert.equal(withoutOverride.ok, false)
  assert.equal(withoutOverride.error, 'range-not-found')

  // Pre-step hydration path must succeed and return the exact selected slice
  const inbound = [{
    id: 'paste-1',
    role: 'user',
    source: { kind: 'user' },
    content: [{ type: 'text', text: `刚才说的 ${targetUri} 展开讲讲` }],
  }]
  const out = await hydrateMessages(host.ctx, receiverSession, inbound, { seenUris: new Set() })
  assert.deepEqual(out.hydratedUris, [targetUri])
  assert.match(out.injection.content[0].text, new RegExp(selected))
  assert.doesNotMatch(out.injection.content[0].text, /reference unavailable/)
})

test('live attached session log takes precedence over stale sessionQuery snapshot', async () => {
  const events = [
    { seq: 0, type: 'turn/start', data: { turn: 1 } },
    { seq: 1, type: 'user/message', data: { id: 'u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '老消息' }] } },
    { seq: 2, type: 'assistant/message', data: { turn: 1, step: 1, message: { id: 'a1', role: 'assistant', content: [{ type: 'text', text: '旧回复' }] } } },
    { seq: 3, type: 'user/message', data: { id: 'u2', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '刚刚写入的新约束：保持选区完整' }] } },
  ]
  const liveSession = {
    id: 'live-s',
    header: { id: 'live-s', version: 4 },
    seq: events.length,
    readEvents: async () => events,
    snapshotEvents: () => events,
  }
  const host = makeFakeHost({
    'live-s': { header: liveSession.header, events, live: liveSession },
  })
  // Simulate lagging sessionQuery snapshot missing the newest event at seq 3
  host.services.get('sessionQuery').readSession = async () => ({ session: liveSession.header, events: events.slice(0, 3) })

  const res = await dereferenceSessionUri(host.ctx, 'session://live-s/events/3')
  assert.equal(res.ok, true)
  assert.equal(res.fragments[0].text, '刚刚写入的新约束：保持选区完整')
})
