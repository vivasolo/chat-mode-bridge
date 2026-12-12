# 架构与数据流

## 三层模型

```
┌─ DSH 进程（Node）─────────────────────────────────┐
│  工作模式（默认 preset）   聊天模式（chat-bridge preset）│
│         │                         │                  │
│         │                  agent/pre-step 注入点      │
│         │                         │                  │
│         └──────── 不注入 ─────────┴── 注入网页历史快照 ──┘
│                                    │
│                          src/bridge.js（回传桥接）
│                                    │ readContext()
│                          src/kernel-server.js
└────────────────────────────────────┼──────────────────┘
                                     │ /webchat HTTP
┌─ 浏览器进程（隐藏 iframe）─────────┼──────────────────┐
│  chat-demo 前端内核                 │                  │
│    ├─ IndexedDB（会话历史 + 图片）   │                  │
│    ├─ ZIP 导入器 importArchive      │                  │
│    └─ 回传 API getContextRounds ◄───┘                  │
│       toRequestMessages + latestReminder                │
└────────────────────────────────────────────────────────┘
```

## 为什么这样切

- **数据内核留在浏览器**：IndexedDB、ZIP 解析器、回传 API 都是浏览器侧实现，原样保留、零改造。DSH 升级不触碰这一层，工程量不随版本增长（作者选择方案1的核心理由）。
- **UI 套壳不显示**：`client.js` 只挂一个不可见 iframe，不用 chat-in-dsh 的可见面板。用户在 DSH 原生界面工作。
- **回传走官方扩展点**：`agent/pre-step` 是 DSH 自己注入上下文的机制（`latest-reminder` 等都用），`PreStepDecision.enter.messages` 是官方支持的注入通道。桥接只对 chat-bridge 模式生效，工作模式一律放行。

## 一次聊天请求的完整链路

1. 用户在聊天模式发消息，agent 进入 pre-step。
2. `src/bridge.js` 的 listener 先 `await next()` 拿原决策；判定 agent.preset.id === `chat-bridge` 才继续。
3. 调 `kernel.readContext()` → `readContextSnapshot()`：从 IndexedDB 取历史，按 `getContextRounds` 只挑「提问+可用回答」成对轮次。
4. `renderSnapshot()` 渲染成快照文本（保留 READ_LINK 签名/URL/标题），包成带 `source.kind` 的用户消息注入。
5. 模型看到网页历史，产生「接着网页版往下聊」的参与感；新对话照常写入 DSH 会话日志。
6. 任一环节失败 → 吞异常、放行原消息，对话不受影响。

## 两种回传策略

| 策略 | 做法 | 状态 |
|---|---|---|
| `snapshot`（默认） | 历史序列化成上下文快照，作为 UserMessage 注入 | 框架已实现骨架，DSH 正路、兼容性最好 |
| `native`（实验） | 保留 chat-demo 原生 messages 结构（含 `latest_reminder` role） | 需通道层支持 Anthropic messages 结构，框架只给结构、默认关闭 |

选择依据：DSH 的 pre-step 只接受 `UserMessage[]`，原生 messages 里的 `assistant` / `latest_reminder` 角色无法直接注入；快照策略与官方 `session-reference`（跨会话历史也是序列化注入）同构，是最稳的落地方式。

## 与 chat-in-dsh 的关系

- 借：MIT 骨架、`/webchat` 转发通道思路、回传 API 与 ZIP 格式的源码。
- 不借：可见面板 UI、2MB 构建产物。
- 本插件是独立重构，不是给 chat-in-dsh 打补丁；两者可并存（端口/路由前缀相同时需择一启用）。
