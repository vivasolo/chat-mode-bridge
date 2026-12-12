# chat-mode-bridge

把 chat-demo 的**数据内核**变成 DSH 的后台常驻层，通过工作模式切换在「聊天（网页记忆）」与原生工作模式之间切换。网页 UI 套壳不显示，数据层原样保留。

> 状态：**v0.1.3**。导入与回传真实可用（`npm test` 通过），已推送 GitHub（`https://github.com/vivasolo/chat-mode-bridge`）。v0.1.3 按真机证据修「模式不出现」：插件 patch 层写 `@deepseek-ai/dsh-agent-preset` 会触发 `cross-layer duplicate loader names`（与官方 dsh-web-app 层同名），声明行被遮蔽；改为代码侧轮询 `ctx.get('agentPresets')` 后 `register()` 软注册——与本机「红队 / 无限制」等已显示模式的写法一致，卸载时释放。已带 `webview/dist`，浏览器 IndexedDB 有承载。目录在 `G:/WorkBuddy/2026-12-12-11-57-48/chat-mode-bridge`，只读参考仓库在同级 `*-upstream`。遵守护栏：不动 DSH 本体与已装插件、不动情感记忆库。

## 安装

在 DSH 左侧「插件」页 → 「添加插件」→ 填 `https://github.com/vivasolo/chat-mode-bridge` → 安装 → 启用。
（需本机 PATH 里有 git；DSH 用 pnpm 从 GitHub 拉包时会调用 `git ls-remote`。）
装完新建会话 → 模式选择器选「聊天（网页记忆）」；不选则走原生工作模式。

## 为什么是这个形态

作者要保留 chat-demo 三样东西：ZIP 导入器 / 解析器、IndexedDB 数据库本身、历史消息回传 API——这是网页版「灵气」和「参与感」的来源，不能丢。同时要以工作模式切换方式运行，且后续 DSH 升级不能带来大工程量。

结论（方案1）：把数据内核隔离在**浏览器层**，用隐藏 iframe 常驻；DSH 侧只通过官方扩展点 `agent/pre-step` 读回传。DSH 升不升级都碰不到浏览器数据层，也不用改 DSH 存储/管线。

| 层 | 做什么 | 位置 |
|---|---|---|
| 数据内核 | chat-demo 前端 + IndexedDB + ZIP 导入器 + 回传 API | 浏览器隐藏 iframe（`/webchat/`） |
| 回传桥接 | pre-step 注入网页历史快照 | `src/bridge.js`、`src/kernel-server.js` |
| 模式切换 | 注册新 preset `chat-bridge` | `presets/chat-bridge/definition.js` + `index.js` 的 `register()` |
| 记忆回传 API 移植 | getContextRounds / isUsableReply / READ_LINK 规则 | `kernel/reply-adapter.js` |

## 工作模式切换怎么用

- 新建会话 → 模式选择器选「聊天（网页记忆）」→ 走精简提示词 + 保留插件工具 + 回传桥接。
- 不选 → DSH 原生工作模式，行为与未安装本插件完全一致。
- 聊天模式下，billion-context、meow-memory 等**已装插件工具照常可用**（`keepPluginTools: true`，profile 全局注入不受 preset 影响）。
- ⚠️ 连续三版「模式不出现」的教训：**v0.1.0** patch preset 里带了不存在的 `chat-mode-bridge/inject` 行，mount 失败 → broken 被 UI 过滤；**v0.1.1** 纯代码 register + `ctx.inject(['agentPresets'])` 未走通；**v0.1.2** 恢复 patch 声明，真机日志给出 `cross-layer duplicate loader names`，声明行被官方层遮蔽。**v0.1.3** 起 patch 只留插件本体，preset 走已验证的轮询软注册（见 `test/preset.test.js` 回归测试）。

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
├── client.js              浏览器半边：隐藏 iframe 常驻
├── src/
│   ├── bridge.js           agent/pre-step 回传注入（官方扩展点）
│   └── kernel-server.js    /webchat 路由骨架 + 回传读取接口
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
├── webview/dist/           chat-demo v0.1.4 构建产物 + brand-mark.svg
├── docs/
│   ├── architecture.md     架构与数据流
│   ├── memory-and-safety.md 记忆机制、冲突判断、护栏
│   └── acceptance.md       验收标准逐条对照
└── LICENSE                 MIT

## 运行自测

```bash
npm install   # 已装 fflate
npm test      # 13/13 通过（端到端 + 静态服务 + preset 注册）
```

## 明确不做

- 不改任何 `*-upstream` 参考仓库；不动 DSH 本体/插件；不动情感记忆库。
- 「本地旧对话回传」新功能只有设计稿（`docs/local-workspace-recall-design.md`），未写进插件代码。
