/**
 * `dsh-session-addressing/client` — Web UI half.
 *
 * Follows DSH 0.3 Client conventions strictly:
 *   - Side-effect-free lazy CJS factory; stylesheet lifecycle is owned per mount by `ctx.effect`
 *   - Every color uses official `--dsw-alias-*` theme tokens and font scaling tokens
 *   - Every visible label routes through `ctx.locale` (`zh` + `en` + built-in locale fallbacks)
 *   - Surfaces:
 *       1. `conversation.chat.markdown.fence` (`session` & `session-ref`): in-place projection cards
 *          (bare `session://` URIs in prose intentionally do NOT spawn end-of-turn tail cards)
 *       2. `conversation.chat.assistant-actions` & `conversation.chat.user-actions`: copy `session://` address
 *       3. `conversation.chat.selection-actions`: copy exact code-point `session://` address to clipboard
 *       4. `plugins.bundle.config`: live volatile settings form on the bundle's Plugin Manager page
 */

window.__ModuleLoader__.load({
  id: 'dsh-session-addressing',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useId, useMemo, useRef, useState } = React
    let MarkdownText = null
    try {
      const primitives = require('@deepseek-ai/dsh-client-ui-primitives/client')
      MarkdownText = primitives?.MarkdownText ? primitives.MarkdownText : null
    } catch {
      MarkdownText = null
    }

    const PACKAGE_ID = 'dsh-session-addressing'
    const LOCALE_NS = 'sessionAddressing'
    const REMOTE_NS = 'sessionAddressing'
    const STYLE_ATTR = 'data-dsh-session-addressing'

    const ZH = {
      'card.badge': '来自会话',
      'card.a11y': '会话引用卡片 {uri}',
      'card.loading': '正在加载会话内容…',
      'card.loadingMore': '正在更新上下文…',
      'card.empty': '该事件没有可见正文或思考内容',
      'card.turn': '第 {turn} 轮',
      'card.role.user': '用户',
      'card.role.assistant': '助手',
      'card.role.tool': '工具',
      'card.earlier': '▲ 更早上下文',
      'card.later': '▼ 更晚上下文',
      'card.backToOrigin': '↩ 回到原引用',
      'card.copied': '已复制',
      'card.copyFailed': '复制失败',
      'card.showRaw': '原文',
      'card.showRendered': '预览',
      'card.rawTitle': '显示原文（Markdown 源码）',
      'card.renderedTitle': '显示 Markdown 渲染预览',
      'md.copy': '复制',
      'md.copied': '已复制',
      'md.code': '代码',
      'md.wrap': '自动换行',
      'md.unwrap': '取消换行',
      'md.footnotes': '脚注',
      'card.openSession': '打开源会话',
      'card.retry': '重试',
      'card.reasoning': '思考链',
      'card.showReasoning': '展开思考',
      'card.reasoningPreview': '思考预览 ({shown}/{total} 字)',
      'card.loadFullReasoning': '加载完整思考',
      'card.loadingReasoning': '加载中…',
      'card.loadReasoningFailed': '加载完整思考失败',
      'card.collapseReasoning': '收起思考',
      'card.neighborBefore': '上文',
      'card.neighborAfter': '下文',
      'card.error.not-found': '未找到目标会话（可能不存在或无访问权限）',
      'card.error.range-not-found': '目标事件或轮次超出该会话范围',
      'card.error.invalid-uri': '无效的 session:// 地址格式',
      'card.error.too-large': '引用内容超出单次展示上限，请缩小区间',
      'card.error.event-seq-unavailable': '目标会话快照不支持按事件序号定位',
      'card.error.default': '暂时无法读取该会话引用',
      'action.copyUri': '复制 session:// 引用地址',
      'action.copiedUri': '已复制 session:// 地址',
      'action.copyFailed': '复制地址失败',
      'selection.citeUri': '复制会话地址',
      'settings.title': '引用自动展开设置',
      'settings.subtitle': '点击保存后立即生效，无需重启；离开本页会丢弃未保存的修改。',
      'settings.loading': '正在读取配置…',
      'settings.unavailable': '当前插件配置未向客户端开放（插件未在运行或未被唯一挂载）。',
      'settings.readOnly': '当前配置文档为只读，无法保存修改。',
      'settings.autoHydrate.label': '自动展开引用',
      'settings.autoHydrate.desc': '收到含 session:// 地址的新消息时，在模型推理前自动把目标原文展开成参考上下文（单跳、不递归展开引用里的引用）。',
      'settings.reasoningPreviewChars.label': '思考预览字数',
      'settings.reasoningPreviewChars.desc': '未显式指定 ?type=reasoning 时，自动展开参考块与引用卡片里附带的思考链预览字数（显式 ?type=reasoning 仍取全文）。范围 40–4000。',
      'settings.maxHydrateUris.label': '单条最多展开引用数',
      'settings.maxHydrateUris.desc': '一条入站消息里最多自动展开多少个 session:// 地址（默认 5，范围 1–50）；超出的只保留指针提示。',
      'settings.maxHydrateChars.label': '单步展开字符预算',
      'settings.maxHydrateChars.desc': '单个推理步自动展开的参考正文总字符上限（默认 12000，范围 512–200000）。单条或累计超出预算时降级为指针提示。',
      'settings.maxAutoSpan.label': '自动展开最大区间',
      'settings.maxAutoSpan.desc': '区间地址跨度超过该值时不自动展开，只提示按需读取（默认 6，范围 1–200），避免一次灌入过多历史。',
      'settings.save': '保存',
      'settings.reset': '重置为默认',
      'settings.saving': '保存中…',
      'settings.saved': '已保存，即时生效',
      'settings.saveFailed': '保存失败：可能被更高层配置覆盖或配置文档只读',
      'settings.invalidField': '{label} 需为 {min}–{max} 之间的整数',
    }

    const EN = {
      'card.badge': 'From session',
      'card.a11y': 'Session reference card {uri}',
      'card.loading': 'Loading session content…',
      'card.loadingMore': 'Updating context…',
      'card.empty': 'Target event has no visible message or reasoning',
      'card.turn': 'Turn {turn}',
      'card.role.user': 'User',
      'card.role.assistant': 'Assistant',
      'card.role.tool': 'Tool',
      'card.earlier': '▲ Earlier context',
      'card.later': '▼ Later context',
      'card.backToOrigin': '↩ Back to cited URI',
      'card.copied': 'Copied',
      'card.copyFailed': 'Copy failed',
      'card.showRaw': 'Raw',
      'card.showRendered': 'Preview',
      'card.rawTitle': 'Show raw Markdown source',
      'card.renderedTitle': 'Show rendered Markdown preview',
      'md.copy': 'Copy',
      'md.copied': 'Copied',
      'md.code': 'Code',
      'md.wrap': 'Wrap',
      'md.unwrap': 'Unwrap',
      'md.footnotes': 'Footnotes',
      'card.openSession': 'Open source session',
      'card.retry': 'Retry',
      'card.reasoning': 'Reasoning',
      'card.showReasoning': 'Show reasoning',
      'card.reasoningPreview': 'Reasoning preview ({shown}/{total} chars)',
      'card.loadFullReasoning': 'Load full reasoning',
      'card.loadingReasoning': 'Loading…',
      'card.loadReasoningFailed': 'Failed to load full reasoning',
      'card.collapseReasoning': 'Collapse',
      'card.neighborBefore': 'Earlier',
      'card.neighborAfter': 'Later',
      'card.error.not-found': 'Target session was not found or is not accessible',
      'card.error.range-not-found': 'Target event or turn is outside the session range',
      'card.error.invalid-uri': 'Malformed session:// address',
      'card.error.too-large': 'Referenced range exceeds display limit; narrow the span',
      'card.error.event-seq-unavailable': 'Target session snapshot has no stable event sequence',
      'card.error.default': 'Unable to resolve session reference',
      'action.copyUri': 'Copy session:// address',
      'action.copiedUri': 'Copied session:// address',
      'action.copyFailed': 'Failed to copy address',
      'selection.citeUri': 'Copy session address',
      'settings.title': 'Reference auto-expansion settings',
      'settings.subtitle': 'Applied immediately on save without restarting; unsaved edits are discarded when leaving this page.',
      'settings.loading': 'Loading configuration…',
      'settings.unavailable': 'Plugin configuration is not served to this client (plugin inactive or not uniquely mounted).',
      'settings.readOnly': 'Configuration document is read-only and cannot be saved.',
      'settings.autoHydrate.label': 'Auto-expand references',
      'settings.autoHydrate.desc': 'Expand session:// targets into reference context before model inference when new messages cite them (single-hop, never recursive).',
      'settings.reasoningPreviewChars.label': 'Reasoning preview characters',
      'settings.reasoningPreviewChars.desc': 'Reasoning preview length in auto-expanded blocks and reference cards when ?type=reasoning is not given (explicit ?type=reasoning still reads full text). Range 40–4000.',
      'settings.maxHydrateUris.label': 'Max references per message',
      'settings.maxHydrateUris.desc': 'Maximum session:// URIs auto-expanded from one inbound message (default 5, range 1–50); extras remain pointer notices.',
      'settings.maxHydrateChars.label': 'Per-step expansion budget',
      'settings.maxHydrateChars.desc': 'Total character budget of auto-expanded reference text in one model step (default 12000, range 512–200000). Exceeding projections fall back to pointer notices.',
      'settings.maxAutoSpan.label': 'Max auto-expand span',
      'settings.maxAutoSpan.desc': 'Ranges wider than this span are not auto-expanded and only show a pointer notice (default 6, range 1–200), avoiding context flooding.',
      'settings.save': 'Save',
      'settings.reset': 'Reset to defaults',
      'settings.saving': 'Saving…',
      'settings.saved': 'Saved; applied immediately',
      'settings.saveFailed': 'Save failed: overridden by a higher layer or read-only document',
      'settings.invalidField': '{label} must be an integer between {min} and {max}',
    }

    const CSS_TEXT = [
      '.dshsa-stack { display: flex; flex-direction: column; gap: 8px; margin: 4px 0; }',
      '.dshsa-card { border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-md, 10px); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); box-shadow: var(--dsw-shadow-lv2, var(--dsw-shadow-lv1)); overflow: hidden; font: var(--dsw-font-xs-13, 13px/1.55 sans-serif); min-height: 64px; }',
      '.dshsa-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; padding: 7px 11px; background: var(--dsw-alias-bg-layer-2); border-bottom: 1px solid var(--dsw-alias-border-l1); }',
      '.dshsa-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; min-width: 0; }',
      '.dshsa-badge { display: inline-flex; align-items: center; padding: 1px 7px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-brand-primary); font-size: calc(11px + var(--dsh-content-font-delta, 0px)); font-weight: 600; white-space: nowrap; }',
      '.dshsa-title-btn { background: transparent; border: none; padding: 0; font: inherit; font-weight: 600; color: var(--dsw-alias-label-primary); max-width: 220px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; cursor: pointer; text-decoration: underline; text-decoration-color: var(--dsw-alias-border-l2); text-underline-offset: 2px; }',
      '.dshsa-title-btn:hover { color: var(--dsw-alias-brand-primary); }',
      '.dshsa-title-text { font-weight: 600; color: var(--dsw-alias-label-primary); max-width: 220px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.dshsa-coord { display: inline-flex; align-items: center; padding: 1px 6px; border-radius: var(--dsw-radius-sm, 5px); background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-border-l1); font-family: var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: calc(11px + var(--dsh-content-font-delta, 0px)); color: var(--dsw-alias-label-primary); white-space: nowrap; }',
      '.dshsa-uri { font-family: var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: calc(11px + var(--dsh-content-font-delta, 0px)); color: var(--dsw-alias-label-secondary); white-space: nowrap; }',
      '.dshsa-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }',
      '.dshsa-btn { padding: 2px 8px; min-width: 58px; border-radius: var(--dsw-radius-sm, 6px); border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-secondary); font-size: calc(11.5px + var(--dsh-content-font-delta, 0px)); line-height: 1.4; cursor: pointer; white-space: nowrap; }',
      '.dshsa-btn:hover:not(:disabled) { border-color: var(--dsw-alias-border-l2); color: var(--dsw-alias-label-primary); }',
      '.dshsa-btn[aria-pressed="true"] { border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-brand-primary); }',
      '.dshsa-btn:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }',
      '.dshsa-btn:disabled { opacity: 0.42; cursor: default; }',
      '.dshsa-body { padding: 9px 12px; display: flex; flex-direction: column; gap: 8px; }',
      '.dshsa-frag { display: flex; flex-direction: column; gap: 4px; }',
      '.dshsa-frag-head { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: calc(11.5px + var(--dsh-content-font-delta, 0px)); color: var(--dsw-alias-label-secondary); }',
      '.dshsa-text { margin: 0; white-space: pre-wrap; word-break: break-word; color: var(--dsw-alias-label-primary); font-family: inherit; max-height: 320px; overflow-y: auto; border-radius: 4px; }',
      '.dshsa-md { max-height: 320px; overflow-y: auto; overflow-x: hidden; border-radius: 4px; color: var(--dsw-alias-label-primary); font-size: calc(12.5px + var(--dsh-content-font-delta, 0px)); line-height: 1.6; }',
      '.dshsa-md pre { max-width: 100%; overflow-x: auto; }',
      '.dshsa-text:focus-visible, .dshsa-reasoning-text:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }',
      '.dshsa-reasoning { padding: 7px 10px; border-radius: var(--dsw-radius-sm, 7px); border: 1px dashed var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-2); display: flex; flex-direction: column; gap: 5px; }',
      '.dshsa-reasoning-text { margin: 0; white-space: pre-wrap; word-break: break-word; font-size: calc(12px + var(--dsh-content-font-delta, 0px)); color: var(--dsw-alias-label-secondary); max-height: 260px; overflow-y: auto; border-radius: 4px; }',
      '.dshsa-neighbors { display: flex; flex-direction: column; gap: 4px; padding: 6px 8px; border-radius: var(--dsw-radius-sm, 7px); background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l1); }',
      '.dshsa-neighbor-row { display: flex; align-items: baseline; gap: 6px; font-size: calc(12px + var(--dsh-content-font-delta, 0px)); color: var(--dsw-alias-label-secondary); }',
      '.dshsa-neighbor-tag { font-size: calc(10.5px + var(--dsh-content-font-delta, 0px)); padding: 0 5px; border-radius: 4px; border: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-secondary); white-space: nowrap; }',
      '.dshsa-neighbor-link { background: transparent; border: none; padding: 0; color: var(--dsw-alias-brand-primary); font-family: var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: calc(11px + var(--dsh-content-font-delta, 0px)); cursor: pointer; white-space: nowrap; }',
      '.dshsa-neighbor-link:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); border-radius: 3px; }',
      '.dshsa-neighbor-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.dshsa-status { font-size: calc(12px + var(--dsh-content-font-delta, 0px)); color: var(--dsw-alias-label-secondary); }',
      '.dshsa-error-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: calc(12px + var(--dsh-content-font-delta, 0px)); color: var(--dsw-alias-state-error-primary); }',
      '.dshsa-icon-btn { display: inline-flex; align-items: center; justify-content: center; width: calc(28px + var(--dsh-content-font-delta, 0px)); height: calc(28px + var(--dsh-content-font-delta, 0px)); padding: 6px; border: 1px solid transparent; border-radius: var(--dsw-radius-sm, 6px); background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; }',
      '.dshsa-icon-btn svg { width: calc(15px + var(--dsh-content-font-delta, 0px)); height: calc(15px + var(--dsh-content-font-delta, 0px)); }',
      '.dshsa-icon-btn:hover { border-color: var(--dsw-alias-border-l1); color: var(--dsw-alias-label-primary); }',
      '.dshsa-icon-btn:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }',
      '.dshsa-icon-btn[data-copied="ok"] { color: var(--dsw-alias-state-success-primary); }',
      '.dshsa-icon-btn[data-copied="err"] { color: var(--dsw-alias-state-error-primary); }',
      '@keyframes dshsa-copy-pop { 0% { transform: scale(0.92); opacity: 0.75; } 60% { transform: scale(1.06); opacity: 1; } 100% { transform: scale(1); opacity: 1; } }',
      '@keyframes dshsa-check-draw { from { stroke-dashoffset: 20; } to { stroke-dashoffset: 0; } }',
      '.dshsa-pill-btn { display: inline-flex; align-items: center; justify-content: center; gap: 5px; padding: 5px 10px; border: 0; border-left: 1px solid var(--dsw-alias-border-l2); background: transparent; color: var(--dsw-alias-label-primary); font: var(--dsw-font-xs-13, 13px sans-serif); white-space: nowrap; cursor: pointer; transition: color 160ms ease, background-color 160ms ease, opacity 160ms ease; }',
      '.dshsa-pill-btn:hover { color: var(--dsw-alias-brand-primary); background: var(--dsw-alias-bg-layer-2); }',
      '.dshsa-pill-btn:disabled { opacity: 0.62; cursor: default; }',
      '.dshsa-pill-inner { display: inline-flex; align-items: center; justify-content: center; gap: 5px; }',
      '.dshsa-pill-inner svg { width: 14px; height: 14px; flex: none; }',
      '.dshsa-pill-btn[data-copied="ok"], .dshsa-pill-btn[data-copied="ok"]:hover { color: var(--dsw-alias-state-success-primary); background: var(--dsw-alias-bg-layer-2); font-weight: 600; }',
      '.dshsa-pill-btn[data-copied="ok"] .dshsa-pill-inner { animation: dshsa-copy-pop 240ms ease-out; }',
      '.dshsa-pill-btn[data-copied="err"], .dshsa-pill-btn[data-copied="err"]:hover { color: var(--dsw-alias-state-error-primary); background: var(--dsw-alias-bg-layer-2); }',
      '.dshsa-check-path { stroke-dasharray: 20; animation: dshsa-check-draw 280ms ease-out forwards; }',
      '@media (prefers-reduced-motion: reduce) { .dshsa-pill-btn, .dshsa-pill-btn[data-copied="ok"] .dshsa-pill-inner, .dshsa-check-path { transition: none; animation: none; } .dshsa-check-path { stroke-dasharray: none; } }',
      '.dshsa-pill-btn:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: -2px; }',
      '.dshsa-settings { border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-md, 10px); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); padding: 12px 14px; display: flex; flex-direction: column; gap: 10px; font-size: calc(12.5px + var(--dsh-content-font-delta, 0px)); }',
      '.dshsa-settings-head { display: flex; flex-direction: column; gap: 3px; padding-bottom: 6px; border-bottom: 1px solid var(--dsw-alias-border-l1); }',
      '.dshsa-settings-title { font-size: calc(13px + var(--dsh-content-font-delta, 0px)); font-weight: 600; color: var(--dsw-alias-label-primary); }',
      '.dshsa-settings-hint { font-size: calc(11.5px + var(--dsh-content-font-delta, 0px)); color: var(--dsw-alias-label-secondary); }',
      '.dshsa-setting-row { display: flex; flex-direction: column; gap: 4px; }',
      '.dshsa-setting-top { display: flex; align-items: center; justify-content: space-between; gap: 12px; }',
      '.dshsa-setting-label { font-weight: 500; color: var(--dsw-alias-label-primary); }',
      '.dshsa-setting-desc { font-size: calc(11.5px + var(--dsh-content-font-delta, 0px)); color: var(--dsw-alias-label-secondary); line-height: 1.5; }',
      '.dshsa-setting-input { width: 130px; box-sizing: border-box; padding: 4px 8px; border-radius: var(--dsw-radius-sm, 6px); border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font: inherit; }',
      '.dshsa-setting-input:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }',
      '.dshsa-setting-input[aria-invalid="true"] { border-color: var(--dsw-alias-state-error-primary); }',
      '.dshsa-setting-check { display: inline-flex; align-items: center; gap: 8px; cursor: pointer; font-weight: 500; color: var(--dsw-alias-label-primary); }',
      '.dshsa-setting-footer { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; padding-top: 4px; border-top: 1px solid var(--dsw-alias-border-l1); }',
      '.dshsa-btn-primary { border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-brand-primary); font-weight: 600; min-width: 64px; }',
      '.dshsa-setting-note { font-size: calc(11.5px + var(--dsh-content-font-delta, 0px)); color: var(--dsw-alias-state-success-primary); }',
      '.dshsa-setting-err { font-size: calc(11.5px + var(--dsh-content-font-delta, 0px)); color: var(--dsw-alias-state-error-primary); }',
      '.dshsa-sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }',
    ].join('\n')

    const INLINE_URI_RE = /session:\/\/[A-Za-z0-9._-]{1,160}\/(?:events\/\d+(?:-\d+)?|turn\/\d+(?:\/message\/\d+|-\d+)?)(?:\?[A-Za-z0-9=&_%.-]+)?/gu

    function extractUrisFromText(text) {
      if (typeof text !== 'string' || !text.includes('session://')) return []
      const seen = new Set()
      const out = []
      for (const m of text.matchAll(INLINE_URI_RE)) {
        const uri = m[0].replace(/[.,;:!?)]+$/u, '')
        if (!seen.has(uri)) {
          seen.add(uri)
          out.push(uri)
          if (out.length >= 8) break
        }
      }
      return out
    }

    /** Split `session://<long-id>/<coord>` into compact short-id + prominent coordinate pill. */
    function summarizeUriParts(uri) {
      const m = /^session:\/\/([^/]+)\/([^?]+)(\?.*)?$/u.exec(String(uri ?? ''))
      if (!m) return { shortHost: uri, coord: '' }
      const id = m[1]
      const shortId = id.length > 18 ? `${id.slice(0, 10)}…${id.slice(-4)}` : id
      const queryHint = m[3] ? (m[3].includes('type=reasoning') ? ' · reasoning' : m[3].includes('offset=') ? ' · slice' : '') : ''
      return {
        shortHost: `session://${shortId}`,
        coord: `${m[2]}${queryHint}`,
      }
    }

    function sessionIdFromUri(uri) {
      const match = /^session:\/\/([^/]+)\//u.exec(String(uri ?? ''))
      return match?.[1]
    }

    function formatText(t, key, params) {
      let base = typeof t === 'function' ? t(key, params) : undefined
      if (typeof base !== 'string' || base === key) base = ZH[key] ?? EN[key] ?? key
      if (params && typeof base === 'string') {
        for (const [k, v] of Object.entries(params)) {
          base = base.replace(`{${k}}`, String(v))
        }
      }
      return base
    }

    function roleLabelOf(t, role) {
      const key = `card.role.${role}`
      const translated = typeof t === 'function' ? t(key) : undefined
      if (typeof translated === 'string' && translated !== key) return translated
      return ZH[key] ?? EN[key] ?? String(role ?? '')
    }

    function errorLabelOf(t, code) {
      const key = `card.error.${code}`
      const translated = typeof t === 'function' ? t(key) : undefined
      if (typeof translated === 'string' && translated !== key) return translated
      if (ZH[key] || EN[key]) return formatText(t, key)
      return formatText(t, 'card.error.default')
    }

    async function writeClipboard(text) {
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(text)
          return true
        }
      } catch {
        /* fallback */
      }
      return false
    }

    function strictJsonCodec() {
      return {
        mode: 'strict',
        typeSymbol: 'JsonValue',
        create: () => ({ parse: value => value }),
        jsonSchema: {},
      }
    }

    function methodDescriptor(method, parameters) {
      return {
        id: `${PACKAGE_ID}#${REMOTE_NS}/${method}`,
        service: REMOTE_NS,
        namespace: REMOTE_NS,
        method,
        invocation: { kind: 'direct' },
        parameters: parameters.map(name => ({
          name, wire: name, source: 'json', codec: strictJsonCodec(),
        })),
        result: strictJsonCodec(),
      }
    }

    const REMOTE_CONTRIBUTION = {
      package: PACKAGE_ID,
      descriptors: [
        methodDescriptor('resolve', ['sessionId', 'uri', 'before', 'after']),
        methodDescriptor('locateMessage', ['sessionId', 'messageId', 'selectedText']),
      ],
    }

    function optionalService(ctx, key) {
      try {
        return ctx.get(key, false)
      } catch {
        try { return ctx.get(key) } catch { return undefined }
      }
    }

    function createRemoteCaller(ctx) {
      let mountPromise
      const dispose = () => {
        void mountPromise?.then(fn => fn?.(), () => {})
      }
      const call = async (method, ...args) => {
        const remote = optionalService(ctx, 'remote')
        if (!remote) throw new Error('remote-unavailable')
        let api = optionalService(ctx, `remote.${REMOTE_NS}`)
        if (!api) {
          if (typeof remote.$mount !== 'function') throw new Error('remote-mount-unavailable')
          mountPromise ??= remote.$mount(REMOTE_CONTRIBUTION)
          try {
            await mountPromise
          } catch (err) {
            mountPromise = undefined
            throw err
          }
          api = optionalService(ctx, `remote.${REMOTE_NS}`)
        }
        if (!api || typeof api[method] !== 'function') {
          throw new Error('remote-method-unavailable')
        }
        const res = await api[method](...args)
        if (res !== null && typeof res === 'object' && typeof res.ok === 'boolean' && ('value' in res || 'error' in res)) {
          // Disambiguate Typert RemoteResult envelope `{ ok, value }` / `{ ok: false, error: { code, message } }`
          // from our own domain result `{ ok: false, error: 'not-found' }` (where error is a string).
          if ('value' in res) return res.value
          if (!res.ok && typeof res.error === 'object' && res.error !== null) {
            throw new Error(String(res.error.code ?? res.error.message ?? 'remote-failed'))
          }
        }
        return res
      }
      return { call, dispose }
    }

    function AddressIcon({ state }) {
      if (state === 'ok') {
        return h('svg', { viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' },
          h('path', { className: 'dshsa-check-path', d: 'M3.2 8.4 6.5 11.7 12.8 4.8', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' }))
      }
      return h('svg', { viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' },
        h('path', { d: 'M6.6 9.4a2.8 2.8 0 0 0 4 0l2-2a2.8 2.8 0 0 0-4-4l-1.1 1.1', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' }),
        h('path', { d: 'M9.4 6.6a2.8 2.8 0 0 0-4 0l-2 2a2.8 2.8 0 0 0 4 4l1.1-1.1', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' }))
    }

    function ReasoningView({ fragment, rpcCall, t }) {
      const bodyId = typeof useId === 'function' ? useId() : undefined
      const [fullText, setFullText] = useState(null)
      const [open, setOpen] = useState(!fragment.preview)
      const [loading, setLoading] = useState(false)
      const [failed, setFailed] = useState(false)

      const loadFull = useCallback(async () => {
        if (fullText !== null) { setOpen(true); return }
        setLoading(true)
        setFailed(false)
        try {
          const res = await rpcCall('resolve', sessionIdFromUri(fragment.uri), fragment.uri, 0, 0)
          if (res?.ok && res.fragments?.[0]?.text) {
            setFullText(res.fragments[0].text)
            setOpen(true)
          } else {
            setFailed(true)
          }
        } catch {
          setFailed(true)
        } finally {
          setLoading(false)
        }
      }, [fragment.uri, fullText, rpcCall])

      const display = fullText ?? fragment.text
      const label = fragment.preview && fullText === null
        ? formatText(t, 'card.reasoningPreview', { shown: fragment.chars, total: fragment.totalChars })
        : formatText(t, 'card.reasoning')

      return h('div', { className: 'dshsa-reasoning' },
        h('div', { className: 'dshsa-frag-head' },
          h('span', null, label),
          h('button', {
            type: 'button',
            className: 'dshsa-btn',
            'aria-expanded': open,
            'aria-controls': bodyId,
            onClick: () => setOpen(v => !v),
          }, open ? formatText(t, 'card.collapseReasoning') : formatText(t, 'card.showReasoning')),
          fragment.truncated && fullText === null
            ? h('button', { type: 'button', className: 'dshsa-btn', disabled: loading, onClick: loadFull },
              loading ? formatText(t, 'card.loadingReasoning') : formatText(t, 'card.loadFullReasoning'))
            : null,
          failed ? h('span', { className: 'dshsa-error-row' }, formatText(t, 'card.loadReasoningFailed')) : null,
        ),
        open && display ? h('pre', { id: bodyId, className: 'dshsa-reasoning-text', tabIndex: 0 }, display) : null,
      )
    }

    function SessionProjectionCard({ initialUri, currentSessionId, rpcCall, openSession, t }) {
      const [activeUri, setActiveUri] = useState(initialUri)
      const [beforeCount, setBeforeCount] = useState(0)
      const [afterCount, setAfterCount] = useState(0)
      const [reloadSeq, setReloadSeq] = useState(0)
      const [state, setState] = useState({ loading: true, data: null, error: null })
      const [rawView, setRawView] = useState(false)

      useEffect(() => {
        setActiveUri(initialUri)
        setBeforeCount(0)
        setAfterCount(0)
      }, [initialUri])

      useEffect(() => {
        let cancelled = false
        setState(prev => ({ ...prev, loading: true, error: null }))
        rpcCall('resolve', sessionIdFromUri(activeUri), activeUri, beforeCount, afterCount)
          .then(res => {
            if (cancelled) return
            if (!res?.ok) setState({ loading: false, data: null, error: String(res?.error ?? 'default') })
            else setState({ loading: false, data: res, error: null })
          })
          .catch(() => {
            if (!cancelled) setState({ loading: false, data: null, error: 'default' })
          })
        return () => { cancelled = true }
      }, [activeUri, beforeCount, afterCount, reloadSeq, rpcCall])

      const data = state.data

      const canLoadEarlier = Boolean(data && data.hasMoreBefore !== false && (data.prevUri || beforeCount > 0) && beforeCount < 20
        && (beforeCount === 0 || (data.neighbors?.before?.length ?? 0) >= beforeCount))
      const canLoadLater = Boolean(data && data.hasMoreAfter !== false && (data.nextUri || afterCount > 0) && afterCount < 20
        && (afterCount === 0 || (data.neighbors?.after?.length ?? 0) >= afterCount))
      const canOpenOtherSession = Boolean(openSession && data?.sessionId && data.sessionId !== currentSessionId)
      const uriParts = useMemo(() => summarizeUriParts(activeUri), [activeUri])
      const hasTextFragments = Boolean(data?.fragments?.some(f => f.blockType !== 'reasoning'))
      const effectiveRaw = rawView || !MarkdownText
      const mdLabels = useMemo(() => ({
        code: {
          copyLabel: formatText(t, 'md.copy'),
          copiedLabel: formatText(t, 'md.copied'),
          toolbarLabels: {
            codeLabel: formatText(t, 'md.code'),
            wrapLabel: formatText(t, 'md.wrap'),
            unwrapLabel: formatText(t, 'md.unwrap'),
          },
        },
        footnotes: formatText(t, 'md.footnotes'),
      }), [t])

      const renderNeighborList = (items, tagKey) => {
        if (!Array.isArray(items) || items.length === 0) return null
        return h('div', { className: 'dshsa-neighbors' },
          items.map(item => {
            const rLabel = roleLabelOf(t, item.role)
            const preview = item.text ?? item.reasoningPreview ?? ''
            const shortCoord = item.eventSeq !== undefined ? `#${item.eventSeq}` : `T${item.turn}`
            return h('div', { key: item.uri, className: 'dshsa-neighbor-row' },
              h('span', { className: 'dshsa-neighbor-tag' }, `${formatText(t, tagKey)} · ${rLabel}`),
              h('button', {
                type: 'button',
                className: 'dshsa-neighbor-link',
                'aria-label': `${formatText(t, tagKey)} ${shortCoord} ${rLabel}: ${preview.slice(0, 60)}`,
                onClick: () => { setActiveUri(item.uri); setBeforeCount(0); setAfterCount(0) },
                title: item.uri,
              }, shortCoord),
              h('span', { className: 'dshsa-neighbor-text' }, preview),
            )
          }))
      }

      return h('section', {
        className: 'dshsa-card',
        'aria-label': formatText(t, 'card.a11y', { uri: activeUri }),
        'aria-busy': state.loading || undefined,
        'data-session-projection': activeUri,
      },
      h('div', { className: 'dshsa-head' },
        h('div', { className: 'dshsa-meta' },
          h('span', { className: 'dshsa-badge' }, formatText(t, 'card.badge')),
          data?.sessionTitle
            ? (canOpenOtherSession
              ? h('button', {
                type: 'button',
                className: 'dshsa-title-btn',
                title: `${formatText(t, 'card.openSession')}: ${data.sessionTitle}`,
                onClick: () => openSession(data.sessionId),
              }, data.sessionTitle)
              : h('span', { className: 'dshsa-title-text', title: data.sessionTitle }, data.sessionTitle))
            : null,
          uriParts.coord ? h('code', { className: 'dshsa-coord', title: activeUri }, uriParts.coord) : null,
          h('code', { className: 'dshsa-uri', title: activeUri }, uriParts.shortHost),
        ),
        h('div', { className: 'dshsa-controls' },
          activeUri !== initialUri ? h('button', {
            type: 'button',
            className: 'dshsa-btn',
            onClick: () => { setActiveUri(initialUri); setBeforeCount(0); setAfterCount(0) },
          }, formatText(t, 'card.backToOrigin')) : null,
          h('button', {
            type: 'button',
            className: 'dshsa-btn',
            disabled: state.loading || !canLoadEarlier,
            onClick: () => setBeforeCount(c => Math.min(20, c + 2)),
          }, formatText(t, 'card.earlier')),
          h('button', {
            type: 'button',
            className: 'dshsa-btn',
            disabled: state.loading || !canLoadLater,
            onClick: () => setAfterCount(c => Math.min(20, c + 2)),
          }, formatText(t, 'card.later')),
          MarkdownText && hasTextFragments ? h('button', {
            type: 'button',
            className: 'dshsa-btn',
            title: formatText(t, rawView ? 'card.renderedTitle' : 'card.rawTitle'),
            'aria-label': formatText(t, rawView ? 'card.renderedTitle' : 'card.rawTitle'),
            'aria-pressed': rawView,
            onClick: () => setRawView(v => !v),
          }, formatText(t, rawView ? 'card.showRendered' : 'card.showRaw')) : null,
          canOpenOtherSession && !data?.sessionTitle ? h('button', {
            type: 'button',
            className: 'dshsa-btn',
            onClick: () => openSession(data.sessionId),
          }, formatText(t, 'card.openSession')) : null,
        ),
      ),
      h('div', { className: 'dshsa-body' },
        state.loading && !data ? h('div', { className: 'dshsa-status' }, formatText(t, 'card.loading')) : null,
        state.loading && data ? h('div', { className: 'dshsa-status' }, formatText(t, 'card.loadingMore')) : null,
        state.error ? h('div', { className: 'dshsa-error-row' },
          h('span', null, errorLabelOf(t, state.error)),
          h('button', {
            type: 'button',
            className: 'dshsa-btn',
            onClick: () => setReloadSeq(n => n + 1),
          }, formatText(t, 'card.retry')),
        ) : null,
        data ? renderNeighborList(data.neighbors?.before, 'card.neighborBefore') : null,
        data && data.fragments.length === 0 ? h('div', { className: 'dshsa-status' }, formatText(t, 'card.empty')) : null,
        data ? data.fragments.map((frag, idx) => (
          frag.blockType === 'reasoning'
            ? h(ReasoningView, { key: `${frag.uri}-${idx}`, fragment: frag, rpcCall, t })
            : h('div', { key: `${frag.uri}-${idx}`, className: 'dshsa-frag' },
              h('div', { className: 'dshsa-frag-head' },
                h('span', null, `${formatText(t, 'card.turn', { turn: frag.turn })} · ${roleLabelOf(t, frag.role)}`),
                frag.eventSeq !== undefined ? h('code', { className: 'dshsa-coord' }, `events/${frag.eventSeq}`) : null,
              ),
              effectiveRaw
                ? h('pre', { className: 'dshsa-text', tabIndex: 0 }, frag.text)
                : h('div', { className: 'dshsa-md' },
                  h(MarkdownText, { text: frag.text, streaming: false, labels: mdLabels, variant: 'compact' })),
            )
        )) : null,
        data ? renderNeighborList(data.neighbors?.after, 'card.neighborAfter') : null,
      ))
    }

    function createFenceComponent(rpcCall, openSession) {
      return function SessionFenceLayer(props) {
        if (props.streaming) return props.children
        const uris = extractUrisFromText(props.code)
        if (uris.length === 0) return props.children
        return h('div', { className: 'dshsa-stack' },
          uris.map(uri => h(SessionProjectionCard, {
            key: uri,
            initialUri: uri,
            currentSessionId: props.sessionId,
            rpcCall,
            openSession,
            t: props.t,
          })))
      }
    }

    function createCopyMessageUriAction(rpcCall) {
      return function CopyMessageUriButton(props) {
        const [status, setStatus] = useState(null)
        const [busy, setBusy] = useState(false)
        const timerRef = useRef(null)

        useEffect(() => () => {
          if (timerRef.current !== null) clearTimeout(timerRef.current)
        }, [])

        const showStatus = useCallback((next) => {
          setStatus(next)
          if (timerRef.current !== null) clearTimeout(timerRef.current)
          timerRef.current = setTimeout(() => {
            setStatus(null)
            timerRef.current = null
          }, 1200)
        }, [])

        const onClick = useCallback(async () => {
          if (busy || !props.sessionId || !props.messageId) return
          setBusy(true)
          try {
            const res = await rpcCall('locateMessage', props.sessionId, props.messageId, null)
            const uri = res?.ok ? res.uri : null
            if (uri && await writeClipboard(uri)) showStatus('ok')
            else showStatus('err')
          } catch {
            showStatus('err')
          } finally {
            setBusy(false)
          }
        }, [busy, props.messageId, props.sessionId, showStatus])

        const label = formatText(
          props.t,
          status === 'ok' ? 'action.copiedUri' : status === 'err' ? 'action.copyFailed' : 'action.copyUri',
        )
        return h('button', {
          type: 'button',
          className: 'dshsa-icon-btn',
          title: label,
          'aria-label': label,
          'data-copied': status ?? undefined,
          'data-action-ongoing': busy || status !== null ? '' : undefined,
          onClick,
        }, h(AddressIcon, { state: status }))
      }
    }

    function createSelectionCiteAction(rpcCall) {
      return function SelectionCopyUriButton(props) {
        const [status, setStatus] = useState(null)
        const [busy, setBusy] = useState(false)
        const timerRef = useRef(null)

        useEffect(() => () => {
          if (timerRef.current !== null) clearTimeout(timerRef.current)
        }, [])

        const scheduleDismiss = useCallback((ms) => {
          if (timerRef.current !== null) clearTimeout(timerRef.current)
          timerRef.current = setTimeout(() => {
            timerRef.current = null
            props.dismiss?.()
          }, ms)
        }, [props.dismiss])

        const onClick = useCallback(async () => {
          if (busy) return
          if (timerRef.current !== null) {
            clearTimeout(timerRef.current)
            timerRef.current = null
          }
          setBusy(true)
          setStatus(null)
          const selected = typeof props.readText === 'function' ? props.readText() : null
          if (!selected || !props.sessionId) {
            setStatus('err')
            setBusy(false)
            scheduleDismiss(1400)
            return
          }
          try {
            const res = await rpcCall('locateMessage', props.sessionId, null, selected)
            const uri = res?.ok ? res.uri : null
            if (uri && await writeClipboard(uri)) {
              setStatus('ok')
              // Copy does not consume the selection: keep original text selected and show confirmation first.
              scheduleDismiss(1200)
            } else {
              setStatus('err')
              scheduleDismiss(1400)
            }
          } catch {
            setStatus('err')
            scheduleDismiss(1400)
          } finally {
            setBusy(false)
          }
        }, [busy, props, rpcCall, scheduleDismiss])

        const label = status === 'ok' ? formatText(props.t, 'card.copied')
            : status === 'err' ? formatText(props.t, 'card.copyFailed')
              : formatText(props.t, 'selection.citeUri')
        return h('button', {
          type: 'button',
          className: 'dshsa-pill-btn',
          title: label,
          'aria-label': label,
          'data-copied': status ?? undefined,
          'aria-busy': busy || undefined,
          disabled: busy,
          onPointerDown: e => { e.preventDefault() },
          onClick,
        }, h('span', { className: 'dshsa-pill-inner' },
          status === 'ok' ? h(AddressIcon, { state: 'ok' }) : null,
          h('span', { 'aria-live': 'polite' }, label),
        ))
      }
    }

    const SETTING_FIELDS = [
      { key: 'autoHydrate', type: 'boolean', def: true },
      { key: 'reasoningPreviewChars', type: 'int', min: 40, max: 4000, def: 200 },
      { key: 'maxHydrateUris', type: 'int', min: 1, max: 50, def: 5 },
      { key: 'maxHydrateChars', type: 'int', min: 512, max: 200000, def: 12000 },
      { key: 'maxAutoSpan', type: 'int', min: 1, max: 200, def: 6 },
    ]

    function draftsFromSnapshot(snap) {
      const out = {}
      for (const f of SETTING_FIELDS) {
        const v = snap?.value && snap.value[f.key] !== undefined ? snap.value[f.key] : f.def
        out[f.key] = f.type === 'boolean' ? Boolean(v) : String(v)
      }
      return out
    }

    function ReferenceExpandSettings({ scope, t }) {
      const [snap, setSnap] = useState(() => scope.getSnapshot())
      const [drafts, setDrafts] = useState(() => draftsFromSnapshot(scope.getSnapshot()))
      const [saving, setSaving] = useState(false)
      const [notice, setNotice] = useState(null)

      useEffect(() => {
        setSnap(scope.getSnapshot())
        return scope.subscribe(() => setSnap(scope.getSnapshot()))
      }, [scope])

      useEffect(() => {
        setDrafts(draftsFromSnapshot(scope.getSnapshot()))
      }, [scope, snap.status, snap.revision])

      const accepted = snap?.value ?? {}
      const fieldErrors = {}
      let dirty = false
      for (const f of SETTING_FIELDS) {
        const cur = drafts[f.key]
        if (f.type === 'boolean') {
          if (Boolean(cur) !== Boolean(accepted[f.key])) dirty = true
          continue
        }
        const raw = String(cur ?? '').trim()
        const num = Number(raw)
        if (raw === '' || !Number.isInteger(num) || num < f.min || num > f.max) {
          fieldErrors[f.key] = formatText(t, 'settings.invalidField', {
            label: formatText(t, `settings.${f.key}.label`),
            min: f.min,
            max: f.max,
          })
        } else if (num !== accepted[f.key]) {
          dirty = true
        }
      }

      const writable = snap?.status === 'ready' && snap.writable !== false
      const hasError = Object.keys(fieldErrors).length > 0
      const canSave = writable && dirty && !hasError && !saving

      const editField = (key, value) => {
        setDrafts(prev => ({ ...prev, [key]: value }))
        setNotice(null)
      }

      const onSave = async () => {
        if (!canSave) return
        const userLayer = snap.user && typeof snap.user === 'object' ? snap.user : {}
        const baseLayer = snap.base && typeof snap.base === 'object' ? snap.base : {}
        const ops = []
        for (const f of SETTING_FIELDS) {
          const cur = drafts[f.key]
          const val = f.type === 'boolean' ? Boolean(cur) : Number(String(cur).trim())
          if (val === accepted[f.key]) continue
          if (Object.prototype.hasOwnProperty.call(baseLayer, f.key) && val === baseLayer[f.key]) {
            if (Object.prototype.hasOwnProperty.call(userLayer, f.key)) {
              ops.push({ op: 'unset', path: [f.key] })
            }
          } else {
            ops.push({ op: 'set', path: [f.key], value: val })
          }
        }
        if (ops.length === 0) return
        setSaving(true)
        setNotice(null)
        try {
          const ok = await scope.mutate(ops, snap.revision)
          setNotice(ok ? 'saved' : 'saveFailed')
        } catch {
          setNotice('saveFailed')
        } finally {
          setSaving(false)
        }
      }

      return h('div', { className: 'dshsa-settings', 'data-session-addressing-settings': 'true' },
        h('div', { className: 'dshsa-settings-head' },
          h('strong', { className: 'dshsa-settings-title' }, formatText(t, 'settings.title')),
          h('span', { className: 'dshsa-settings-hint' }, formatText(t, 'settings.subtitle')),
        ),
        snap?.status === 'loading' || snap?.status === undefined
          ? h('div', { className: 'dshsa-status' }, formatText(t, 'settings.loading'))
          : snap.status === 'unavailable'
            ? h('div', { className: 'dshsa-setting-err' }, formatText(t, 'settings.unavailable'))
            : h(React.Fragment, null,
              ...SETTING_FIELDS.map((f) => {
                const label = formatText(t, `settings.${f.key}.label`)
                if (f.type === 'boolean') {
                  return h('div', { key: f.key, className: 'dshsa-setting-row', 'data-setting-field': f.key },
                    h('label', { className: 'dshsa-setting-check' },
                      h('input', {
                        type: 'checkbox',
                        checked: Boolean(drafts[f.key]),
                        disabled: !writable || saving,
                        onChange: e => editField(f.key, Boolean(e?.target?.checked)),
                      }),
                      h('span', null, label),
                    ),
                    h('div', { className: 'dshsa-setting-desc' }, formatText(t, `settings.${f.key}.desc`)),
                  )
                }
                return h('div', { key: f.key, className: 'dshsa-setting-row', 'data-setting-field': f.key },
                  h('div', { className: 'dshsa-setting-top' },
                    h('label', { className: 'dshsa-setting-label', htmlFor: `dshsa-setting-${f.key}` }, label),
                    h('input', {
                      id: `dshsa-setting-${f.key}`,
                      type: 'number',
                      min: f.min,
                      max: f.max,
                      step: 1,
                      className: 'dshsa-setting-input',
                      value: drafts[f.key],
                      'aria-label': label,
                      'aria-invalid': fieldErrors[f.key] ? 'true' : undefined,
                      disabled: !writable || saving,
                      onChange: e => editField(f.key, e?.target?.value ?? ''),
                    }),
                  ),
                  h('div', { className: 'dshsa-setting-desc' }, formatText(t, `settings.${f.key}.desc`)),
                  fieldErrors[f.key] ? h('div', { className: 'dshsa-setting-err' }, fieldErrors[f.key]) : null,
                )
              }),
              h('div', { className: 'dshsa-setting-footer' },
                h('button', {
                  type: 'button',
                  className: 'dshsa-btn dshsa-btn-primary',
                  disabled: !canSave,
                  onClick: onSave,
                }, saving ? formatText(t, 'settings.saving') : formatText(t, 'settings.save')),
                h('button', {
                  type: 'button',
                  className: 'dshsa-btn',
                  disabled: saving || !writable,
                  onClick: () => {
                    const reset = {}
                    for (const f of SETTING_FIELDS) reset[f.key] = f.type === 'boolean' ? f.def : String(f.def)
                    setDrafts(reset)
                    setNotice(null)
                  },
                }, formatText(t, 'settings.reset')),
                notice === 'saved' ? h('span', { className: 'dshsa-setting-note', role: 'status' }, formatText(t, 'settings.saved')) : null,
                notice === 'saveFailed' ? h('span', { className: 'dshsa-setting-err', role: 'status' }, formatText(t, 'settings.saveFailed')) : null,
                snap.writable === false ? h('span', { className: 'dshsa-setting-err' }, formatText(t, 'settings.readOnly')) : null,
              ),
            ),
      )
    }

    function mountStyles() {
      if (typeof document === 'undefined' || !document.head) return () => {}
      const el = document.createElement('style')
      el.setAttribute(STYLE_ATTR, '1')
      el.textContent = CSS_TEXT
      document.head.appendChild(el)
      return () => { el.remove() }
    }

    return {
      inject: ['slots', 'locale', 'configForms'],
      apply(ctx) {
        ctx.effect(mountStyles, 'session-addressing: styles')
        ctx.effect(() => ctx.locale.register(LOCALE_NS, {
          zh: ZH, en: EN, ja: EN, es: EN, fr: EN, de: EN, ru: EN, pt: EN,
        }), 'session-addressing: locale')

        const rpc = createRemoteCaller(ctx)
        ctx.effect(() => rpc.dispose, 'session-addressing: remote')

        const openSession = (targetId) => {
          const ws = optionalService(ctx, 'uiWorkspace')
          if (typeof ws?.openSession === 'function') ws.openSession(targetId)
        }

        const FenceCard = createFenceComponent(rpc.call, openSession)
        const CopyUriAction = createCopyMessageUriAction(rpc.call)
        const SelectionCiteAction = createSelectionCiteAction(rpc.call)
        const settingsScope = ctx.configForms.get('session-addressing')
        const BundleSettingsEntry = (props) => props?.view === 'summary'
          ? null
          : h(ReferenceExpandSettings, { scope: settingsScope, t: props?.t })

        for (const fenceKey of ['session', 'session-ref']) {
          ctx.slots.inject('conversation.chat.markdown.fence', () => ctx.slots.register({
            name: 'conversation.chat.markdown.fence',
            key: fenceKey,
            id: `${PACKAGE_ID}/fence/${fenceKey}`,
            locale: LOCALE_NS,
          }, FenceCard))
        }

        ctx.slots.inject('conversation.chat.assistant-actions', () => ctx.slots.register({
          name: 'conversation.chat.assistant-actions',
          id: `${PACKAGE_ID}/assistant-copy-uri`,
          order: 15,
          locale: LOCALE_NS,
        }, CopyUriAction))

        ctx.slots.inject('conversation.chat.user-actions', () => ctx.slots.register({
          name: 'conversation.chat.user-actions',
          id: `${PACKAGE_ID}/user-copy-uri`,
          order: 15,
          locale: LOCALE_NS,
        }, CopyUriAction))

        ctx.slots.inject('conversation.chat.selection-actions', () => ctx.slots.register({
          name: 'conversation.chat.selection-actions',
          id: `${PACKAGE_ID}/selection-cite-uri`,
          order: 10,
          locale: LOCALE_NS,
        }, SelectionCiteAction))

        ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
          name: 'plugins.bundle.config',
          key: PACKAGE_ID,
          locale: LOCALE_NS,
        }, BundleSettingsEntry))
      },
    }
  },
})
