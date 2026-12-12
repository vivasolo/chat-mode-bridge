# 记忆机制、冲突判断与安全护栏

## chat-demo 的「记忆」到底是什么（源码实证）

读了 `latestReminder.ts`、`reply.ts`、`history/README.md` 后确认：chat-demo **没有**独立记忆库。它的「记忆」只有两样：

1. **IndexedDB 里的会话历史**（v11，按站点源隔离），存完整消息树（正文、思考、搜索步骤、阅读链接签名）。
2. **`latestReminder` 快照**：五个字段——日期、本地时区星期、地理位置、`Web`、界面语言，如 `2026年12月12日,星期六,中国广东深圳,Web,中文`。以 `{ role: 'latest_reminder', content: 快照 }` 插入消息流，**只在首次或内容变化时插一次**。

所谓「导入网页版对话后继承记忆」= ZIP 历史写回 IndexedDB → 每次请求用 `getContextRounds()` 只取「提问+可用回答」成对轮次 → 连同 `READ_LINK` 签名/URL/标题回传 → 模型从对话历史本身回忆。**没有向量库、没有记忆抽取、没有跨会话记忆。** 归档时不保留 `latestReminder` 快照、思考签名、工具调用 ID、用量明细。

这就是「参与感」的全部秘密：历史原样、成对、带阅读链接签名地进上下文，模型像在接续同一场网页对话。

## 会不会和 DSH 记忆插件冲突

**不会。** 两边物理隔离：

| 记忆 | 存储 | 位置 |
|---|---|---|
| chat-demo 历史 | 浏览器 IndexedDB | 浏览器 profile |
| meow-memory 七层 | SQLite | 工作区 `.dsh-meow` |
| mnemon 系列 | 各自存储 | 工作区 |
| DSH 会话日志 | zstd JSONL | `~/.dsh/.../sessions/` |
| billion-context | 压缩策略 | 作用于 DSH 会话 |

走本框架后，chat-demo 前端在隐藏 iframe 里常驻，它的 IndexedDB 仍是那本库（作者要求「数据库本身也要」）。DSH 侧插件照常工作。两边互不写回——这是作者护栏「不动情感记忆库」的技术保证。

## 「记忆回传到本地」的准确含义

作者的推断：DSH 对话后记忆回传，IndexedDB 数据库不就在本地了吗？

澄清：

- IndexedDB **本来就在本地**（浏览器 profile 里），不是云端。
- DSH 对话**不会**自动写回它。现有 `dsh-import.js` 的注释明确：「只读，导入是单向复制，不反写 DSH」。方向是 DSH → 网页版，且一次性。
- 真正落地成文件、方便意义系统处理的，是 **DSH 会话日志**（明文可处理）和各记忆插件的库。
- 所以要「本地留存 + 供意义系统处理」，靠的是：网页历史经桥接进入 DSH 会话 → 会话日志落盘 → 从 DSH 侧导出。不是靠 IndexedDB 自己。

代价：每次请求多一次回传读取 + token 消耗（作者已接受「花点 token 调用」）。

## 护栏落实

| 护栏 | 落实方式 |
|---|---|
| 不破坏原有文件 | 全部新文件在 `chat-mode-bridge/`，三个 `*-upstream` 参考仓库只读、git status 干净 |
| 不动 DSH 本体与插件 | 插件独立；`cordis.patch.yml` 只 insert 新条目，不修改官方 preset；未安装、未注册 |
| 不动情感记忆库 | 桥接只读网页历史、只注入快照；不读写 meow-memory / mnemon / `.dsh-meow` |
| 工作模式零影响 | `isChatBridgeAgent()` 保守判定，取不到 preset id 一律放行；异常吞掉放行 |

## 导入器与安全

- ZIP 格式：`export_format_version: 3`，`manifest.json` 必须首个条目，`chat_sessions/*.json` + 索引；图片按 `FILE.export_path` 匹配。
- 校验：父消息 ID 小于子消息、角色交替、根为提问；`current_message_id` 定当前分支；索引与会话一一对应。校验或提交失败保留原记录。
- 不支持：ZIP64、加密、分卷、非 UTF-8 非 ASCII 文件名。
- 隐私：归档不含 API Key、应用设置、`latestReminder` 快照；本框架不采集、不外传历史，回传只发往 DSH 已登录凭据对应的官方通道。
