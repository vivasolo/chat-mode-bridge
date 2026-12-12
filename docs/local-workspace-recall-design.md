# 设计稿 · 本地工作区旧对话回传（参与感记忆）

> 状态：**设计稿，未实现、未接入插件**。作者裁定「先出设计不动代码」，本轮只交付本文件。
> 目标：上下文爆了之后在同一工作区开新对话时，让新对话能调取本地老对话的**原话**（不是摘要），
> 并只读渲染意义系统里已打好的标签与心理/行为双弧线，重现网页版那种「当时怎么说的」参与感与真实感。

---

## 0. 三件套（作者已给，逐字留存）

- **大目标**：追求网页版那种「灵气」与真实感；新对话能接上本地老对话的原话语境；省 token；记忆贯通并本地留存，方便后续在意义系统处理。
- **边界护栏**：不破坏原有文件；不动 DSH 本体与已装插件；不动情感记忆库；ALAN 空弧线是已裁定事项，不重开。
- **验收标准**：（设计阶段）方案清晰、可判定；实现阶段的逐条判据见第 7 节，本轮不声称达成。

---

## 1. 核心判断（为什么不用 IndexedDB）

作者最初的提法是「在本地工作区对话里也加上 IndexedDB 的功能」。经源码与实机核实，需校正：

| 事实 | 证据 |
|---|---|
| 参与感的来源是**成对轮次原话回传 + latest_reminder 快照**，不是 IndexedDB 本身 | chat-demo `reply.ts` 的 `getContextRounds` / `toRequestMessages` |
| DSH 工作区会话日志是**明文 JSONL**（`.dec` 后缀即已解密），带完整原文 | 实机 `session.v4.dec.jsonl`：12MB / 6012 行 / 682 `user/message` / 821 `assistant/message` / 386 `turn/start` |
| IndexedDB 里是**网页版**历史，与本地工作区会话不同源 | `dsh-import.js` 注释「只读、单向复制、不反写 DSH」 |
| 记忆插件注入的是**抽取后的摘要**，丢掉语气与细节，这是「没有真实感」的根因 | meow-memory 七层记忆为结构化抽取，非原话 |

**结论**：读本地旧对话就用 DSH 自己的会话日志，不引入 IndexedDB。桥接包 `kernel/reply-adapter.js`
的成对轮次规则可直接复用，只换数据源。IndexedDB 继续保留给网页版面板（方案1已交付部分），两者互不干扰。

---

## 2. 数据源与取数范围

裁定：**仅当前工作区**。

- DSH 会话日志路径：`~/.dsh/sessions/<工作区编码>/session-*/session.v4.dec.jsonl`
- 工作区编码规则：路径里的 `cwd` 字段（如 `G:\DSH_Workspace\小狐狸`）决定归属；会话首行 `{"type":"session",...,"cwd":"..."}` 即工作区标识。
- 取数步骤：
  1. 从当前会话的 `cwd` 确定目标工作区编码；
  2. 只枚举该编码目录下的 `session-*/session.v4.dec.jsonl`；
  3. 排除当前会话自身（避免自我回传）；
  4. 按 `time` 倒序，取最近 N 个会话或最近 M 个成对轮次（可配）。

### 2.1 消息过滤（参与感的关键）

实机统计：`user/message` 682 条中，真实用户仅 **477** 条，其余为注入噪音：

| source.kind | 条数 | 处理 |
|---|---|---|
| `user` | 477 | ✅ 保留为「用户原话」 |
| `time-context` | 75 | ❌ 剔除 |
| `repeat-tool-reminder` | 96 | ❌ 剔除 |
| `runtime-context` | 13 | ❌ 剔除 |
| `plugin:meow-memory` / `plugin:dsh-memory-semantic` | 15 | ❌ 剔除 |
| `skill-catalog` / `model-selection` | 6 | ❌ 剔除 |

`assistant/message` 的正文在 `data.message.content[]`，块类型含 `text` / `reasoning` 等：
回传只取 `text` 块（`reasoning` 是思考过程，网页版回传规则同样不回传），与 `kernel/reply-adapter.js`
的 `toContextText` 现有行为一致。

---

## 3. 成对轮次还原（复用现有规则）

沿用 chat-demo `getContextRounds` 的判定，不改语义：

1. 以 `turn/start`（`data.turn`）划分轮次，一个 turn 内 `user/message` + `assistant/message` 配对；
2. 可用回答判定：正常完成且有正文；失败 / 拒答 / 空正文轮次剔除（现有 `isUsableReply`）；
3. 只保留「提问 + 可用回答」成对轮次，不保留孤立消息；
4. `READ_LINK` 签名、附件名按现有 `toContextText` 规则保留；
5. 渲染为快照文本注入，格式沿用 `<chat-demo-history>...</chat-demo-history>`。

新对话看到的将是「上次那个问题原话 + 当时回答原话」，而非 meow-memory 的摘要。

---

## 4. 双弧线 / 标签注入（只读，Odds A01）

裁定：**只用 Odds A01 真弧线；ALAN 空弧不碰**。

### 4.1 事实基线（实机核实）

| 库 | 坐标数 | emotion_state | action_state | arc_id | 结论 |
|---|---|---|---|---|---|
| Odds A01 `gold/coords.jsonl` | 9 | 9/9 非空 | 9/9 非空 | 9/9 有 | 真双弧线，可注入 |
| ALAN `alan-gold/coords.jsonl` | — | 全 null | 全 null | 全 null | 作者已裁定空弧骨架，**不注入、不渲染假数据** |

坐标实际 20 字段：17 正文字段 + `source_v` / `_gold_node` / `_provenance` 三个附加字段。
本设计只用：`quote_text` / `event_summary` / `emotion_state` / `action_state` /
`narrative_weight` / `my_stance` / `tone_mark` / `topic_id` / `arc_id` / `arc_position` / `arc_milestone`。

### 4.2 渲染规则

从 `coords.jsonl` 只读渲染成简短文本块，附在回传快照之后：

```
<meaning-system-tags>
[弧线锚点 N1] 原话："..." | 心理=2 信任 | 行为=0 无 | 分量=3 | 姿态=挡回去 | 语气=句号断
[弧线锚点 N5] ...
</meaning-system-tags>
```

- 只注入 `arc_id` 非空且 `emotion_state`/`action_state` 非 null 的坐标；
- ALAN 线即使被扫到也整段跳过，不输出「空」占位（避免伪装成有数据）；
- 只读，不写回坐标库、不写回 arcs.md、不动情感记忆库。

### 4.3 与回传的关系

弧线标签是**补充语境**，不替代原话回传。顺序：原话快照 → 标签/弧线块 → 模型正常系统提示词。

---

## 5. 注入通道

沿用方案1已验证的官方扩展点：`agent/pre-step` listener（`kernel/bridge.js` 已有骨架）。

- 触发条件：新会话且作者显式开启该模式（避免污染现有工作模式）；
- 注入形式：`kind:'enter'` 返回 `messages`，内容为第 3、4 节渲染的快照文本；
- 与现有 `chat-bridge` preset 的关系：新增一个独立 preset（如 `chat-recall`），
  不覆盖官方 `chat`、也不覆盖方案1的 `chat-bridge`；不选则行为零变化。
- token 预算：N（会话数）/ M（轮次数）可配，默认从小值起，防止一次注入过多原话反而爆上下文。

---

## 6. 已知坑与风险

1. **meow-memory 在当前工作区被停用**：会话日志首条消息即提示 `.dsh-meow/` 疑似外部预置库，
   插件已暂停注入/检索/写入，需 `/meow-trust` 才恢复。验证本功能前先确认记忆插件状态，
   否则会误判「插件坏了」。本设计不依赖 meow-memory。
2. **工作区编码**：`~5C` 等是路径转义，解析时以 `cwd` 字段为准，不要靠目录名猜。
3. **会话日志可能很大**：实测单个 12MB，必须流式逐行解析，不做整文件载入；
   取数范围限定后只读必要部分。
4. **当前会话自我污染**：必须排除当前 session id，否则新对话会读到自己。
5. **双弧线的语义边界**：9 条坐标是人工标注的叙事骨架（Odds A01），样本极小，
   注入后模型可能过度引用；设计上把它当「弱提示」而非强指令，且不随每轮重复注入。

---

## 7. 实现阶段验收标准（逐条可判，本轮未达成）

1. 给定工作区 `cwd`，脚本能列出该工作区下除当前会话外的所有 `session.v4.dec.jsonl`。
2. 解析结果中 `source.kind=user` 的提问 477 条，注入噪音 205 条全部剔除（用上文实测样本复现）。
3. `assistant/message` 只取 `text` 块，`reasoning` 块不进回传。
4. 失败 / 拒答 / 空正文轮次被剔除，只留成对可用轮次。
5. 注入文本含 `<chat-demo-history>` 快照，`error` 轮次不出现。
6. Odds A01 注入块含 9 条带弧线锚点，`emotion_state`/`action_state` 有值；
   ALAN 线扫描结果为 0 条注入，不出现「空」占位。
7. 不注入时（默认模式）pre-step 无新增消息，现有工作模式行为零变化。
8. 全链路只读：不写 DSH 会话日志、不写坐标库、不写情感记忆库；自测前后三者字节哈希不变。

---

## 8. 本轮未做（如实标注）

- 未写任何插件代码，未改 `chat-mode-bridge` 现有文件（本设计文档除外）。
- 未实现 session.jsonl 解析器、未实现坐标库渲染器、未注册新 preset。
- 未安装、未真机验证、未触碰 DSH 本体 / 已装插件 / 情感记忆库 / 三个 `*-upstream` 参考仓库。
