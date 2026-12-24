/**
 * Universal `session_read` tool + system-prompt addressing guidance.
 *
 * Supports:
 *   1. `action: 'read'` (default when `uri` is supplied): dereference any
 *      `session://` URI with optional `before` / `after` neighbor context
 *      or `?type=reasoning` progressive disclosure.
 *   2. `action: 'search'`: search visible text or reasoning inside one session
 *      (defaults to caller session) and return exact `session://<id>/events/<seq>`
 *      coordinates ready to pass to subagents or humans.
 *   3. `action: 'list'`: list recent sessions in the runtime corpus with titles
 *      and `session://<id>/turn/1` entry URIs.
 */

import {
  buildProjectedRecords,
  dereferenceSessionUri,
  readCorpusSession,
  resolveSessionTitle,
  safeGet,
  selfMaxSeqOf,
} from './projection.js'
import { formatSessionUri, isValidSessionId } from './uri.js'

export const TOOL_NAME = 'session_read'

const GUIDANCE_TEXT = [
  'Cross-agent & human-agent context addressing (`session://`):',
  '- When delegating to a subagent, messaging another agent, or citing prior evidence to the user, prefer passing exact `session://<sessionId>/events/<seq>` pointers instead of paraphrasing long transcripts or reasoning. Referenced `session://` URIs are automatically hydrated for the recipient and rendered as interactive context cards in the UI, saving output tokens and preserving verbatim provenance.',
  '- Use `session_read` to inspect `before`/`after` neighboring events around a `session://` pointer, fetch full verbatim thinking via `?type=reasoning`, or find exact `session://` event coordinates in the current or prior sessions (`action: "search"` / `"list"`).',
].join('\n')

async function listCorpusSessions(ctx, limit = 20, signal) {
  const query = safeGet(ctx, 'sessionQuery')
  const sessions = safeGet(ctx, 'sessions')
  const out = []

  if (typeof query?.listSessions === 'function') {
    const records = await query.listSessions(signal)
    if (Array.isArray(records)) {
      for (const rec of records.slice(0, limit)) {
        const header = rec?.header
        if (!isValidSessionId(header?.id)) continue
        const title = await resolveSessionTitle(ctx, header.id, header, signal)
        out.push({
          sessionId: header.id,
          ...(title ? { title } : {}),
          parentId: isValidSessionId(header.parentSession) ? header.parentSession : null,
          ...(header.cwd ? { cwd: header.cwd } : {}),
          entryUri: `session://${header.id}/turn/1`,
        })
      }
      return out
    }
  }

  if (typeof sessions?.list === 'function') {
    for (const live of sessions.list().slice(0, limit)) {
      const header = live?.header ?? live
      const id = live?.id ?? header?.id
      if (!isValidSessionId(id)) continue
      const title = await resolveSessionTitle(ctx, id, header, signal)
      out.push({
        sessionId: id,
        ...(title ? { title } : {}),
        parentId: isValidSessionId(header?.parentSession) ? header.parentSession : null,
        ...(header?.cwd ? { cwd: header.cwd } : {}),
        entryUri: `session://${id}/turn/1`,
      })
    }
  }
  return out
}

async function searchSessionAddresses(ctx, callerSession, { sessionId, query, includeReasoning = true, limit = 15, signal }) {
  const targetId = sessionId ?? callerSession?.id
  if (!isValidSessionId(targetId)) return { ok: false, error: 'invalid-session-id' }
  const needle = typeof query === 'string' ? query.trim().toLowerCase() : ''
  const corpus = await readCorpusSession(ctx, targetId, { signal })
  if (!corpus) return { ok: false, error: 'not-found', sessionId: targetId }

  const maxSeq = selfMaxSeqOf(ctx, callerSession, targetId)
  const { records } = buildProjectedRecords(corpus.events, { maxSeq })
  const hits = []

  // Newest-first when query is empty (quick coordinate lookup of recent steps), chronological when searching
  const ordered = needle === '' ? [...records].reverse() : records
  for (const rec of ordered) {
    if (!rec.hasProjection) continue
    const visText = rec.visible?.text ?? ''
    const reaText = includeReasoning ? (rec.reasoning?.text ?? '') : ''
    const matchVis = needle === '' ? visText !== '' : visText.toLowerCase().includes(needle)
    const matchRea = !matchVis && reaText !== '' && (needle === '' || reaText.toLowerCase().includes(needle))
    if (!matchVis && !matchRea) continue

    const baseSpec = rec.seq !== undefined
      ? { sessionId: targetId, anchor: 'events', from: rec.seq, to: rec.seq }
      : { sessionId: targetId, anchor: 'turns', from: rec.turn, to: rec.turn }
    const uri = formatSessionUri(matchRea && !matchVis ? { ...baseSpec, type: 'reasoning' } : baseSpec)
    const rawSnippet = matchVis ? visText : reaText
    const flat = rawSnippet.replace(/\s+/gu, ' ').trim()
    hits.push({
      uri,
      ...(rec.seq === undefined ? {} : { eventSeq: rec.seq }),
      turn: rec.turn,
      role: rec.role,
      surface: matchVis ? 'text' : 'reasoning',
      preview: flat.length <= 180 ? flat : `${flat.slice(0, 179)}…`,
    })
    if (hits.length >= limit) break
  }

  return {
    ok: true,
    sessionId: targetId,
    ...(corpus.title ? { sessionTitle: corpus.title } : {}),
    hits,
  }
}

export function createSessionReadTool(ctx, getSettings) {
  return {
    name: TOOL_NAME,
    description:
      'Dereference a `session://` URI (with optional `before`/`after` context window or `?type=reasoning` full thinking), or discover `session://<id>/events/<seq>` pointers via `action: "search"` / `"list"`.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: {
          type: 'string',
          enum: ['read', 'search', 'list'],
          description: 'Defaults to "read" when `uri` is provided.',
        },
        uri: {
          type: 'string',
          description: 'Target `session://` URI to dereference (e.g. `session://<id>/events/42` or `session://<id>/events/42?type=reasoning`).',
        },
        before: {
          type: 'integer',
          description: 'Preceding projected events to include around `uri` (0-20).',
        },
        after: {
          type: 'integer',
          description: 'Following projected events to include around `uri` (0-20).',
        },
        sessionId: {
          type: 'string',
          description: 'Target session ID for `search`; omit to search your own current session.',
        },
        query: {
          type: 'string',
          description: 'Case-insensitive substring for `search`; omit to list recent addressable events in that session.',
        },
        limit: {
          type: 'integer',
          description: 'Max rows for `search` or `list` (1-50, default 15).',
        },
      },
    },
    isConcurrencySafe: () => true,
    guidance: {
      section: 'tool:session-addressing',
      order: 'TOOL_SESSION_QUERY',
      text: GUIDANCE_TEXT,
      retirement: 'The session_read tool is no longer active.',
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['text'],
        properties: { text: { type: 'string' } },
      },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    async execute(rawArgs, exec) {
      const args = rawArgs !== null && typeof rawArgs === 'object' ? rawArgs : {}
      const action = args.action ?? (typeof args.uri === 'string' ? 'read' : 'search')
      const callerSession = exec?.agent?.session
      const limit = Number.isSafeInteger(args.limit) ? Math.min(50, Math.max(1, args.limit)) : 15

      if (action === 'list') {
        const sessions = await listCorpusSessions(ctx, limit, exec?.signal)
        return { text: JSON.stringify({ ok: true, selfSessionId: callerSession?.id ?? null, sessions }) }
      }

      if (action === 'search') {
        const found = await searchSessionAddresses(ctx, callerSession, {
          sessionId: args.sessionId,
          query: args.query,
          limit,
          signal: exec?.signal,
        })
        return { text: JSON.stringify(found) }
      }

      if (typeof args.uri !== 'string' || args.uri.trim() === '') {
        return { text: JSON.stringify({ ok: false, error: 'missing-uri' }) }
      }
      const before = Number.isSafeInteger(args.before) ? Math.min(20, Math.max(0, args.before)) : undefined
      const after = Number.isSafeInteger(args.after) ? Math.min(20, Math.max(0, args.after)) : undefined
      const settings = typeof getSettings === 'function' ? getSettings() : {}
      const result = await dereferenceSessionUri(ctx, args.uri, {
        callerSession,
        beforeOverride: before,
        afterOverride: after,
        reasoningPreviewChars: settings.reasoningPreviewChars,
        signal: exec?.signal,
      })
      return { text: JSON.stringify(result) }
    },
  }
}
