# 设计稿 v2 · 本地语义记忆回传（取代网页 ZIP 回传）

> 状态：**设计稿，未实现、未接入插件**。2026-12-14 17:36 作者口头裁定四项方向后成文，本轮只交付文档与日志。
> 基线：`v0.1.14`（tag `v0.1.14` → `397346b`）冻结保留；新版另开 `v0.2.0`，不覆盖基线。
> 相关旧稿：`docs/local-workspace-recall-design.md`（本地工作区旧对话回传，设计未实现）——本稿在其基础上改为「语义选轮 + 并入本地全局记忆库」。

---

## 0. 三件套（作者裁定，逐字留存）

- **大目标**：不再连网页端 DeepSeek；只连本地数据。把工具收回本地端、并入本地全局记忆库成为其一部分，减少漂移、记忆准确。每个工作区读每个工作区的数据，不混；轮数限制放大；回传不再按最近时间点，要按语义相关。
- **边界护栏**：不动 DSH 本体与已装插件；不动情感记忆库（本稿未解除该护栏）；不覆盖 `v0.1.14`；不拿猜测替换猜测——方案依据必须落到真机/源码事实。
- **验收标准**：见第 6 节，逐条可判；本轮不声称达成。

---

## 1. 查证发现（决定方案形态的事实）

| 事项 | 查证结果 | 依据 |
|---|---|---|
| 「DeepSeek Alpha 3.0」 | 不存在此模型版本。作者所指应为 **DSH 0.3.0-alpha.1（12-11）/ rc.1（12-12）**，其核心新功能正是「导入官网会话 + 内置纯聊天模式」 | DeepSeek 官方动态只有 V 系列；DSH 官方导入指南；多条 12-11/12-12 发布报道 |
| 官方导入能力 | 账号直连 / ZIP 双路，默认上限 1000 条，**一次性非同步**，导入到指定工作区，保留思考/联网/阅读链接/图片附件 | `deepseek-harness.github.io/.../deepseek-chat-import` |
| chat-demo 的「语义」 | **没有语义检索**。`getContextRounds` 是按时间顺序取「用户 + 可用回答」成对轮次；`toRequestMessages` 只加 `latest_reminder` 快照 | `chat-demo-upstream/src/services/chat/reply.ts` L287/L303。作者回答「参照 chat-demo」时与此事实冲突，见第 2 节待确认 |
| 本地全局记忆库 | `mcp-memory` 的 `sources.json` **已按工作区分库**：root / 小狐狸各有 `memory.db` + `turns.db`，另有只读 `worklog-index.db` | `G:/WorkBuddy/mcp-memory/sources.json` |
| 语义向量已就绪 | 根目录 `turns.db`：`tm_turns` 1883 条、`tm_vectors` 1855 条；小狐狸：615 / 507 条。向量为 1024 维 float32 blob；另有 `tm_turns_fts` 全文索引、`tm_terms` / `tm_triples` | sqlite3 实查两库 |
| embedding 模型 | `vectors.json` 头部 `{"model":"bge-m3",...}`；本机已装 Ollama（端口 11434）与 `bge-m3:latest` | `G:/DSH_Workspace/.dsh-semantic/vectors.json`；记忆条目记录 |
| 现有检索只用 LIKE | `server.py::search_turns` 用 `summary/user_text/answer_text LIKE %q%`，**完全没用 `tm_vectors`** | `G:/WorkBuddy/mcp-memory/server.py` L235-275 |
| 用户原话来源 | 老设计稿已定：DSH 会话日志（`.dec.jsonl`）里 `source.kind=user` 才是真实用户，注入噪音 205 条须剔除；按会话首行 `cwd` 判定工作区 | `docs/local-workspace-recall-design.md` §1-2（实机统计） |

**结论**：用户要的「语义回传」不需要新建向量库——本地全局记忆库已有按工作区分好的 `tm_vectors`（bge-m3）。缺的是「拿本轮问题做相似度查询、把命中轮次按 chat-demo 格式回传给当前会话」。

---

## 2. 必须确认的一处矛盾

作者裁定「语义返回还是参照 chat-demo」，但 chat-demo 的回传机制**按时间排序、无语义打分**。本稿按以下理解设计，请作者裁定：

- **沿用 chat-demo 的部分**：成对轮次结构、`isUsableReply` 过滤（失败/拒答/模板/空正文剔除）、`toContextText` 只取 `text` 块与 READ_LINK、`latest_reminder` 快照语义、`<chat-demo-history>` 包裹、插在本轮用户消息之前。
- **不沿用 chat-demo 的部分**：轮次选择由「最近 N 轮」改为「与当前问题语义相关的 top-k 轮」，不再按时间点截断。
- 若作者原意是「连轮次顺序也照抄 chat-demo」，则语义检索无处落点，等于回到 v0.1.14 的现状（正是作者指出的问题）。

---

## 3. 目标架构

```
DSH 当前会话（本轮问题）
        │  agent/pre-step
        ▼
chat-mode-bridge v0.2.0（DSH 插件，唯一注入点）
        │  1) 取当前会话 cwd → 判定工作区（root / 小狐狸 / 其它）
        │  2) 只打开该工作区的 turns.db（不跨库，不混）
        │  3) 本轮问题 → Ollama bge-m3 → 1024 维 query 向量
        │  4) cosine 相似 top-k 查 tm_vectors → 回表 tm_turns 取 user_text / answer_text 原话
        │  5) 按 chat-demo 规则渲染成对轮次快照 + latest_reminder 语义
        │  6) 插到本轮用户消息之前
        ▼
    模型上下文
```

**「成为本地全局记忆库的一部分」的落法**：不复制一份新库，而是让插件成为记忆库的一个消费/回写端点——在 `mcp-memory` 侧新增 `recall_turns(workspace, query, k)` 工具（封装第 3 步的向量检索），插件只负责「判定工作区 + 调工具 + 渲染注入」。回传命中可记入 `connections.jsonl`（与现有记忆库事件同源），保证来源可追溯、减少漂移。

---

## 4. 关键改动清单（相对 v0.1.14）

| 模块 | 改动 | 备注 |
|---|---|---|
| `src/bridge.js` | `readContext()` 改为传 `query`（本轮用户输入）+ `workspaceId`；轮数上限放大并改为语义 top-k 预算 | 保留 `agent/pre-step` 注入点与 P1-4 插入位置（真机验证过） |
| `src/kernel-server.js` | 新增语义检索路由；`/webchat/api/import` 等网页导入端点**保留但不作为默认数据源** | 用户暂未裁定是否移除导入器，本稿不删 |
| `kernel/semantic-recall.js`（新） | 工作区判定、`tm_vectors` cosine top-k、`tm_turns` 回表、chat-demo 格式渲染 | 纯本地，Ollama 11434 + bge-m3；失败时**放行原消息**，不阻断对话（沿用 v0.1.14 护栏） |
| `kernel/reply-adapter.js` | `getContextRounds` / `isUsableReply` / `toContextText` 原样复用，只换数据来源与选取顺序 | 不改语义规则 |
| `mcp-memory/server.py` | 新增 `recall_turns` 工具暴露给 DSH；`search_turns` 保留 LIKE 作为兜底 | 记忆库侧改动需作者确认（之前护栏「不动记忆库」是否解除？见第 7 节） |
| 配置 | `contextRounds` 默认 20 → 放大（建议 100，语义 top-k 实际取 5-20，按 token 预算封顶） | 具体数值待作者定 |

---

## 5. 工作区隔离规则（沿用老设计稿，已实机验证）

1. 当前会话日志首行 `{"type":"session",...,"cwd":"..."}` 的 `cwd` 是工作区唯一标识（**不靠目录名猜**，`~5C` 等是路径转义）。
2. `cwd` → `sources.json` 的 turns 源：根目录 → `root-turns`；`G:/DSH_Workspace/小狐狸` → `fox-turns`；其它工作区 → 未登记则**不回传**（放行原消息），绝不 fallback 到别的工作区。
3. 排除当前 session id（避免自我回传/漂移）。
4. 只读：不写 DSH 会话日志、不写坐标库、不动情感记忆库。

---

## 6. 验收标准（逐条可判，本轮未达成）

1. 给定工作区 A 的问题，检索只命中 A 的 `tm_vectors`，B 的轮次命中数为 0。
2. 当前问题语义相近但时间较旧的轮次被选中；时间最近但语义无关的轮次不被选中（用两条已知历史做对照测试）。
3. 回传文本只含成对可用轮次：`isUsableReply` 过滤后失败/拒答/空正文轮次不出现。
4. `reasoning` 思考块不进回传，只保留 `text` 块与 READ_LINK（与 chat-demo 一致）。
5. 轮数上限可通过配置放大到 ≥100；单次注入受 token 预算封顶，不爆上下文。
6. 未在当前工作区登记 / 无向量 / Ollama 不可用时，pre-step 放行原消息，行为与未装插件一致。
7. 不注入时（非聊天记忆模式）pre-step 无新增消息，现有工作模式行为零变化。
8. 全链路只读（除 `connections.jsonl` 的召回记录，若作者同意）：自测前后 DSH 会话日志、坐标库、情感记忆库字节哈希不变。

---

## 7. 本轮未做 / 待作者裁定

- 未写任何插件代码、未改 `v0.1.14`、未升版本、未封包、未安装、未真机验证。
- 未改 `mcp-memory`（作者说「成为本地全局记忆库的一部分」，但是否允许改记忆库本身需明确；本稿默认只新增一个只读工具端点）。
- 网页 ZIP 导入器/IndexedDB 是否彻底移除、旧已导入的历史（226/450 条）如何迁移进 `tm_turns`，作者未裁定，本稿不擅自处理。
- 「减少漂移、记忆准确」的量化口径未定（召回命中率？回答一致性？），第 6 节只写成可判行为，不声称达成该目标。
