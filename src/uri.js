/**
 * Canonical `session://` URI grammar, parser, formatter, and inline extractor.
 *
 * Supported forms:
 *   session://<sessionId>/events/<seq>[-<toSeq>]
 *   session://<sessionId>/turn/<turn>[-<toTurn>]
 *   session://<sessionId>/turn/<turn>/message/<index>
 *
 * Optional query parameters:
 *   role=user|assistant|tool
 *   type=text|reasoning
 *   block=<1-based block index>
 *   offset=<0-based Unicode code-point offset>
 *   limit=<positive Unicode code-point count>
 *   before=<0..20 preceding projected events>
 *   after=<0..20 following projected events>
 */

export const MAX_URI_CHARS = 1024
export const MAX_EVENT_SPAN = 200
export const MAX_TURN_SPAN = 50
export const MAX_BLOCK_INDEX = 1000
export const MAX_NEIGHBOR_SPAN = 20

const ALLOWED_ROLES = new Set(['user', 'assistant', 'tool'])
const ALLOWED_TYPES = new Set(['text', 'reasoning'])
const ALLOWED_QUERY_KEYS = new Set(['role', 'type', 'block', 'offset', 'limit', 'before', 'after'])
const SESSION_ID_RE = /^[A-Za-z0-9._-]{1,160}$/u

export function isValidSessionId(id) {
  return typeof id === 'string' && SESSION_ID_RE.test(id) && id !== '.' && id !== '..'
}

function parseUint(raw, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (typeof raw !== 'string' || !/^(?:0|[1-9]\d{0,9})$/u.test(raw)) return undefined
  const value = Number(raw)
  return Number.isSafeInteger(value) && value >= min && value <= max ? value : undefined
}

function parseSpan(raw, { min, maxSpan }) {
  const parts = raw.split('-')
  if (parts.length > 2) return undefined
  const from = parseUint(parts[0], { min })
  const to = parts.length === 1 ? from : parseUint(parts[1], { min })
  if (from === undefined || to === undefined || to < from || to - from + 1 > maxSpan) return undefined
  return { from, to }
}

function parseQueryString(raw) {
  if (raw === '') return {}
  const out = Object.create(null)
  for (const entry of raw.split('&')) {
    const eq = entry.indexOf('=')
    if (eq <= 0) return undefined
    let key
    let val
    try {
      key = decodeURIComponent(entry.slice(0, eq))
      val = decodeURIComponent(entry.slice(eq + 1))
    } catch {
      return undefined
    }
    if (!ALLOWED_QUERY_KEYS.has(key) || Object.hasOwn(out, key) || val === '') return undefined
    out[key] = val
  }
  return out
}

/**
 * Parse a `session://` URI into a normalized descriptor, or `{ error }`.
 */
export function parseSessionUri(input) {
  if (typeof input !== 'string') return { error: 'invalid-uri' }
  const raw = input.trim()
  if (raw === '' || raw.length > MAX_URI_CHARS || /[\u0000-\u001f\u007f#]/u.test(raw)) {
    return { error: 'invalid-uri' }
  }
  if (!raw.startsWith('session://')) return { error: 'unsupported-scheme' }

  const rest = raw.slice('session://'.length)
  const qIndex = rest.indexOf('?')
  const pathPart = qIndex === -1 ? rest : rest.slice(0, qIndex)
  const queryPart = qIndex === -1 ? '' : rest.slice(qIndex + 1)
  if (qIndex !== -1 && queryPart === '') return { error: 'invalid-uri' }

  const segments = pathPart.split('/')
  const [sessionId, head, ...tail] = segments
  if (!isValidSessionId(sessionId) || !head) return { error: 'invalid-uri' }

  let target
  if (head === 'events' && tail.length === 1) {
    const span = parseSpan(tail[0], { min: 0, maxSpan: MAX_EVENT_SPAN })
    if (!span) return { error: 'invalid-range' }
    target = { anchor: 'events', from: span.from, to: span.to }
  } else if (head === 'turn' && tail.length === 1) {
    const span = parseSpan(tail[0], { min: 1, maxSpan: MAX_TURN_SPAN })
    if (!span) return { error: 'invalid-range' }
    target = { anchor: 'turns', from: span.from, to: span.to }
  } else if (head === 'turn' && tail.length === 3 && tail[1] === 'message') {
    const turn = parseUint(tail[0], { min: 1 })
    const message = parseUint(tail[2], { min: 1 })
    if (turn === undefined || message === undefined) return { error: 'invalid-range' }
    target = { anchor: 'message', turn, message }
  } else {
    return { error: 'invalid-uri' }
  }

  const query = parseQueryString(queryPart)
  if (!query) return { error: 'invalid-query' }

  if (query.role !== undefined && !ALLOWED_ROLES.has(query.role)) return { error: 'invalid-query' }
  if (query.type !== undefined && !ALLOWED_TYPES.has(query.type)) return { error: 'invalid-query' }
  if (query.type === 'reasoning' && query.role !== undefined && query.role !== 'assistant') {
    return { error: 'invalid-query' }
  }

  const block = query.block === undefined ? undefined : parseUint(query.block, { min: 1, max: MAX_BLOCK_INDEX })
  const offset = query.offset === undefined ? undefined : parseUint(query.offset, { min: 0 })
  const limit = query.limit === undefined ? undefined : parseUint(query.limit, { min: 1 })
  const before = query.before === undefined ? undefined : parseUint(query.before, { min: 0, max: MAX_NEIGHBOR_SPAN })
  const after = query.after === undefined ? undefined : parseUint(query.after, { min: 0, max: MAX_NEIGHBOR_SPAN })

  if ((query.block !== undefined && block === undefined)
    || (query.offset !== undefined && offset === undefined)
    || (query.limit !== undefined && limit === undefined)
    || (query.before !== undefined && before === undefined)
    || (query.after !== undefined && after === undefined)) {
    return { error: 'invalid-query' }
  }

  const isMultiRecord = target.anchor !== 'message' && target.from !== target.to
  if (isMultiRecord && (block !== undefined || offset !== undefined || limit !== undefined || query.type === 'reasoning')) {
    return { error: 'ambiguous-range' }
  }

  const parsed = {
    kind: 'session',
    sessionId,
    ...target,
    ...(query.role === undefined ? {} : { role: query.role }),
    ...(query.type === undefined ? {} : { type: query.type }),
    ...(block === undefined ? {} : { block }),
    ...(offset === undefined ? {} : { offset }),
    ...(limit === undefined ? {} : { limit }),
    ...(before === undefined ? {} : { before }),
    ...(after === undefined ? {} : { after }),
  }
  parsed.canonical = formatSessionUri(parsed)
  return parsed
}

/**
 * Build a canonical `session://` URI from structured fields.
 */
export function formatSessionUri(spec) {
  const { sessionId, anchor } = spec
  let pathPart
  if (anchor === 'events') {
    pathPart = spec.from === spec.to || spec.to === undefined
      ? `events/${spec.from}`
      : `events/${spec.from}-${spec.to}`
  } else if (anchor === 'turns') {
    pathPart = spec.from === spec.to || spec.to === undefined
      ? `turn/${spec.from}`
      : `turn/${spec.from}-${spec.to}`
  } else if (anchor === 'message') {
    pathPart = `turn/${spec.turn}/message/${spec.message}`
  } else {
    throw new TypeError(`Unsupported session URI anchor: ${String(anchor)}`)
  }

  const pairs = []
  for (const key of ['role', 'type', 'block', 'offset', 'limit', 'before', 'after']) {
    if (spec[key] !== undefined) pairs.push(`${key}=${encodeURIComponent(String(spec[key]))}`)
  }
  const suffix = pairs.length === 0 ? '' : `?${pairs.join('&')}`
  return `session://${sessionId}/${pathPart}${suffix}`
}

const INLINE_URI_RE = /session:\/\/[A-Za-z0-9._-]{1,160}\/(?:events\/\d+(?:-\d+)?|turn\/\d+(?:\/message\/\d+|-\d+)?)(?:\?[A-Za-z0-9=&_%.-]+)?/gu
const FENCE_RE = /```(?:session|session-ref)\b[^\n]*\n([\s\S]*?)```/gu

/**
 * Extract valid, deduplicated `session://` descriptors from text in appearance order.
 * `excludeFenced: true` skips URIs already inside ```session fences (used by turnTail
 * so inline fence cards and turn-tail cards never duplicate).
 */
export function extractSessionUris(text, { excludeFenced = false, max = 32 } = {}) {
  if (typeof text !== 'string' || !text.includes('session://')) return []
  const source = excludeFenced ? text.replace(FENCE_RE, '') : text
  const seen = new Set()
  const out = []
  for (const match of source.matchAll(INLINE_URI_RE)) {
    const candidate = match[0].replace(/[.,;:!?)]+$/u, '')
    const parsed = parseSessionUri(candidate)
    if (parsed.error || seen.has(parsed.canonical)) continue
    seen.add(parsed.canonical)
    out.push(parsed)
    if (out.length >= max) break
  }
  return out
}
