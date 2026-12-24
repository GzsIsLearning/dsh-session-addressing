/**
 * Layered Session Event Projection & Corpus Dereferencing.
 *
 * Principles:
 *   1. Append-only event seq verification: `/events/<seq>` resolves only when
 *      the snapshot has unique, strictly increasing non-negative integers.
 *   2. Layered progressive disclosure:
 *      - User messages (`source.kind === 'user'`) & Assistant visible text blocks
 *      - Assistant reasoning blocks (`type === 'reasoning'`): bounded 200-char
 *        preview by default with exact `?type=reasoning&block=<n>` full-text URI;
 *        full verbatim text when `?type=reasoning` is explicitly requested.
 *      - Safe tool-call / tool-result metadata (`call <name>`, `result <name>: ok|error`)
 *      - Injected hydration messages (`source.kind === 'session-addressing'`) and
 *        system/runtime notices are excluded so unfurling never recurses.
 *   3. Neighbor navigation: every dereference computes `prevUri` / `nextUri`
 *      pointing to adjacent projected events, plus optional `before` / `after`
 *      context summaries.
 */

import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { formatSessionUri, isValidSessionId, parseSessionUri } from './uri.js'

export const HYDRATION_SOURCE_KIND = 'session-addressing'
export const MAX_FRAGMENT_CHARS = 64 * 1024
export const MAX_FRAGMENT_BYTES = 256 * 1024
export const DEFAULT_REASONING_PREVIEW_CHARS = 200
export const MAX_REASONING_PREVIEW_BUDGET = 6000
export const NEIGHBOR_PREVIEW_CHARS = 240
const CORPUS_CACHE_TTL_MS = 1200

const corpusCache = new Map()

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function codePointSlice(text, offset = 0, limit) {
  const chars = Array.from(text)
  const totalChars = chars.length
  if (offset > totalChars) return { error: 'range-not-found', totalChars }
  const end = limit === undefined ? totalChars : Math.min(offset + limit, totalChars)
  const slice = chars.slice(offset, end).join('')
  return {
    text: slice,
    chars: end - offset,
    bytes: Buffer.byteLength(slice, 'utf8'),
    charStart: offset,
    charEnd: end,
    totalChars,
    truncated: end < totalChars || offset > 0,
  }
}

function compactPreview(text, maxChars = NEIGHBOR_PREVIEW_CHARS) {
  const flat = String(text ?? '').replace(/\s+/gu, ' ').trim()
  const chars = Array.from(flat)
  if (chars.length <= maxChars) return { text: flat, truncated: false, totalChars: chars.length }
  return {
    text: `${chars.slice(0, maxChars - 1).join('')}…`,
    truncated: true,
    totalChars: chars.length,
  }
}

/**
 * Project visible text/tool surface from a single SessionEvent.
 */
export function projectVisibleEvent(event) {
  const data = event?.data
  if (event?.type === 'tool/call' && typeof data?.name === 'string') {
    return { role: 'tool', kind: 'tool-call', toolName: data.name, text: `call ${data.name}`, blocks: [`call ${data.name}`] }
  }
  if (event?.type === 'tool/result') {
    const name = typeof data?.name === 'string' ? data.name : 'tool'
    const failed = data?.error != null || data?.message?.isError === true
    const summary = `result ${name}: ${failed ? 'failed' : 'completed'}`
    return { role: 'tool', kind: 'tool-result', toolName: name, text: summary, blocks: [summary] }
  }
  const isUser = event?.type === 'user/message' && data?.source?.kind === 'user'
  if (!isUser && event?.type !== 'assistant/message') return undefined
  if (data?.source?.kind === HYDRATION_SOURCE_KIND) return undefined

  const message = isUser ? data : data?.message
  const role = isUser ? 'user' : 'assistant'
  if (message?.role != null && message.role !== role) return undefined
  if (!Array.isArray(message?.content)) return undefined

  const blocks = message.content
    .filter(b => b?.type === 'text' && typeof b.text === 'string')
    .map(b => b.text)
  const text = blocks.join('\n')
  if (text === '') return undefined
  return {
    role,
    kind: 'message',
    messageId: typeof message.id === 'string' ? message.id : undefined,
    text,
    blocks,
  }
}

/**
 * Project assistant reasoning blocks separately from visible text.
 */
export function projectReasoningEvent(event) {
  if (event?.type !== 'assistant/message') return undefined
  const message = event?.data?.message
  if ((message?.role != null && message.role !== 'assistant') || !Array.isArray(message?.content)) {
    return undefined
  }
  const blocks = message.content
    .filter(b => b?.type === 'reasoning' && typeof b.text === 'string')
    .map(b => b.text)
  if (!blocks.some(b => b.length > 0)) return undefined
  return {
    role: 'assistant',
    messageId: typeof message.id === 'string' ? message.id : undefined,
    text: blocks.join('\n'),
    blocks,
  }
}

export function verifyEventSeqs(events) {
  let prev = -1
  const bySeq = new Map()
  for (let i = 0; i < events.length; i++) {
    const seq = events[i]?.seq
    if (!Number.isSafeInteger(seq) || seq < 0 || seq <= prev) return { stable: false }
    prev = seq
    bySeq.set(seq, i)
  }
  return {
    stable: true,
    bySeq,
    min: events.length > 0 ? events[0].seq : undefined,
    max: events.length > 0 ? events[events.length - 1].seq : undefined,
  }
}

export function buildProjectedRecords(events, { maxSeq } = {}) {
  const seqInfo = verifyEventSeqs(events)
  let turn = 0
  const messageCounters = new Map()
  const all = []

  for (let index = 0; index < events.length; index++) {
    const event = events[index]
    const seq = seqInfo.stable ? event.seq : undefined
    if (maxSeq !== undefined && seq !== undefined && seq > maxSeq) break
    if (event?.type === 'turn/start') turn++
    const ordinal = turn || 1
    const visible = projectVisibleEvent(event)
    const reasoning = projectReasoningEvent(event)
    const role = (visible ?? reasoning)?.role
    let messageIndex
    if (role === 'user' || role === 'assistant') {
      messageIndex = (messageCounters.get(ordinal) ?? 0) + 1
      messageCounters.set(ordinal, messageIndex)
    }
    all.push({
      index,
      seq,
      time: typeof event?.time === 'number' ? event.time : undefined,
      turn: ordinal,
      role,
      messageId: visible?.messageId ?? reasoning?.messageId,
      messageIndex,
      visible,
      reasoning,
      hasProjection: visible !== undefined || reasoning !== undefined,
    })
  }

  const projectedIndices = []
  for (let i = 0; i < all.length; i++) {
    if (all[i].hasProjection) {
      all[i].projectedPos = projectedIndices.length
      projectedIndices.push(i)
    }
  }
  return { seqInfo, records: all, projectedIndices, totalTurns: Math.max(turn, all.length > 0 ? 1 : 0) }
}

/**
 * Read a session snapshot + optional human title from DSH `sessionQuery` or live `sessions`,
 * with a short-TTL cache to coalesce bursts of UI card resolutions.
 */
export async function readCorpusSession(ctx, sessionId, { signal } = {}) {
  if (!isValidSessionId(sessionId)) return undefined
  const sessions = safeGet(ctx, 'sessions')
  const live = typeof sessions?.get === 'function' ? sessions.get(sessionId) : undefined
  const liveSeq = live?.seq
  const now = Date.now()
  const cached = corpusCache.get(sessionId)
  if (cached && cached.ctx === ctx && now - cached.at < CORPUS_CACHE_TTL_MS && cached.liveSeq === liveSeq) {
    return cached.value
  }

  const query = safeGet(ctx, 'sessionQuery')
  let header
  let events

  // Prefer the live in-memory committed log for attached sessions: sessionQuery
  // snapshots or persistence buffers can lag behind just-completed steps, which
  // made fresh self-citations fail pre-step with range-not-found.
  if (live?.id === sessionId) {
    try {
      const snap = typeof live.readEvents === 'function'
        ? await live.readEvents()
        : typeof live.snapshotEvents === 'function' ? live.snapshotEvents() : undefined
      if (Array.isArray(snap) && snap.length > 0 && live.header) {
        header = live.header
        events = [...snap]
      }
    } catch {
      /* fall back to sessionQuery below */
    }
  }

  if (!events && typeof query?.readSession === 'function') {
    try {
      const snap = await query.readSession(sessionId)
      if (snap?.session?.id === sessionId && Array.isArray(snap.events)) {
        header = snap.session
        events = snap.events
      }
    } catch {
      return undefined
    }
  }
  if (!events && live?.id === sessionId && typeof live.snapshotEvents === 'function') {
    const snap = live.snapshotEvents()
    if (Array.isArray(snap)) {
      header = live.header
      events = snap
    }
  }
  if (!events || !header) return undefined

  const title = await resolveSessionTitle(ctx, sessionId, header, signal)
  const value = { sessionId, header, events, title }
  if (corpusCache.size > 64) corpusCache.clear()
  corpusCache.set(sessionId, { ctx, at: now, liveSeq, value })
  return value
}

export async function resolveSessionTitle(ctx, sessionId, header, signal) {
  const projections = safeGet(ctx, 'sessionProjections')
  const sessions = safeGet(ctx, 'sessions')
  if (projections) {
    try {
      const live = sessions?.get?.(sessionId)
      const snap = live
        ? projections.getProjections?.(live, ['title', 'subagent'])
        : header ? projections.getProjectionsFromCache?.(header, ['title', 'subagent']) : undefined
      const label = snap?.values?.subagent?.label ?? snap?.values?.title
      if (typeof label === 'string' && label.trim() !== '') return label.trim()
    } catch {
      /* fall through to sessionQuery.readTitle */
    }
  }
  const query = safeGet(ctx, 'sessionQuery')
  if (typeof query?.readTitle === 'function') {
    try {
      const snap = await query.readTitle(sessionId, signal)
      if (typeof snap?.title === 'string' && snap.title.trim() !== '') return snap.title.trim()
    } catch {
      /* untitled */
    }
  }
  return undefined
}

export function safeGet(ctx, name) {
  try {
    return ctx?.get?.(name)
  } catch {
    return undefined
  }
}

export function selfMaxSeqOf(ctx, callerSession, targetSessionId) {
  if (!callerSession || callerSession.id !== targetSessionId) return undefined
  const agents = safeGet(ctx, 'agents')
  if (typeof agents?.turnBoundaryOf === 'function') {
    try {
      const stepStartSeq = agents.turnBoundaryOf(callerSession)?.lastStepStartSeq
      if (Number.isSafeInteger(stepStartSeq)) return Math.max(-1, stepStartSeq - 1)
    } catch {
      /* fallback */
    }
  }
  return undefined
}

function recordBaseUri(sessionId, record) {
  if (record.seq !== undefined) {
    return formatSessionUri({ sessionId, anchor: 'events', from: record.seq, to: record.seq })
  }
  if (record.messageIndex !== undefined) {
    return formatSessionUri({ sessionId, anchor: 'message', turn: record.turn, message: record.messageIndex })
  }
  return formatSessionUri({ sessionId, anchor: 'turns', from: record.turn, to: recTurn(record) })
}

function recTurn(record) {
  return record.turn
}

function summarizeNeighbor(sessionId, record) {
  const uri = recordBaseUri(sessionId, record)
  const visible = record.visible ? compactPreview(record.visible.text) : undefined
  const reasoning = record.reasoning ? compactPreview(record.reasoning.text, 140) : undefined
  return {
    uri,
    ...(record.seq === undefined ? {} : { eventSeq: record.seq }),
    turn: record.turn,
    role: record.role,
    ...(visible === undefined ? {} : { text: visible.text, truncated: visible.truncated, totalChars: visible.totalChars }),
    ...(reasoning === undefined ? {} : {
      reasoningPreview: reasoning.text,
      reasoningTruncated: reasoning.truncated,
      reasoningTotalChars: reasoning.totalChars,
      reasoningUri: record.seq !== undefined
        ? formatSessionUri({ sessionId, anchor: 'events', from: record.seq, to: record.seq, type: 'reasoning' })
        : undefined,
    }),
  }
}

/**
 * Dereference one `session://` URI (string or parsed descriptor) against the corpus.
 */
export async function dereferenceSessionUri(ctx, uriOrParsed, {
  callerSession,
  beforeOverride,
  afterOverride,
  reasoningPreviewChars = DEFAULT_REASONING_PREVIEW_CHARS,
  committedMaxSeq,
  signal,
} = {}) {
  const parsed = typeof uriOrParsed === 'string' ? parseSessionUri(uriOrParsed) : uriOrParsed
  if (!parsed || parsed.error) return { ok: false, error: parsed?.error ?? 'invalid-uri' }

  // At agent/pre-step the new step/start is not committed yet, so turnBoundaryOf's
  // lastStepStartSeq still points at the PREVIOUS step and lastStepStartSeq-1 cuts
  // off the previous assistant reply. Pre-step callers pass the session's actual
  // last committed seq via committedMaxSeq (valid only for self-targets).
  const maxSeq = Number.isSafeInteger(committedMaxSeq) && callerSession?.id === parsed.sessionId
    ? committedMaxSeq
    : selfMaxSeqOf(ctx, callerSession, parsed.sessionId)
  const corpus = await readCorpusSession(ctx, parsed.sessionId, { signal })
  if (!corpus) return { ok: false, error: 'not-found', sessionId: parsed.sessionId }

  const { seqInfo, records, projectedIndices, totalTurns } = buildProjectedRecords(corpus.events, { maxSeq })

  let selected = []
  if (parsed.anchor === 'events') {
    if (!seqInfo.stable) return { ok: false, error: 'event-seq-unavailable', sessionId: parsed.sessionId }
    if (records.length === 0) return { ok: false, error: 'range-not-found', totalEvents: 0 }
    const maxAvailableSeq = records[records.length - 1].seq
    if (parsed.from < seqInfo.min || parsed.to > maxAvailableSeq) {
      return { ok: false, error: 'range-not-found', minSeq: seqInfo.min, maxSeq: maxAvailableSeq }
    }
    for (let seq = parsed.from; seq <= parsed.to; seq++) {
      const idx = seqInfo.bySeq.get(seq)
      if (idx === undefined || idx >= records.length) {
        return { ok: false, error: 'range-not-found', minSeq: seqInfo.min, maxSeq: maxAvailableSeq }
      }
      const rec = records[idx]
      if (!rec.hasProjection) continue
      if (parsed.role && rec.role !== parsed.role) continue
      selected.push(rec)
    }
  } else if (parsed.anchor === 'turns') {
    if (totalTurns === 0 || parsed.from > totalTurns || parsed.to > totalTurns) {
      return { ok: false, error: 'range-not-found', totalTurns }
    }
    selected = records.filter(rec =>
      rec.hasProjection
      && rec.turn >= parsed.from
      && rec.turn <= parsed.to
      && (!parsed.role || rec.role === parsed.role))
  } else {
    if (totalTurns === 0 || parsed.turn > totalTurns) {
      return { ok: false, error: 'range-not-found', totalTurns }
    }
    const turnMessages = records.filter(rec =>
      rec.turn === parsed.turn && (rec.role === 'user' || rec.role === 'assistant'))
    if (parsed.message > turnMessages.length) {
      return { ok: false, error: 'range-not-found', totalMessages: turnMessages.length }
    }
    const target = turnMessages[parsed.message - 1]
    selected = !parsed.role || target.role === parsed.role ? [target] : []
  }

  const isSingleTarget = selected.length === 1 && (parsed.anchor === 'message' || parsed.from === parsed.to)
  if (!isSingleTarget && (parsed.block !== undefined || parsed.offset !== undefined || parsed.limit !== undefined || parsed.type === 'reasoning')) {
    return { ok: false, error: 'ambiguous-range' }
  }

  const fragments = []
  let totalChars = 0
  let totalBytes = 0
  let previewBudgetRemaining = MAX_REASONING_PREVIEW_BUDGET

  for (const rec of selected) {
    const baseSpec = rec.seq !== undefined
      ? { sessionId: parsed.sessionId, anchor: 'events', from: rec.seq, to: rec.seq }
      : rec.messageIndex !== undefined
        ? { sessionId: parsed.sessionId, anchor: 'message', turn: rec.turn, message: rec.messageIndex }
        : { sessionId: parsed.sessionId, anchor: 'turns', from: rec.turn, to: rec.turn }

    if (parsed.type === 'reasoning') {
      if (!rec.reasoning) continue
      let sourceText = rec.reasoning.text
      if (parsed.block !== undefined) {
        if (parsed.block > rec.reasoning.blocks.length) {
          return { ok: false, error: 'range-not-found', totalBlocks: rec.reasoning.blocks.length }
        }
        sourceText = rec.reasoning.blocks[parsed.block - 1]
      }
      const sliced = codePointSlice(sourceText, parsed.offset ?? 0, parsed.limit)
      if (sliced.error) return { ok: false, ...sliced }
      totalChars += sliced.chars
      totalBytes += sliced.bytes
      if (totalChars > MAX_FRAGMENT_CHARS || totalBytes > MAX_FRAGMENT_BYTES) {
        return { ok: false, error: 'too-large', maxChars: MAX_FRAGMENT_CHARS, maxBytes: MAX_FRAGMENT_BYTES }
      }
      const uri = formatSessionUri({
        ...baseSpec,
        type: 'reasoning',
        ...(parsed.block === undefined ? {} : { block: parsed.block }),
        ...(parsed.offset === undefined ? {} : { offset: parsed.offset }),
        ...(parsed.limit === undefined ? {} : { limit: parsed.limit }),
      })
      fragments.push({
        uri,
        ...(rec.seq === undefined ? {} : { eventSeq: rec.seq }),
        turn: rec.turn,
        role: 'assistant',
        blockType: 'reasoning',
        ...(parsed.block === undefined ? {} : { block: parsed.block }),
        preview: false,
        truncated: sliced.truncated,
        charStart: sliced.charStart,
        charEnd: sliced.charEnd,
        totalChars: sliced.totalChars,
        chars: sliced.chars,
        bytes: sliced.bytes,
        sha256: sha256(sliced.text),
        text: sliced.text,
      })
      continue
    }

    if (rec.visible) {
      let sourceText = rec.visible.text
      if (parsed.block !== undefined) {
        if (parsed.block > rec.visible.blocks.length) {
          return { ok: false, error: 'range-not-found', totalBlocks: rec.visible.blocks.length }
        }
        sourceText = rec.visible.blocks[parsed.block - 1]
      }
      const sliced = codePointSlice(sourceText, parsed.offset ?? 0, parsed.limit)
      if (sliced.error) return { ok: false, ...sliced }
      totalChars += sliced.chars
      totalBytes += sliced.bytes
      if (totalChars > MAX_FRAGMENT_CHARS || totalBytes > MAX_FRAGMENT_BYTES) {
        return { ok: false, error: 'too-large', maxChars: MAX_FRAGMENT_CHARS, maxBytes: MAX_FRAGMENT_BYTES }
      }
      const uri = formatSessionUri({
        ...baseSpec,
        ...(parsed.type === undefined ? {} : { type: parsed.type }),
        ...(parsed.block === undefined ? {} : { block: parsed.block }),
        ...(parsed.offset === undefined ? {} : { offset: parsed.offset }),
        ...(parsed.limit === undefined ? {} : { limit: parsed.limit }),
      })
      fragments.push({
        uri,
        ...(rec.seq === undefined ? {} : { eventSeq: rec.seq }),
        turn: rec.turn,
        role: rec.visible.role,
        blockType: 'text',
        ...(parsed.block === undefined ? {} : { block: parsed.block }),
        preview: false,
        truncated: sliced.truncated,
        charStart: sliced.charStart,
        charEnd: sliced.charEnd,
        totalChars: sliced.totalChars,
        chars: sliced.chars,
        bytes: sliced.bytes,
        sha256: sha256(sliced.text),
        text: sliced.text,
      })
    }

    const includeReasoningPreview = parsed.type === undefined
      && parsed.block === undefined
      && parsed.offset === undefined
      && parsed.limit === undefined
      && rec.reasoning !== undefined

    if (includeReasoningPreview) {
      for (let bIndex = 0; bIndex < rec.reasoning.blocks.length; bIndex++) {
        const rawBlock = rec.reasoning.blocks[bIndex]
        if (rawBlock === '') continue
        const cap = Math.min(reasoningPreviewChars, Math.max(0, previewBudgetRemaining))
        const sliced = codePointSlice(rawBlock, 0, cap)
        previewBudgetRemaining = Math.max(0, previewBudgetRemaining - sliced.chars)
        const fullReasoningUri = formatSessionUri({
          ...baseSpec,
          type: 'reasoning',
          block: bIndex + 1,
        })
        fragments.push({
          uri: fullReasoningUri,
          ...(rec.seq === undefined ? {} : { eventSeq: rec.seq }),
          turn: rec.turn,
          role: 'assistant',
          blockType: 'reasoning',
          block: bIndex + 1,
          preview: true,
          truncated: sliced.charEnd < sliced.totalChars,
          charStart: 0,
          charEnd: sliced.charEnd,
          totalChars: sliced.totalChars,
          chars: sliced.chars,
          bytes: sliced.bytes,
          sha256: sha256(sliced.text),
          text: sliced.text,
        })
      }
    }
  }

  const firstSelected = selected[0]
  const lastSelected = selected[selected.length - 1]
  const prevPos = firstSelected?.projectedPos !== undefined ? firstSelected.projectedPos - 1 : -1
  const nextPos = lastSelected?.projectedPos !== undefined ? lastSelected.projectedPos + 1 : projectedIndices.length
  const prevRecord = prevPos >= 0 ? records[projectedIndices[prevPos]] : undefined
  const nextRecord = nextPos < projectedIndices.length ? records[projectedIndices[nextPos]] : undefined

  const beforeCount = Math.min(20, Math.max(0, beforeOverride ?? parsed.before ?? 0))
  const afterCount = Math.min(20, Math.max(0, afterOverride ?? parsed.after ?? 0))
  const beforeNeighbors = []
  const afterNeighbors = []
  let hasMoreBefore = prevRecord !== undefined
  let hasMoreAfter = nextRecord !== undefined

  if (beforeCount > 0 && firstSelected?.projectedPos !== undefined) {
    const start = Math.max(0, firstSelected.projectedPos - beforeCount)
    hasMoreBefore = start > 0
    for (let pos = start; pos < firstSelected.projectedPos; pos++) {
      beforeNeighbors.push(summarizeNeighbor(parsed.sessionId, records[projectedIndices[pos]]))
    }
  }
  if (afterCount > 0 && lastSelected?.projectedPos !== undefined) {
    const end = Math.min(projectedIndices.length, lastSelected.projectedPos + 1 + afterCount)
    hasMoreAfter = end < projectedIndices.length
    for (let pos = lastSelected.projectedPos + 1; pos < end; pos++) {
      afterNeighbors.push(summarizeNeighbor(parsed.sessionId, records[projectedIndices[pos]]))
    }
  }

  return {
    ok: true,
    uri: parsed.canonical,
    sessionId: parsed.sessionId,
    ...(corpus.title === undefined ? {} : { sessionTitle: corpus.title }),
    ...(corpus.header.cwd === undefined ? {} : { cwd: corpus.header.cwd }),
    sourceVersion: corpus.header.version,
    prevUri: prevRecord ? recordBaseUri(parsed.sessionId, prevRecord) : null,
    nextUri: nextRecord ? recordBaseUri(parsed.sessionId, nextRecord) : null,
    hasMoreBefore,
    hasMoreAfter,
    neighbors: {
      before: beforeNeighbors,
      after: afterNeighbors,
    },
    fragments,
    chars: totalChars,
    bytes: totalBytes,
  }
}

/**
 * Build a normalized plain-text view of Markdown text while tracking exact Unicode
 * code-point offsets back into the raw source string.
 *
 * Strips Markdown formatting characters (`*`, `_`, `` ` ``, `#`, `>`, `|`, `~`)
 * and collapses runs of whitespace into a single space, matching browser DOM
 * selection projections across paragraphs, lists, inline code, bold, and tables.
 */
const MD_SYNTAX_CHAR = /[*_`#>|~[\]]/u
const WS_CHAR = /\s/u

export function matchNormalizedCodePointSpan(haystack, needle) {
  if (typeof haystack !== 'string' || typeof needle !== 'string') return undefined
  const exact = findCodePointSpan(haystack, needle)
  if (exact) return { ...exact, exact: true }

  const isMarkdownSyntax = (chars, index) => {
    const ch = chars[index]
    if (MD_SYNTAX_CHAR.test(ch)) return true
    // Markdown list marker, not a semantic hyphen inside words such as re-try.
    return ch === '-' && (index === 0 || WS_CHAR.test(chars[index - 1] ?? ''))
      && WS_CHAR.test(chars[index + 1] ?? '')
  }
  const normNeedle = Array.from(needle)
    .filter((ch, index, chars) => !isMarkdownSyntax(chars, index))
    .join('')
    .replace(/\s+/gu, ' ')
    .trim()
  if (normNeedle.length < 2) return undefined

  const rawChars = Array.from(haystack)
  let normHay = ''
  const normToRawStart = []
  const normToRawEnd = []
  let prevWasSpace = true

  for (let cpIdx = 0; cpIdx < rawChars.length; cpIdx++) {
    const ch = rawChars[cpIdx]
    if (isMarkdownSyntax(rawChars, cpIdx)) continue
    if (WS_CHAR.test(ch)) {
      if (!prevWasSpace) {
        normToRawStart.push(cpIdx)
        normToRawEnd.push(cpIdx + 1)
        normHay += ' '
        prevWasSpace = true
      } else if (normToRawEnd.length > 0) {
        normToRawEnd[normToRawEnd.length - 1] = cpIdx + 1
      }
      continue
    }
    normToRawStart.push(cpIdx)
    normToRawEnd.push(cpIdx + 1)
    normHay += ch
    prevWasSpace = false
  }

  const pos = normHay.indexOf(normNeedle)
  if (pos === -1) return undefined
  const normLen = normNeedle.length
  let rawStart = normToRawStart[pos]
  let rawEnd = normToRawEnd[pos + normLen - 1]
  if (rawStart === undefined || rawEnd === undefined || rawEnd <= rawStart) return undefined

  // Include directly adjacent inline emphasis/code delimiters so dereferencing
  // the source interval returns complete Markdown, rather than a visible word
  // with an unmatched `**` / backtick left behind in the transcript.
  while (rawStart > 0 && /[*_`]/u.test(rawChars[rawStart - 1])) rawStart--
  while (rawEnd < rawChars.length && /[*_`]/u.test(rawChars[rawEnd])) rawEnd++

  return { offset: rawStart, limit: rawEnd - rawStart, exact: false }
}

/**
 * Locate a durable `messageId` (and/or `selectedText` substring) inside a session
 * and return its exact canonical `session://` URI.
 *
 * Supports Markdown-rendered DOM selections (`**bold**`, `` `code` ``, multi-line lists,
 * table cells) via `matchNormalizedCodePointSpan`; if a multi-element selection still
 * cannot be mapped to a single span, degrades gracefully to the latest projected
 * message URI so human citing never fails silently.
 */
export async function locateSessionMessage(ctx, targetSessionId, messageId, selectedText) {
  const hasMessageId = typeof messageId === 'string' && messageId !== ''
  const hasSelection = typeof selectedText === 'string' && selectedText.trim() !== ''
  if (!isValidSessionId(targetSessionId) || (!hasMessageId && !hasSelection)) {
    return { ok: false, error: 'invalid-arguments' }
  }
  const corpus = await readCorpusSession(ctx, targetSessionId)
  if (!corpus) return { ok: false, error: 'not-found' }
  const { records } = buildProjectedRecords(corpus.events)

  const specFor = rec => (rec.seq !== undefined
    ? { sessionId: targetSessionId, anchor: 'events', from: rec.seq, to: rec.seq }
    : rec.messageIndex !== undefined
      ? { sessionId: targetSessionId, anchor: 'message', turn: rec.turn, message: rec.messageIndex }
      : { sessionId: targetSessionId, anchor: 'turns', from: rec.turn, to: rec.turn })

  if (!hasMessageId && hasSelection) {
    for (let i = records.length - 1; i >= 0; i--) {
      const rec = records[i]
      if (!rec.hasProjection) continue
      const baseSpec = specFor(rec)
      const visSpan = matchNormalizedCodePointSpan(rec.visible?.text, selectedText)
      if (visSpan) {
        const uri = formatSessionUri({ ...baseSpec, type: 'text', offset: visSpan.offset, limit: visSpan.limit })
        return { ok: true, uri, eventSeq: rec.seq, turn: rec.turn, role: rec.role, blockType: 'text', offset: visSpan.offset, limit: visSpan.limit }
      }
      const reaSpan = matchNormalizedCodePointSpan(rec.reasoning?.text, selectedText)
      if (reaSpan) {
        const uri = formatSessionUri({ ...baseSpec, type: 'reasoning', offset: reaSpan.offset, limit: reaSpan.limit })
        return { ok: true, uri, eventSeq: rec.seq, turn: rec.turn, role: rec.role, blockType: 'reasoning', offset: reaSpan.offset, limit: reaSpan.limit }
      }
    }
    return { ok: false, error: 'selection-not-found' }
  }

  const record = records.find(r => r.messageId === messageId)
  if (!record) return { ok: false, error: 'message-not-found' }
  const baseSpec = specFor(record)

  if (hasSelection) {
    const match = matchNormalizedCodePointSpan(record.visible?.text, selectedText)
    if (match) {
      const uri = formatSessionUri({ ...baseSpec, type: 'text', offset: match.offset, limit: match.limit })
      return { ok: true, uri, eventSeq: record.seq, turn: record.turn, role: record.role, blockType: 'text', offset: match.offset, limit: match.limit }
    }
    const reasoningMatch = matchNormalizedCodePointSpan(record.reasoning?.text, selectedText)
    if (reasoningMatch) {
      const uri = formatSessionUri({ ...baseSpec, type: 'reasoning', offset: reasoningMatch.offset, limit: reasoningMatch.limit })
      return { ok: true, uri, eventSeq: record.seq, turn: record.turn, role: record.role, blockType: 'reasoning', offset: reasoningMatch.offset, limit: reasoningMatch.limit }
    }
  }

  return {
    ok: true,
    uri: formatSessionUri(baseSpec),
    eventSeq: record.seq,
    turn: record.turn,
    role: record.role,
  }
}

function findCodePointSpan(haystack, needle) {
  if (typeof haystack !== 'string' || typeof needle !== 'string' || needle === '') return undefined
  const idx = haystack.indexOf(needle)
  if (idx === -1) return undefined
  const offset = Array.from(haystack.slice(0, idx)).length
  const limit = Array.from(needle).length
  return limit > 0 ? { offset, limit } : undefined
}
