/**
 * 回传 API 适配层：从 chat-demo 上游 reply.ts 忠实移植的纯逻辑。
 *
 * 来源：deepseek-ai/chat-demo @ cdf9617c5f265d58e0e1805635b2c10a3d41284d
 *   - isUsableReply (reply.ts L197)
 *   - getContextRounds (reply.ts L287)
 *   - toRequestMessages 的 READ_LINK 回传规则 (L303)
 *
 * 判定规则与上游逐字对齐：
 *   status = done|stopped、非 refusal、无模板块、有正文 → 才进上下文。
 * 这决定「记忆回传不出错」：失败、拒答、模板、空回答的轮次一律剔除。
 */
import { readActiveHistory } from './history-store.js'

/**
 * 一条回答是否可进入上下文（对齐 reply.ts isUsableReply L197）。
 * 注意状态值是 done/stopped（上游本地消息格式），不是导出格式的 FINISHED。
 */
export function isUsableReply(reply) {
  if (!reply || reply.role !== 'assistant') return false
  if (reply.status !== 'done' && reply.status !== 'stopped') return false
  if (reply.stopReason === 'refusal') return false
  const blocks = Array.isArray(reply.blocks) ? reply.blocks : []
  if (blocks.some((b) => b?.type === 'text' && b.isTemplate === true)) return false
  return getReplyText(reply) !== ''
}

/** 取回复正文（只读非模板 text 块），对齐上游 getReplyText。 */
function getReplyText(reply) {
  const blocks = Array.isArray(reply.blocks) ? reply.blocks : []
  return blocks
    .filter((b) => b?.type === 'text' && !b.isTemplate && typeof b.text === 'string')
    .map((b) => b.text)
    .join('')
    .trim()
}

/**
 * 成对轮次：提问后紧跟可用回答的才保留（对齐 getContextRounds L287）。
 */
export function getContextRounds(history) {
  const rounds = []
  if (!Array.isArray(history)) return rounds
  for (let i = 0; i + 1 < history.length; i++) {
    const [user, reply] = [history[i], history[i + 1]]
    if (user?.role === 'user' && isUsableReply(reply)) {
      rounds.push([user, reply])
      i++ // 成对消费，跳过 reply
    }
  }
  return rounds
}

const isWebUrl = (value) => {
  if (typeof value !== 'string') return false
  try {
    return ['http:', 'https:'].includes(new URL(value).protocol)
  } catch {
    return false
  }
}

/**
 * 回传文本：只回传正文与 READ_LINK 的签名/URL/标题（对齐 reply.ts L250-283）。
 * 历史思考、其它工具块不回传 —— 这是网页版上下文的规则。
 */
export function toContextText(role, message) {
  if (!message) return ''
  const parts = []
  if (role === 'user') {
    if (typeof message.content === 'string' && message.content) parts.push(message.content)
    for (const file of Array.isArray(message.files) ? message.files : []) {
      if (file?.name) parts.push(`[附件] ${file.name}`)
    }
  } else {
    for (const block of Array.isArray(message.blocks) ? message.blocks : []) {
      if (block?.type === 'text' && !block.isTemplate && typeof block.text === 'string' && block.text.trim()) {
        parts.push(block.text)
      } else if (block?.type === 'tool_result' && block.kind === 'read_link') {
        const url = isWebUrl(block.url) ? block.url : ''
        if (url) parts.push(`[阅读链接] ${block.title ?? ''} ${url}`)
        else if (block.signature) parts.push(`[阅读链接签名] ${block.signature}`)
      }
    }
  }
  return parts.join('\n').trim()
}

/**
 * 从本地历史库读真实回传快照。
 * @param {object} params
 * @param {Array} [params.history] 直接传入的历史（自测用）
 * @param {string} [params.storeDir] 历史库目录
 * @param {number} params.limit 最多回传轮数，0 不限
 * @returns {Promise<Array<[object, object]>>}
 */
export async function readContextSnapshot({ history, storeDir, limit = 20 } = {}) {
  let source = history
  if (!Array.isArray(source)) {
    source = await readActiveHistory(storeDir)
  }
  const rounds = getContextRounds(source || [])
  return limit > 0 ? rounds.slice(-limit) : rounds
}
