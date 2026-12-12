# 架构与数据流

> v0.1.4 修订：修复 README / 本文档此前与代码不符的架构描述（P0-1）。
> 旧描述称「数据内核完全在浏览器 IndexedDB、pre-step 直接读 IndexedDB」——这在 v0.1.3 及以前
> **不成立**：ZIP 导入实际由 Node 侧 fflate 写入磁盘 JSONL，隐藏 iframe 只是空壳前端。
> v0.1.4 补桥后，IndexedDB 才真正进入回传链路，下述描述与代码一致。

## 三层模型

```
┌─ DSH 进程（Node）────────────────────────────────────────┐
│  工作模式（默认 preset）   聊天模式（chat-bridge preset）   │
│         │                         │                       │
│         │                  agent/pre-step 注入点           │
│         │                         │                       │
│         └──────── 不注入 ─────────┴── 注入网页历史快照 ─────┘
│                                    │                       │
│                          src/bridge.js（回传桥接）          │
│                                    │ readContext()          │
│                          src/kernel-server.js              │
│         ┌──────────────────────────┴──────────────┐        │
│         │  回传源（优先 → 兜底）                    │        │
│         │  ① IndexedDB 回写源（bridge POST）        │        │
│         │  ② Node 磁盘 JSONL（kernel/.history）     │        │
│         └───────────────────────────────────────────┘        │
└─────────────────────────────┬───────────────────────────────┘
                              │ /webchat HTTP
┌─ 浏览器进程（隐藏 iframe）──┼───────────────────────────────┐
│  极简 bridge 页面（webview/bridge/index.html）              │
│    ├─ IndexedDB（chat-mode-bridge v11，sessions store）◄────┤ ① 轮询 Node 会话写入
│    └─ 回写 active 历史 ─────────────────────────────────────┤ ② POST → Node 回传源
└────────────────────────────────────────────────────────────┘
```

## 数据到底在哪（诚实版）

| 数据层 | 位置 | 由谁写 | 谁读 |
|---|---|---|---|
| ZIP 原始归档 | 用户上传的字节 | 用户 `POST /webchat/api/import` | Node importArchive |
| 线性化会话（明文 JSONL） | `kernel/.history/sessions/*.jsonl` | Node 导入器 | bridge 页面（灌 IndexedDB）+ export API |
| active 指针 | `kernel/.history/active.json` | 导入 / `POST /active` | bridge 页面 + pre-step 兜底 |
| 会话历史（IndexedDB） | 浏览器 `chat-mode-bridge` v11 | bridge 页面轮询 Node 写入 | bridge 页面回写 Node |
| 回传快照 | 内存（TTL 60s） | `POST /webchat/api/indexeddb/history` | pre-step `readContext()` 优先读 |

**关键**：磁盘 JSONL 和浏览器 IndexedDB 是**两份存储**，由 bridge 页面保持同步；pre-step 优先读 IndexedDB 回写源，桥未就绪/陈旧时回退磁盘。这与旧文档「只有浏览器一份」不同。

## 为什么这样切

- **IndexedDB 真实承载**（作者护栏「IndexedDB 数据库本身我也要」）：v0.1.4 用极简 bridge 页面替换 6.4M chat-demo 前端，IndexedDB 真正存会话并回写回传源，不再是空壳 iframe。
- **兼容原格式**：ZIP 解析器 / schema / 回传规则（getContextRounds / isUsableReply / READ_LINK）仍逐字移植自 chat-demo，导入字节不变。
- **UI 套壳不显示**：`client.js` 只挂一个不可见 iframe 加载 bridge 页面，用户在 DSH 原生界面工作。
- **回传走官方扩展点**：`agent/pre-step` 是 DSH 自己注入上下文的机制（`latest-reminder` 等都用），`PreStepDecision.enter.messages` 是官方支持的注入通道。桥接只对 chat-bridge 模式生效，工作模式一律放行。
- **故障不退化**：IndexedDB 回写带 60s TTL，桥故障/iframe 未加载时 pre-step 自动回退磁盘，功能与 v0.1.3 一致。

## 一次聊天请求的完整链路

1. 用户在聊天模式发消息，agent 进入 pre-step。
2. `src/bridge.js` 的 listener 先 `await next()` 拿原决策；判定 agent 为 chat-bridge 才继续（判定字段待 P0-2 真机确认，见诊断探针）。
3. 调 `kernel.readContext()`：优先取 bridge 回写的 IndexedDB 历史，缺失/陈旧则退到磁盘 JSONL；按 `getContextRounds` 只挑「提问+可用回答」成对轮次。
4. `renderSnapshot()` 渲染成快照文本（保留 READ_LINK 签名/URL/标题），包成带 `source.kind` 的用户消息注入。
5. 模型看到网页历史，产生「接着网页版往下聊」的参与感；新对话照常写入 DSH 会话日志。
6. 任一环节失败 → 吞异常、放行原消息，对话不受影响。

## 后台同步链路（bridge 页面每 3s 一轮）

1. `GET /webchat/api/sessions` → 会话 id 列表。
2. 对每个 id `GET /webchat/api/session?id=…` → 消息数组 → `put` 进 IndexedDB。
3. `GET /webchat/api/active` → active sessionId → 从 IndexedDB 读该会话消息。
4. `POST /webchat/api/indexeddb/history` → 回写 Node 内存作为回传优先源。
5. 任一步失败静默跳过，Node 磁盘兜底不受影响。

## 两种回传策略

| 策略 | 做法 | 状态 |
|---|---|---|
| `snapshot`（默认） | 历史序列化成上下文快照，作为 UserMessage 注入 | DSH 正路、兼容性最好 |
| `native`（实验） | 保留 chat-demo 原生 messages 结构（含 `latest_reminder` role） | 需通道层支持，默认关闭 |

## 安全边界

- `/webchat/api/*` 统一过来源校验：跨站 Origin / `Sec-Fetch-Site: cross-site` → 403；本机 CLI（无 Origin）放行以保留离线导入。
- webServer 路由显式 `auth: 'required'`（依赖 DSH 宿主鉴权）。
- 历史是明文 JSONL，落盘在插件目录；请按 `docs/memory-and-safety.md` 的边界处理，不要把它同步到公开位置。

## 待真机取证（v0.1.4 诊断探针）

以下三点必须真机数据才能定修法，当前实现均**未**改动判定/注入逻辑：

- **P0-2**：agent preset 真实字段（候选：`agent.meta.agentPreset` / `presetForSession(session)`，源码已见）。
- **P1-4**：`decision.messages` 实际顺序——快照 concat 在尾部是否正确。
- **P1-5**：连续两轮后是否出现两份快照（重复注入）。

探针日志前缀 `[chat-bridge:diag]`，前 8 轮打印；取证后 `cordis.patch.yml` 设 `diagnose: false`。

## 与 chat-in-dsh 的关系

- 借：MIT 骨架、`/webchat` 转发通道思路、回传 API 与 ZIP 格式的源码。
- 不借：可见面板 UI、6.4M 构建产物（v0.1.4 换成极简 bridge 页面）。
- 本插件是独立重构，不是给 chat-in-dsh 打补丁；两者可并存（端口/路由前缀相同时需择一启用）。
