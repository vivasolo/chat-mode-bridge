# chat-mode-bridge

把 chat-demo 的**数据内核**变成 DSH 的后台常驻层，通过工作模式切换在「聊天（网页记忆）」与原生工作模式之间切换。网页 UI 套壳不显示，数据层原样保留。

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
├── client.js              浏览器半边：隐藏 iframe 加载 bridge 页面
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
│   ├── static.test.js      静态服务自测（5 项）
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
npm test      # 48/48 通过（端到端 + 静态服务 + 桥接行为 + preset 注册/降级 + 安全 + 历史库迁移 + ZIP bomb + P0-2 判定 + P1-4 注入顺序）
```

## 真机取证状态

诊断日志落盘在 `<DSH_HOME>/chat-mode-bridge/diagnostic.log`（全量、带时间戳）。

1. ✅ **P0-2 preset 字段已定性并修复（v0.1.7）**：真机两轮日志显示 agent 四字段全 null，官方 `presetForSession(session)` 返回字符串 `"chat-bridge"`。判定已改为该 API 优先。
2. ✅ **P1-4 注入顺序已定性并修复（v0.1.8）**：真机 `messages-before` 为 `[meow-memory, user, runtime-context]`，本轮用户输入不在尾部；快照现插到 user 之前（真机三条顺序测试覆盖），并有 `messages-after` 日志核对。
3. ⏳ **P1-5 重复注入待取证**：`inject` 行的 `existingSnapshots` 字段显示第二轮是否已有同源快照。需先导入网页对话让内核有历史（否则 `context-empty rounds:0`，注入根本没执行到这一步）。

用法：装 v0.1.7 → 完全重启 DSH → 进「聊天（网页记忆）」模式连发两轮 → 维护者读 `diagnostic.log`（横幅 `service-ready` 现在带版本号，可确认加载的是 0.1.7）。取证完在 `cordis.patch.yml` 设 `diagnose: false` 关闭。

## 明确不做

- 不改任何 `*-upstream` 参考仓库；不动 DSH 本体/插件；不动情感记忆库。
- 「本地旧对话回传」新功能只有设计稿（`docs/local-workspace-recall-design.md`），未写进插件代码。
