# 验收标准逐条对照

作者给的验收标准：**框架搭建完成，可以在工作模式进行切换，能使用 DSH 本身的功能和安装的插件。** 加问：保留导入器/ZIP 解析/回传 API，记忆回传不出错，导入对话有参与感。

| 验收项 | 框架阶段状态 | 落地证据 / 待办 |
|---|---|---|
| 框架搭建完成 | ✅ 已完成骨架 | 插件清单 + 宿主入口 + 浏览器入口 + 桥接 + 内核适配 + 4 篇文档齐备 |
| 可在工作模式间切换 | 🟡 v0.1.3 待真机确认 | `index.js` 轮询 `ctx.get('agentPresets')` 后 `register()` 软注册（与本机「红队 / 无限制」同款写法）；`cordis.patch.yml` 不再写 `@deepseek-ai/dsh-agent-preset`，避免真机日志里的 cross-layer duplicate loader names；不覆盖官方 `chat` |
| 能使用 DSH 本身功能 | ✅ 设计保证 | preset 保留 tool-web + compaction；latest-reminder 为 DSH 官方插件 |
| 能用已安装插件 | ✅ 设计保证 | `keepPluginTools: true`；profile 全局插件（billion-context / meow-memory）不受模式 preset 影响 |
| 保留 ZIP 导入器/解析器 | ✅ 已移植并自测 | `kernel/import-archive.js` + `schema.js` + `to-local.js`；fflate 解 ZIP；`POST /webchat/api/import` 可用 |
| 保留 IndexedDB 数据库本身 | 🟡 需真机确认 | `webview/dist` 已随包分发（6.4M），`client.js` 隐藏 iframe + 静态服务就位；IndexedDB 由前端承载，需真机确认常驻 |
| 保留历史回传 API | ✅ 已移植并自测 | `kernel/reply-adapter.js`：isUsableReply / getContextRounds / toContextText / 快照 |
| 记忆回传不出错 | ✅ 端到端自测 | 失败/拒答/模板/空轮次剔除；current_message_id 分支；仅签名 READ_LINK 保留；成对轮次 |
| 导入对话有参与感 | 🟡 需真机体验 | 快照策略已实现渲染与注入；需装到 DSH 后验证体验 |
| 不动 DSH 本体/插件/情感库 | ✅ 严格遵守 | 全在新目录；未安装；桥接不碰 meow-memory / mnemon / `.dsh-meow` |
| DSH 升级工程量小 | ✅ 架构保证 | 数据内核在浏览器层，DSH 只依赖 `agent/pre-step` 官方稳定扩展点 |

## 图例

- ✅ 已交付并通过自测（`npm test` 13/13：端到端 + 静态服务 + preset 注册）
- 🟡 需真机才能最终确认（模式出现、IndexedDB 常驻、参与感体验）

## 已完成（接入阶段）

1. ✅ ZIP 导入器：`kernel/import-archive.js`（fflate）+ `schema.js` + `to-local.js`。
2. ✅ 本地历史库：`kernel/history-store.js`，明文 JSONL，active 切换 + export 接口。
3. ✅ 回传链路：`reply-adapter.js` 从真实落盘历史读，pre-step 注入（`src/bridge.js`）。
4. ✅ HTTP 面：`/webchat/api/import`、`/bridge/context`、`/sessions`、`/active`、`/export`、`/stats`。
5. ✅ 端到端自测：`test/e2e.test.js`，覆盖分支/失败剔除/拒答剔除/READ_LINK 签名/落盘回传。
6. ✅ preset 注册修复（v0.1.3）：`test/preset.test.js` 回归「模式不出现」bug——patch 里不得声明 `@deepseek-ai/dsh-agent-preset`（跨层同名 loader 被遮蔽），preset 走代码轮询软注册、先 `list()` 去重，plugins 里也不得有无法 resolve 的插件（否则 broken 被 UI 过滤）。

## 剩余（需真机）

1. 装到 DSH（v0.1.3）：新会话模式选择器应出现「聊天（网页记忆）」——这是 v0.1.0 ~ v0.1.2 连续失败、v0.1.3 按真机证据重写的验收点。
2. 切该模式 → 导入 ZIP → 发消息 → 检查注入消息带 `source.kind=chat-bridge-history`；切回工作模式 → 确认无注入。
3. 真机体验确认「参与感」：模型接续网页历史、阅读链接签名被正确恢复。
4. 决定浏览器 IndexedDB 与 Node 历史库的同步策略（当前导入时双写，互不自动同步）。
