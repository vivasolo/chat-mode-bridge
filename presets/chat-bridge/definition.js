/**
 * 「聊天（网页记忆）」agent preset 的声明体。
 *
 * 形状照 DSH 官方 definition（见 dsh-multitask/presets/.../composition.mjs 的
 * `definition`）：{ id, name, description, order, plugins }。
 * 由 index.js 轮询 ctx.get('agentPresets') 后 register() 注册（本机已验证的软注册写法）。
 * 不要搬进 cordis.patch.yml 的 `@deepseek-ai/dsh-agent-preset` 行：会与官方
 * dsh-web-app 层同名 loader 冲突并被遮蔽（真机日志 cross-layer duplicate loader names）。
 *
 * plugins 只列真正可挂载的 npm 包（与官方 chat preset 对齐）：
 *   - persona：精简提示词（一句身份 + 关运行时上下文），拿回网页版灵气并省 token
 *   - latest-reminder：官方提醒行，与 chat-demo 同源，维持「参与感」
 *   - tool-web：联网工具
 *   - compaction：基础压缩组
 * 已装插件（billion-context / meow-memory 等）由 profile 全局注入，不在这里重复声明。
 *
 * 回传桥接不占 preset 行：它是 root apply 里注册的全局 agent/pre-step listener，
 * 按 agent 的 preset id === 'chat-bridge' 判定是否注入历史。这样既不依赖一个
 * 不存在的 ./inject export，也能保证工作模式零注入。
 */

export const PRESET_ID = 'chat-bridge'
const NAME = '聊天（网页记忆）'
const DESCRIPTION = '精简提示词、保留插件工具；回传网页版历史原话，接续网页版对话的参与感。'
const ORDER = 9

const PERSONA = {
  id: 'persona',
  name: '@deepseek-ai/dsh-persona',
  config: {
    prefix: '该助手为DeepSeek，由深度求索公司创造。',
    complete: true,
    includeRuntimeContext: false,
  },
}
const REMINDER = { id: 'latest-reminder', name: '@deepseek-ai/dsh-latest-reminder' }
const WEB = {
  id: 'tool-web',
  name: '@deepseek-ai/dsh-tool-web',
  config: { fetch: true, searchTimeoutMs: 60000 },
}
const COMPACTION = {
  id: 'compaction',
  name: 'cordis:group',
  group: true,
  isolate: { compaction: true },
  config: [
    { id: 'compaction-basic', name: '@deepseek-ai/dsh-compaction-basic' },
    { id: 'command-compact', name: '@deepseek-ai/dsh-command-compact' },
  ],
}

/**
 * 三级组成：注册表 mount 失败不抛错，只写 record.broken，UI 会过滤 broken preset。
 * 所以按「完整 → 精简 → 空树」逐级注册，每级注册后由 index.js 调 resolve() 自检，
 * broken 就释放并降级。空树（plugins: []）不会 broken，是模式一定出现的保底。
 * 回传注入是全局 pre-step listener，不依赖这里的任何插件行，降级不影响记忆回传。
 */
export const definitionTiers = [
  { id: PRESET_ID, name: NAME, description: DESCRIPTION, order: ORDER, plugins: [PERSONA, REMINDER, WEB, COMPACTION] },
  { id: PRESET_ID, name: NAME, description: DESCRIPTION + '（兼容组成）', order: ORDER, plugins: [PERSONA, REMINDER] },
  { id: PRESET_ID, name: NAME, description: DESCRIPTION + '（最小组成；记忆回传仍可用）', order: ORDER, plugins: [] },
]

/** 默认（完整）定义，供测试与外部引用。 */
export const definition = definitionTiers[0]
