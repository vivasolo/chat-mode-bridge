# chat-mode-bridge

把 chat-demo 的**数据内核**变成 DSH 的后台常驻层，通过工作模式切换在「聊天（网页记忆）」与原生工作模式之间切换。网页 UI 套壳不显示，数据层原样保留。

> **当前状态（v0.2.0，2026-12-14 17:50）**：`npm test` **71/71 通过**。按作者裁定做方向大改的第一步——**回传改为「本地全局记忆库命中选轮 + chat-demo 原话渲染」**，不新建第二套语义系统：
> - 选轮：`agent/pre-step` 取本轮用户输入全文作 query，按 `agent.session.header.cwd`（DSH 官方字段）映射到工作区对应的 `turns.db`（root-turns / fox-turns），调本地 `mcp-memory` 的 `search_turns`（关键词命中）**只查该库**；未登记的工作区不放行、绝不跨库串味。工作区映射读 `G:/WorkBuddy/mcp-memory/sources.json`，可用 `CHAT_BRIDGE_SOURCES` / `config.sourcesPath` 覆盖。
> - 渲染：命中轮次经 chat-demo 的 `isUsableReply` 过滤（成对、剔除失败/拒答/空正文）+ `toContextText` 只取 text 块与 READ_LINK，以原话快照插在本轮用户消息之前（P1-4 顺序不变）。「温度」来自原话本身，不做向量、不做弧线标签。
> - 轮数上限从 20 放大到默认 100（`config.contextRounds` 可配，1~500）。
> - mcp-memory HTTP 端点默认 `http://127.0.0.1:8765/mcp`（`CHAT_BRIDGE_MCP_URL` 可覆盖），超时 1500ms；**服务未启动 / 未命中 / 报错一律回退旧回传链**（ZIP 导入的网页历史仍生效），任何失败都不阻断对话。真机诊断新增 `recall-diag` 行与 `inject` 的 `source:memory` / `workspace` / `queryLength`。
> - **本版未做**：ZIP 导入写进 `turns.db`（历史并入第二步，待真机验证命中后再做）；mcp-memory 本体未改；网页导入器 / IndexedDB 保留。设计依据见 `docs/local-semantic-memory-design.md`。
>
> 前一版状态（v0.1.14，2026-12-13 00:28 修订）：`npm test` **59/59 通过**。v0.1.13 的**真机全链路已验证**：`diagnostic.log` 的 `client-diag` 完整序列 `factory → react(ok:true) → apply(hasSlots/hasReact:true) → slot-registered → render → upload-start → upload-sent → import-result(ok:true, messages:264)`；用户导入真实 ZIP（805 KB / 264 条消息），落盘到 `<DSH_HOME>/chat-mode-bridge/history/sessions/40e3ec95-....jsonl`（1.14 MB）且 `active.json` 指向它。v0.1.14 按用户裁定补**导入成功后预填引导语**：用槽的官方 `inputActions.captureInsertion()` + `insertText('继续', span)` 往输入框插一句可撤销的短文本，按钮提示改为「已导入 … · 已预填「继续」，发送后下一轮生效」；`insertText` 带 `draftRev` CAS，用户若在导入期间开始打字会自动拒绝，不覆盖草稿，**不调用 `submit()`**（官方 `InputActions` 其实提供了 `submit()`，但用户明确选择只预填不自动发送）。新增 `prefill` 诊断行。行为边界不变：导入的是**回传上下文（记忆）**，不是 DSH 会话消息，界面不会出现历史气泡，也不自动新建/打开会话。
>
> 前一版状态（v0.1.13，2026-12-13 00:15）：`npm test` **58/58 通过**。v0.1.13 订正导入按钮的**契约误判**：本插件通过 `package.json` 的 `dsh.client` + `exports["./client"]` 分发，走的是**静态 client 模块**路径（`window.__ModuleLoader__.load({ id, factory(require) })`，官方 fixture `apps/web/tests/fixtures/plugins/fixture-input-extension/client.js` 即 `factory(require)` → `require('react')` → `{ inject: ['slots'], apply(ctx) }`）；`cordis-client-runner/src/client/evaluator.ts` 的闭包沙箱（禁 `require`/`fetch`、React 由闭包注入）只适用于 **agent 现场 define 的动态插件**，与本插件无关。v0.1.11 输在 `inject: []`；v0.1.12 误按动态闭包写成裸 `React`，静态 realm 没有该变量，`apply` 首行抛错被自身 catch 吞掉，图标仍不显示（真机 `service-ready` 已是 0.1.12，说明版本没问题）。v0.1.13 回到官方契约，并新增 **client 侧落盘诊断**：`factory` / `react` / `apply` / `slot-registered` / `slot-error` / `render` / `upload-*` / `import-result` 经 `/webchat/api/client-diag` 写进 `diagnostic.log`（fetch 不可用时退回 iframe 通道），真机一眼能看到断在哪一步。上传仍走隐藏 bridge iframe 代理 `postMessage`，按钮仍在**左下角** `conversation.input.left`（list 槽，专用 id）。v0.1.10 给 `inject` 诊断补 `source` 字段；真机已确认当前走 `disk`（磁盘兜底）。v0.1.9 加 `scripts/import-zip.mjs` 命令行导入。**P1-5 已于 12-12 真机证伪：两轮 `existingSnapshots` 均为 0、`messages-after` 各只有一条 `chat-bridge-history`——重复注入不成立**（此前「待取证」结论已订正，保留下文原文作沿革）。
>
> 状态：**v0.1.8**（真机取证后修 P1-4 注入顺序）。`npm test` **48/48 通过**。v0.1.8 依据 v0.1.7 真机 `messages-before` 修 **P1-4**：真机顺序是 `[plugin:meow-memory, user(本轮输入), runtime-context]`——本轮用户消息不在尾部、后面还跟 runtime-context，无脑 concat 会把历史放到运行时上下文之后；改为识别最后一条 `source.kind==='user'` 的原生用户消息、把快照插到它之前作为前情（找不到锚点则退回追加），并写 `messages-after` 日志供核对。v0.1.7 的 P0-2 判定修复保留。P1-5 重复注入待导入网页历史后取证（此前内核 0 轮历史是如实反映、用户尚未导入）。v0.1.7 依据 v0.1.6 真机日志修 **P0-2**：真机两轮证明 agent 上 `preset.id` / `presetId` / `config.preset` / `meta.agentPreset` **四个字段全为 null**，唯一可靠落点是官方 API `ctx.get('agentPresets').presetForSession(agent.session)`（真机返回字符串 `"chat-bridge"`）——此前判定一直用错字段、`judgedHit:false`，历史回传从未真正注入过；现改为官方 API 优先（兼容字符串/对象 id）、agent 字段兜底，并让诊断横幅显示真实版本号（此前 `version:null` 无法分辨加载版本）。P1-4 注入顺序 / P1-5 重复注入仍待本版真机取证，未改判定位置。v0.1.6 把诊断探针改为**落盘取证**：真机证明 `ctx.logger` 不进 DevTools Console、也不落文件，故每次 pre-step 诊断追加写到 `<DSH_HOME>/chat-mode-bridge/diagnostic.log`（全量、带时间戳），并写 `service-ready` 启动横幅区分「插件没加载」与「pre-step 没触发」；可用 `config.diagFile` 覆盖路径。仓库 `https://github.com/vivasolo/chat-mode-bridge`。v0.1.4 修 P0-1 补桥（IndexedDB 真实承载）、P0-3 数据 API 鉴权，并为 P0-2/P1-4/P1-5 加只读诊断探针。v0.1.5 继续修三项：**模式不出现真根因**——`register()` 对 mount 失败不抛错、只写 `record.broken`、UI 过滤 broken，故注册后调 `resolve()` 自检并「完整→精简→空树」逐级降级（空树保底，模式必现，broken 原因写日志）；**P1-6** 历史库默认改到 `<DSH_HOME>/chat-mode-bridge/history`（不再随插件升级丢失），旧 `.history` 自动迁移；**P1-7** ZIP 解压加四道限额（输入 128MB / 条目 4096 / 单条 64MB / 累计 256MB / 压缩比 500）防 bomb。目录在 `G:/WorkBuddy/2026-12-12-11-57-48/chat-mode-bridge`。遵守护栏：不动 DSH 本体与已装插件、不动情感记忆库。
>
> ⚠️ 架构诚实说明：磁盘 JSONL 与浏览器 IndexedDB 是**两份存储**，由 bridge 页面同步；pre-step 优先读 IndexedDB 回写源、故障回退磁盘。旧版 README 称「数据只在浏览器层」不准确，见 `docs/architecture.md`。

## 安装

在 DSH 左侧「插件」页 → 「添加插件」→ 填 `https://github.com/vivasolo/chat-mode-bridge` → 安装 → 启用。
（需本机 PATH 里有 git；DSH 用 pnpm 从 GitHub 拉包时会调用 `git ls-remote`。）
装完新建会话 → 模式选择器选「聊天（网页记忆）」；不选则走原生工作模式。

## 为什么是这个形态

作者要保留 chat-demo 三样东西：ZIP 导入器 / 解析器、IndexedDB 数据库本身、历史消息回传 API——这是网页版「灵气」和「参与感」的来源，不能丢。同时要以工作模式切换方式运行，且后续 DSH 升级不能带来大工程量。

结论（方案1 + v0.1.4 补桥）：ZIP 导入器 / 解析器 / 回传规则在 **Node 侧**（`kernel/`），浏览器**隐藏 iframe 承载真实 IndexedDB**，两者由极简 bridge 页面同步；DSH 侧只通过官方扩展点 `agent/pre-step` 读回传（优先 IndexedDB 回写源，磁盘兜底）。DSH 升不升级都不碰这两层。

| 层 | 做什么 | 位置 |
|---|---|---|
| ZIP 导入器 / 解析器 | fflate 解压 + v3 schema + 分支线性化 | `kernel/import-archive.js`、`schema.js`、`to-local.js` |
| 磁盘历史库（兜底） | 明文 JSONL 会话 + active 指针 | `<DSH_HOME>/chat-mode-bridge/history/`（旧 `.history` 自动迁移） |
| 浏览器数据内核 | IndexedDB（chat-mode-bridge v11）+ 轮询灌库 + 回写 | `webview/bridge/index.html`（隐藏 iframe `/webchat/`） |
| 回传桥接 | pre-step 注入网页历史快照 | `src/bridge.js`、`src/kernel-server.js` |
| 模式切换 | 注册新 preset `chat-bridge` | `presets/chat-bridge/definition.js` + `index.js` 的 `register()` |
| 记忆回传 API 移植 | getContextRounds / isUsableReply / READ_LINK 规则 | `kernel/reply-adapter.js` |

## 工作模式切换怎么用

- 新建会话 → 模式选择器选「聊天（网页记忆）」→ 走精简提示词 + 保留插件工具 + 回传桥接。
- 不选 → DSH 原生工作模式，行为与未安装本插件完全一致。
- 聊天模式下，billion-context、meow-memory 等**已装插件工具照常可用**（`keepPluginTools: true`，profile 全局注入不受 preset 影响）。
- ⚠️ 连续多版「模式不出现」的教训链：**v0.1.0** patch preset 带不存在的 `chat-mode-bridge/inject` 行→broken 被 UI 过滤；**v0.1.1** 纯代码 register + `ctx.inject(['agentPresets'])` 未走通；**v0.1.2** 恢复 patch 声明→真机日志 `cross-layer duplicate loader names` 声明行被遮蔽；**v0.1.3/v0.1.4** 轮询软注册但仍不出现。**真根因（v0.1.5 查明）**：DSH 的 `register()` 对 mount 失败**不抛错**，只写 `record.broken`，UI 过滤 broken，而我们从不查 `resolve()`，所以日志显示"已注册"却看不到模式。v0.1.5 改为注册后 `resolve()` 自检，broken 就释放并「完整→精简→空树」逐级降级，末级空树 mount 永不 broken，保证模式出现；每级 broken 原因写进日志供排查（见 `test/preset-registration.test.js` 行为测试）。

## 记忆与冲突（要点）

- chat-demo 的「记忆」= IndexedDB 里的会话历史 + `latest_reminder` 快照；没有向量库、没有抽取。导入继承 = ZIP 历史写回 IndexedDB，每次请求按成对轮次回传。
- DSH 侧记忆插件（meow-memory 七层 SQLite / mnemon）在工作区，与浏览器 IndexedDB 物理隔离，**不冲突**。
- 两份记忆不是一本：DSH 会话日志与各插件记忆独立落地。要供意义系统处理，从内核导出接口（见 `docs/memory-and-safety.md` 的导出路径）。

## 目录

```
chat-mode-bridge/
├── package.json           插件清单（dsh.bundle.patch 指向 cordis.patch.yml）
├── cordis.patch.yml       只注册插件本体（preset 由代码注册）
├── index.js               宿主入口：内核路由 + 桥接服务 + preset 注册
├── presets/chat-bridge/
│   └── definition.js      preset 声明（id/name/描述/plugins）
├── client.js              浏览器半边（静态 client 模块）：隐藏 iframe + 左下角导入按钮 + client 诊断
├── src/
│   ├── bridge.js           agent/pre-step 回传注入 + 真机诊断探针
│   └── kernel-server.js    /webchat 路由 + 来源校验 + 回传读取（IDB 优先/磁盘兜底）
├── kernel/
│   ├── reply-adapter.js    回传 API 移植（记忆正确性核心）
│   ├── schema.js           归档 v3 格式校验
│   ├── to-local.js         状态映射 + 消息树分支线性化
│   ├── import-archive.js   fflate ZIP 导入器
│   ├── history-store.js    本地 JSONL 历史库 + 导出
│   └── README.md           移植清单
├── test/
│   ├── e2e.test.js         端到端自测（导入/回传/分支）
│   ├── static.test.js      静态服务自测
│   ├── client-ui.test.js   导入按钮行为测试（mock 浏览器真跑上传入库）
│   └── preset.test.js      preset 注册自测（回归模式不出现 bug）
├── webview/bridge/         极简同源 bridge 页面（IndexedDB 承载 + 回写）
├── webview/dist/           chat-demo 旧构建产物（v0.1.4 起不再由入口页加载）
├── webview/brand-mark.svg
├── docs/
│   ├── architecture.md     架构与数据流（v0.1.4 修订版）
│   ├── memory-and-safety.md 记忆机制、冲突判断、护栏
│   └── acceptance.md       验收标准逐条对照
└── LICENSE                 MIT

## 运行自测

```bash
npm install   # 已装 fflate
npm test      # 71/71 通过（端到端 + 静态服务 + 桥接行为 + v0.2.0 工作区隔离命中检索 + 静态 client 模块契约与诊断 + 导入按钮与预填引导语 + preset 注册/降级 + 安全 + 历史库迁移 + ZIP bomb + P0-2 判定 + P1-4 注入顺序 + 回传来源）
```

## 真机取证状态

诊断日志落盘在 `<DSH_HOME>/chat-mode-bridge/diagnostic.log`（全量、带时间戳）。

1. ✅ **P0-2 preset 字段已定性并修复（v0.1.7）**：真机两轮日志显示 agent 四字段全 null，官方 `presetForSession(session)` 返回字符串 `"chat-bridge"`。判定已改为该 API 优先。
2. ✅ **P1-4 注入顺序已定性并修复（v0.1.8）**：真机 `messages-before` 为 `[meow-memory, user, runtime-context]`，本轮用户输入不在尾部；快照现插到 user 之前（真机三条顺序测试覆盖），并有 `messages-after` 日志核对。
3. ✅ **P1-5 重复注入已证伪（12-12 真机，v0.1.9）**：导入 `sample-webchat.zip`（2 轮）后在聊天模式连发两轮，两轮 `inject` 均为 `{rounds:2, existingSnapshots:0}`；`messages-after` 分别只有一条 `chat-bridge-history`，插在本轮 user 之前。原待办（见上段沿革）已完成，`injectedCount` 1→2 是服务累计请求次数，不是重复。
4. ✅ **回传来源已真机确认（12-13，v0.1.10→v0.1.12 日志）**：`inject.source` 实际为 `disk`，即走磁盘兜底，浏览器 IndexedDB 回写链路未生效（不影响回传正确性，历史确实注入了）。待导入按钮可用后再看是否会切到 `indexeddb`。
5. ✅ **client 半边按钮已真机确认（12-13，v0.1.13）**：`client-diag` 完整序列通过，导入真实 ZIP 264 条消息成功。按此前的错误结论订正过两版（详见顶部状态），现以真机日志为准。

6. ⏳ **大 ZIP 导入后的回传轮数待真机确认**：导入 264 条消息后尚未发消息（最后一条 `inject` 早于导入时间）；发一轮后核 `inject.rounds` 与 `source` 是否切到 `indexeddb`。

用法：装 v0.1.14 → 完全重启 DSH → 读 `diagnostic.log` 的 `client-diag` 行，再进「聊天（网页记忆）」模式发一轮核 `inject` 行（`source` + `rounds` + `existingSnapshots` + `injectedCount`）。取证完在 `cordis.patch.yml` 设 `diagnose: false` 关闭。

## 导入网页对话（v0.1.11 起）

**左下角**输入框工具行（"+" 附近）有一个上传按钮（aria-label 为「导入网页对话 ZIP」）：点它选网页版导出的 ZIP，成功后按钮旁显示 `✓<消息数>`，鼠标悬停可看会话数与「发送后下一轮生效」提示；失败显示 `!` 与原因。命令行仍可用：`node scripts/import-zip.mjs <导出.zip>`。

**v0.1.14 起**：导入成功后会往输入框预填一句「继续」（官方 `inputActions.insertText`，可撤销、可直接改），你只需点发送。这是**预填不是自动发送**——官方 `InputActions` 有 `submit()`，但按用户裁定不调用它，避免替你消耗一次模型请求。导入的是「记忆」：历史会在你发的下一轮作为前情注入模型，界面不会显示网页对话的气泡，也不会自动打开一个 DSH 会话。

> 实现约束（v0.1.13 订正，v0.1.12 的说法有误）：本插件是**静态 client 模块**，不是 evaluator 里的动态插件闭包；`require` 由 `factory(require)` 注入，`require('react')` 是官方 fixture 用法，`inject` 必须声明 `['slots']` 才能拿到 `ctx.slots`。上传统一由隐藏 bridge iframe 代为 fetch 并 postMessage 回执（不依赖静态 realm 的 fetch 可用性）。按钮所在 `conversation.input.left` 是 list 型槽，新 id 为 additive，不遮蔽已有控件；左下角"+"弹出的命令菜单属于 DSH 本体，不往里插项。
>
> **排错**：装新版重启后读 `<DSH_HOME>/chat-mode-bridge/diagnostic.log` 里的 `client-diag` 行。正常序列应为 `factory` → `react {ok:true}` → `apply {hasSlots:true,hasReact:true}` → `slot-registered` → `render`；出现 `react {ok:false}` / `slot-skipped` / `slot-error` 即对应该环节的失败原因，不再需要猜。

导入后 `saveSession` 自动把该会话设为 active；bridge 页面每 3 秒轮询把它写进 IndexedDB 并回写 Node，下一轮对话即可回传。按钮注册在 list 型槽 `conversation.input.left`，用专用 id `chat-bridge-import`，不占用 `conversation.input.activity`（single 槽，注册会遮蔽语音输入等已装插件的按钮）。该按钮全局显示，不只限于聊天模式；其它模式导入同样写入历史库，但不回传。

> **真机订正（2026-12-13 00:41，保留上文作沿革）**：上段描述的 IndexedDB 回写链**尚未生效**——12-12 16:30 / 16:33 / 16:36 共四次 `inject` 均为 `source:"disk"`（磁盘兜底），回传结果正确但来源是磁盘历史库。隐藏 iframe 数据桥为何没回写，待后续查。另：`inject` 的 `rounds:20` 是 `src/bridge.js:183` 的 `limit: options.contextRounds ?? 20` 上限钳制，配合 `getContextRounds` 只取成对轮次，**不是 ZIP 只有 20 轮**；当前实际只把最近 20 轮作为前情注入 prompt。

## 保留基线与下一步（2026-12-13 00:41 记录，**未实现**）

- **基线**：`v0.1.14`（commit `397346b`）已打 annotated tag `v0.1.14` 并推送到 GitHub，用于「这个版本先别覆盖」；后续新版本继续在 main 上迭代，tag 不变。本地 `chat-mode-bridge-0.1.14.tgz` 带版本号，亦不会被覆盖。
- **真机结论（v0.1.14）**：用户连发两轮确认「连到网页版、有记忆」；两次真实 ZIP 导入成功（226 条 / 450 条消息），`prefill(ok:true)` 两次；四次 `inject` 均 `rounds:20, source:"disk", existingSnapshots:0`，无重复注入。
- **待裁定的两个方向（用户提出，今晚只记录、不写实现）**：
  1. 能否像官方导入一样**直接进入对话界面**，而不是预填文字。现状导入的是回传上下文（记忆），不是 DSH 会话消息；要界面出现历史气泡须写 DSH 会话数据，与「不动 DSH 本体」护栏冲突，需先重新裁定边界、并查有无官方会话导入扩展点。
  2. 能否**把历史对话都导进来**，不要「接着之前聊」的状态。与第 1 点同源；事实基础是 20 轮上限 + 成对轮次过滤。单纯调大 `contextRounds` 只是往 prompt 塞更多前情，不是真导入，且受上下文窗口限制。

## 明确不做

- 不改任何 `*-upstream` 参考仓库；不动 DSH 本体/插件；不动情感记忆库。
- 「本地旧对话回传」新功能只有设计稿（`docs/local-workspace-recall-design.md`），未写进插件代码。
