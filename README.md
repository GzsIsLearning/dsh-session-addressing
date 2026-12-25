# Session Addressing (`dsh-session-addressing`)

Architecture-agnostic `session://` context addressing for DeepSeek Harness. Built around **"write pointer, read projection"**: agents and humans exchange compact `session://<id>/events/<seq>` coordinates instead of paraphrasing transcripts—saving output tokens, preserving verbatim provenance, and exposing reasoning chains on demand.

基于 **“写指针、读投影”（Write Pointer, Read Projection）** 的通用 DSH 会话寻址插件。针对 Multi-Agent 协作中的有损转述、输出 Token 成本高与二手摘要无法溯源问题，直接传递事件与思考链的精确坐标。

## 安装（Install）

### 桌面版（DSH Desktop，推荐）

打开 **插件 → 添加插件 → 安装第三方插件**，填入：

```text
github:GzsIsLearning/dsh-session-addressing
```

安装后点击「立即启用」并按提示完成启用。桌面版 profile 由 Electron 管理，推荐使用应用内插件管理界面安装。

### Web profile（CLI）

`dsh plugin` 会将包管理参数转发给 profile 内的 pnpm；安装后重启一次 Web 服务使组合生效：

```sh
dsh plugin --profile web add github:GzsIsLearning/dsh-session-addressing
dsh --profile web
```

### 本地源码（开发 / link 安装）

仓库依赖 `@deepseek-ai/schemastery`（已在 `package.json` 声明）。如果是本地克隆后以 `link:` 方式挂载，请先在包目录安装一次依赖：

```sh
git clone https://github.com/GzsIsLearning/dsh-session-addressing.git
cd dsh-session-addressing
pnpm install        # 或 npm install
dsh plugin --profile web add /absolute/path/to/dsh-session-addressing
```

## 术语说明：为什么界面与文档用「引用展开」而不是「水合」

「水合（Hydration）」在软件工程里原指 SSR 把静态 HTML 骨架挂载成有状态组件，或 ORM 填充惰性代理对象；而本插件并不替换消息原文，只是在模型推理前把 `session://` 指针指向的内容**额外展开成一段 `<reference-data>` 参考块**。因此面向用户的界面、设置项与文档统一使用 **「引用展开 / 自动展开」**（英文 UI 用 `auto-expand`），不再出现「水合」字样。

内部代码标识（`autoHydrate` 配置键、`hydration.js`、`hydrateMessages`）为保持已保存配置与外部调用兼容而保留不变；持久化的 `source.kind` 标识为 `'session-addressing'`。

## Core capabilities / 核心能力

1. **Auto-expand on receive (`agent/pre-step`) / 接收侧自动展开**
   - Inbound messages containing `session://` URIs automatically expand before the model step into bounded `<reference-data>` blocks (verbatim visible text + bounded reasoning preview + `prev`/`next` neighbor links).
   - 接收消息中的 `session://` 在推理前自动展开为 `<reference-data>`（可见正文 + 思考预览 + 邻接坐标），按 canonical URI 每会话去重。

2. **Single-hop & projection boundaries (intentional anti-recursion design) / 单跳防递归与投影边界（刻意设计）**
   - `source.kind === 'session-addressing'` 的参考注入块不会再次扫描、也不会进入 `session://` 投影图：这样可避免「引用块里又含 `prev`/`next`/`full` 链接」造成的循环展开或引用嵌套回声。代价是注入块本身不能用 `session_read` 直接寻址；转发证据时应转发它的**原始源事件地址**。
   - `source.kind === 'agent-message'` 的 Agent 间中继消息、`tool/call` 参数与 `tool/result` 输出正文默认不进入可见投影（延续 `session_history` 的安全投影约定：不把工具负载或宿主指令文本作为可扩散引用体；`tool/call` 仅投影 `call <name>`，`tool/result` 投影完成状态摘要）。**Agent 之间互相举证时，请引用 assistant 的文本结论事件或 `?type=reasoning` 思考事件**，不要引用 `tool/result` 事件。

3. **On-Demand Progressive Disclosure (`session_read`) / 渐进式展开工具**
   - Supports `before` / `after` neighbor windows (`0..20`), full verbatim reasoning via `?type=reasoning`, code-point slices via `offset`/`limit`, and search/list coordinates across sessions.
   - 支持邻接窗口、`?type=reasoning` 全文思考、`offset`/`limit` 精确字符切片（适合超大事件避免触发预算降级）。

4. **Compact Chat UI Cards & Clipboard Address Copying / 精简引用卡片与会话地址复制**
   - ` ```session ` / ` ```session-ref ` fences render **in-place projection cards** exactly where the fence sits in the message (the raw URI string inside the fence is replaced by the card, and turn-end tail cards are intentionally disabled so bare URIs never pile up at the end of a message).
   - Cards carry a soft official shadow (`--dsw-shadow-lv2`), **Earlier / Later context**, collapsible reasoning preview/full text, and click-to-open source session. Visible message text renders with the host's own Markdown renderer (`compact` variant) by default and offers a per-card **原文 / 预览** toggle to switch between exact verbatim source and rendered Markdown. Reasoning stays plain text so CoT symbols never get mangled. There are no per-card copy/insert buttons—select text to copy directly.
   - Message action bars keep an icon button to copy the message's `session://` address. Selecting text offers **「复制会话地址」**, which copies the exact code-point `session://` URI (`?offset=&limit=`) straight to the clipboard, shows an animated green check + 「已复制」 in place for ~1.2s while keeping the original text selection intact, and then auto-dismisses the menu (reduced-motion preferences respected).

5. **Live Settings on the Plugin Page / 插件页实时参数设置**
   - Open **插件管理 → 会话透明寻址** bundle page; the settings form sits directly between the description and component rows (`plugins.bundle.config`).
   - All fields are `.volatile()`: click **保存** and they apply immediately without restarting DSH. Leaving the page discards unsaved drafts.

| 设置项（字段名） | 默认值 | 可调范围 | 作用 |
|---|---|---|---|
| 自动展开引用（`autoHydrate`） | `true` | 开 / 关 | 是否在推理前自动展开新收到消息里的 `session://` |
| 思考预览字数（`reasoningPreviewChars`） | `200` | 40–4000 | 未显式加 `?type=reasoning` 时附带的思考链预览长度（作用于自动展开、`session_read` 和 GUI 卡片） |
| 单次最多展开引用数（`maxHydrateUris`） | `5` | 1–50 | 一条入站消息里最多自动展开多少个 URI，超出的只给提示 |
| 单步展开字符预算（`maxHydrateChars`） | `12000` | 512–200000 | 单个推理步自动展开参考正文的累计字符上限，超出降级为指针提示 |
| 自动展开最大区间（`maxAutoSpan`） | `6` | 1–200 | `events/a-b` 或 `turn/a-b` 跨度超过该值时不自动展开（>6 对应 wide-range 降级） |

## URI grammar / 地址语法

- Event or span: `session://<sessionId>/events/<seq>[-<toSeq>]`
- Turn shorthand: `session://<sessionId>/turn/<turn>[-<toTurn>]` (turn-level spans expand every event in the turn and can exhaust the per-step character budget quickly; prefer single events or `offset`/`limit` slices)
- Turn message: `session://<sessionId>/turn/<turn>/message/<index>`
- Query parameters: `type=text|reasoning`, `block=<1-based>`, `offset=<cp>`, `limit=<cp>`, `role=user|assistant|tool`, `before=<0..20>`, `after=<0..20>`

## Test / 测试

```sh
node --test test/*.test.js
```

## License

[MIT](./LICENSE)
