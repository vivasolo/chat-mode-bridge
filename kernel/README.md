# 数据内核移植清单

## 来源版本

- 项目：`deepseek-ai/chat-demo`，pinned commit `cdf9617c5f265d58e0e1805635b2c10a3d41284d`（本地参考副本 `G:/WorkBuddy/2026-12-12-11-57-48/chat-demo-upstream`）。
- 插件骨架与 `/webchat` 转发参考：`YinkaiYu/chat-in-dsh` v1.5.2（本地副本 `chat-in-dsh-upstream`，MIT）。
- DSH 扩展点参考：`deepseek-ai/deepseek-harness`（本地副本 `dsh-upstream`）。

## 已移植并接入（真实可用）

| 上游文件 | 本框架文件 | 移植内容 | 自测 |
|---|---|---|---|
| `src/services/chat/reply.ts` | `kernel/reply-adapter.js` | `isUsableReply`、`getContextRounds`、READ_LINK 回传规则、正文/附件渲染 | ✅ |
| `.../history/schema.ts` `format.ts` | `kernel/schema.js` | 容器/元数据严格校验、片段容错丢弃、版本检查（v3） | ✅ |
| `.../history/toLocal.ts` | `kernel/to-local.js` | 状态映射、READ_LINK 签名保留、消息树分支线性化（current_message_id） | ✅ |
| `.../history/zipReader.ts` `importArchive.ts` | `kernel/import-archive.js` | fflate 解 ZIP、manifest/index 校验、会话导入编排 | ✅ |
| — | `kernel/history-store.js` | 本地 JSONL 历史库、active 会话切换、导出接口 | ✅ |
| `src/services/chat/latestReminder.ts` | 由 DSH 官方 `@deepseek-ai/dsh-latest-reminder` 承担 | 同源，不重复移植 | — |

移植原则：只搬决定「记忆回传正确性」的纯逻辑；流式事件合并等与本地消息类型强绑定的部分不搬。

**已修复的两个真实 bug（端到端自测抓出）**：
1. UTF-8 解码：`fflate.strFromU8(bytes, true)` 不是 UTF-8 开关，中文会变乱码；改用 `new TextDecoder('utf-8')`。
2. 状态值对齐：上游本地消息状态是 `done|stopped`，不是导出格式的 `FINISHED`；判定已按 `isUsableReply` 原文统一。

## 仍待接入（需真机/构建产物）

| 上游文件 | 职责 | 说明 |
|---|---|---|
| `webview/dist/` | chat-demo 前端构建产物（约 2MB） | 隐藏 iframe 要在浏览器里跑 IndexedDB，需从上游取 dist 放进 `kernel/` |
| `.../db.ts` | 浏览器侧 IndexedDB 读写（v11） | 由上游前端自带；Node 侧历史库是供 pre-step 读取的明文镜像，两者物理隔离 |

## 自测

```bash
npm test
# 5/5 通过：格式预检、分支线性化、失败/拒答剔除、READ_LINK 签名、落盘+回传
```

## 接入步骤（剩余）

1. 把 chat-demo 上游 `webview/dist` 放进 `kernel/`，让隐藏 iframe 有前端可加载。
2. 真机验证：装到 DSH → 新会话选「聊天（网页记忆）」→ 导入 ZIP → 发消息 → 检查注入消息带 `source.kind=chat-bridge-history` → 切回工作模式确认无注入。
3. 浏览器 IndexedDB 与 Node 历史库的同步策略：当前是「导入时双写」（浏览器前端导入 + Node 侧 `POST /webchat/api/import`），按需再决定是否做自动同步。

## 为什么不整包复制

- 上游 `webview/dist` 是构建产物，随版本变化；整包复制会让「DSH 升级无关」的优势被「chat-demo 升级要重搬」抵消。
- 只保留判定逻辑 + 明确移植清单，升级时按清单比对差异即可，工程量可控。
