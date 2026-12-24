/**
 * `@local/dsh-session-addressing` — Host plugin entry.
 *
 * Provides architecture-agnostic `session://` addressing across every DSH preset:
 *   1. Global `session_read` tool + system-prompt addressing guidance
 *   2. Universal `agent/pre-step` auto-expansion of `session://` references (0-RTT;
 *      internal `hydrate*` identifiers kept for backwards compatibility)
 *   3. `sessionAddressing` Remote RPC service for Web UI projection cards & URI citing
 */

import z from '@deepseek-ai/schemastery'
import {
  DEFAULT_MAX_AUTO_SPAN,
  DEFAULT_MAX_HYDRATE_CHARS,
  DEFAULT_MAX_HYDRATE_URIS,
  registerPreStepHydration,
} from './hydration.js'
import { DEFAULT_REASONING_PREVIEW_CHARS } from './projection.js'
import { REMOTE_SERVICE_KEY, SessionAddressingRemote } from './remote.js'
import { createSessionReadTool } from './tool.js'

export { parseSessionUri, formatSessionUri, extractSessionUris, isValidSessionId } from './uri.js'
export {
  dereferenceSessionUri,
  locateSessionMessage,
  projectVisibleEvent,
  projectReasoningEvent,
  verifyEventSeqs,
} from './projection.js'
export { hydrateMessages, renderProjectionBlock } from './hydration.js'
export { createSessionReadTool, TOOL_NAME } from './tool.js'
export { SessionAddressingRemote, REMOTE_SERVICE_KEY } from './remote.js'

export const name = 'session-addressing'
export const inject = ['tools', 'sessions']

const DEFAULTS = Object.freeze({
  autoHydrate: true,
  maxHydrateUris: DEFAULT_MAX_HYDRATE_URIS,
  maxHydrateChars: DEFAULT_MAX_HYDRATE_CHARS,
  maxAutoSpan: DEFAULT_MAX_AUTO_SPAN,
  reasoningPreviewChars: DEFAULT_REASONING_PREVIEW_CHARS,
})

/**
 * Live-editable plugin settings shown on the bundle's Plugin Manager page.
 * All fields are `.volatile()` so saving applies in place without restarting;
 * `apply` refreshes its settings snapshot on `loader/volatile-update`.
 */
export const Config = z.object({
  autoHydrate: z.boolean().default(DEFAULTS.autoHydrate).volatile(),
  maxHydrateUris: z.number().step(1).min(1).max(50).default(DEFAULTS.maxHydrateUris).volatile(),
  maxHydrateChars: z.number().step(1).min(512).max(200_000).default(DEFAULTS.maxHydrateChars).volatile(),
  maxAutoSpan: z.number().step(1).min(1).max(200).default(DEFAULTS.maxAutoSpan).volatile(),
  reasoningPreviewChars: z.number().step(1).min(40).max(4000).default(DEFAULTS.reasoningPreviewChars).volatile(),
})

function unwrap(value, fallback) {
  const raw = value !== null && typeof value === 'object' && typeof value.get === 'function'
    ? value.get()
    : value
  return raw === undefined ? fallback : raw
}

function boundedInt(value, fallback, min, max) {
  const n = Number(unwrap(value, fallback))
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}

export function resolveSettings(config = {}) {
  const src = config ?? {}
  return {
    autoHydrate: Boolean(unwrap(src.autoHydrate, DEFAULTS.autoHydrate)),
    maxHydrateUris: boundedInt(src.maxHydrateUris, DEFAULTS.maxHydrateUris, 1, 50),
    maxHydrateChars: boundedInt(src.maxHydrateChars, DEFAULTS.maxHydrateChars, 512, 200_000),
    maxAutoSpan: boundedInt(src.maxAutoSpan, DEFAULTS.maxAutoSpan, 1, 200),
    reasoningPreviewChars: boundedInt(src.reasoningPreviewChars, DEFAULTS.reasoningPreviewChars, 40, 4000),
  }
}

export function apply(ctx, config = {}) {
  let current = resolveSettings(config)
  ctx.effect(() => ctx.on('loader/volatile-update', () => {
    current = resolveSettings(config)
  }), 'session-addressing.settings')

  const getSettings = () => current

  const remote = new SessionAddressingRemote(ctx, getSettings)
  ctx.provide(REMOTE_SERVICE_KEY, remote)

  ctx.effect(() => ctx.tools.register(createSessionReadTool(ctx, getSettings)), 'session-addressing.tool')

  registerPreStepHydration(ctx, getSettings)
}
