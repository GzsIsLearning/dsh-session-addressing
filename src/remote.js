/**
 * Source-mode Typert Remote service for the Web GUI half of `@local/dsh-session-addressing`.
 *
 * Endpoints under namespace `sessionAddressing` put the target `sessionId` first:
 * Typert Gateway's default Session resource resolver then applies the normal
 * `session` Remote Access policy before the UI can read another session.
 */

import {
  dereferenceSessionUri,
  locateSessionMessage,
} from './projection.js'
import { isValidSessionId, parseSessionUri } from './uri.js'

export const REMOTE_SERVICE_KEY = 'sessionAddressing'
const REMOTE_METHOD_DESCRIPTOR = '@deepseek-ai/dsh-typert-protocol/remote-methods'

export class SessionAddressingRemote {
  constructor(ctx, getSettings = () => ({})) {
    this.ctx = ctx
    this.getSettings = getSettings
    this.typertRemote = Object.freeze({
      service: this,
      serviceKey: REMOTE_SERVICE_KEY,
      namespace: REMOTE_SERVICE_KEY,
    })
  }

  async resolve(sessionId, uri, before, after, signal) {
    if (!isValidSessionId(sessionId)) return { ok: false, error: 'invalid-session-id' }
    const parsed = parseSessionUri(uri)
    if (parsed.error) return { ok: false, error: parsed.error }
    if (parsed.sessionId !== sessionId) return { ok: false, error: 'session-id-mismatch' }
    const b = Number.isSafeInteger(before) ? Math.min(20, Math.max(0, before)) : 0
    const a = Number.isSafeInteger(after) ? Math.min(20, Math.max(0, after)) : 0
    const settings = this.getSettings()
    return dereferenceSessionUri(this.ctx, parsed, {
      beforeOverride: b,
      afterOverride: a,
      reasoningPreviewChars: settings.reasoningPreviewChars,
      signal,
    })
  }

  async locateMessage(sessionId, messageId, selectedText, _signal) {
    return locateSessionMessage(this.ctx, sessionId, messageId, selectedText)
  }

}

Object.defineProperty(SessionAddressingRemote.prototype, REMOTE_METHOD_DESCRIPTOR, {
  configurable: true,
  value: Object.freeze({
    version: 1,
    methods: Object.freeze(['resolve', 'locateMessage'].map(method => Object.freeze({
      method,
      invocation: Object.freeze({ kind: 'direct' }),
    }))),
  }),
})
