/**
 * 归档会话 → 本地消息转换：忠实移植 chat-demo src/services/chat/history/toLocal.ts。
 *
 * 这是「记忆不出错」的核心：
 *   - 状态映射：失败/超长/超时 → error（不进上下文），未完成/停止 → stopped；
 *   - READ_LINK：URL、标题、签名都保留，仅含签名的结果也保留（供请求恢复网页上下文）；
 *   - 消息树：按 id 排序、父 id 更小、角色交替、根为提问；current_message_id 定当前分支，
 *     当前消息之后的节点不展开——导入后「接着网页版那一条分支往下聊」靠这里。
 */

export const replyStatus = {
  FINISHED: 'done',
  CONTENT_FILTER: 'done',
  FAILED: 'error',
  CONTEXT_LENGTH_EXCEEDED: 'error',
  INCOMPLETE: 'stopped',
  TIMEOUT: 'error',
  WIP: 'stopped',
}

const isWebUrl = (value) => {
  if (typeof value !== 'string') return false
  try {
    return ['http:', 'https:'].includes(new URL(value).protocol)
  } catch {
    return false
  }
}

const fail = (key) => { throw new Error(key) }

/** 片段 → 内容块。只保留与回传有关的字段：正文、思考、READ_LINK 签名/URL/标题。 */
const toBlocks = (fragments, messageId) => {
  const searchKind = fragments.some((f) => f.type === 'TOOL_OPEN' || f.type === 'TOOL_FIND')
    ? 'deep_search'
    : 'search'
  return fragments.flatMap((item, index) => {
    const id = `history-${messageId}-${index}`
    switch (item.type) {
      case 'RESPONSE':
        return [{ type: 'text', text: item.content }]
      case 'TEMPLATE_RESPONSE':
        return [{ type: 'text', text: item.content, isTemplate: true }]
      case 'THINK':
        return [{ type: 'thinking', thinking: item.content }]
      case 'READ_LINK':
        return item.results.flatMap((result, resultIndex) => {
          const url = result.url && isWebUrl(result.url) ? result.url : ''
          if (!url && !result.signature.trim()) return []
          const toolId = `${id}-${resultIndex}`
          return [{
            type: 'tool_result',
            kind: 'read_link',
            tool_use_id: toolId,
            url,
            title: result.title ?? null,
            signature: result.signature,
          }]
        })
      default:
        return []
    }
  })
}

const toUser = (message) => ({
  id: String(message.id),
  role: 'user',
  createdAt: message.inserted_at,
  content: message.fragments
    .filter((f) => f.type === 'REQUEST')
    .map((f) => f.content)
    .join('\n'),
  files: message.fragments
    .filter((f) => f.type === 'FILE')
    .flatMap((f) => f.files.map((entry) => ({
      id: entry.id,
      name: entry.file_name,
      isImage: entry.is_image,
      exportPath: entry.export_path,
    }))),
})

const toAssistant = (message) => {
  const blocks = toBlocks(message.fragments, String(message.id))
  const refused = message.status === 'CONTENT_FILTER'
  return {
    id: String(message.id),
    role: 'assistant',
    createdAt: message.inserted_at,
    status: replyStatus[message.status],
    thinking: message.thinking_enabled,
    search: message.search_enabled,
    stopReason: refused ? 'refusal' : undefined,
    // 拒绝回复丢弃正文和思考，只保留模板提示与工具步骤。
    blocks: refused
      ? blocks.filter((b) => b.type !== 'thinking' && (b.type !== 'text' || b.isTemplate))
      : blocks,
  }
}

/**
 * 按 current_message_id 线性化消息树，返回当前分支的消息序列。
 * 角色交替与父 id 顺序校验失败即抛错，避免导入一棵坏树污染记忆。
 */
export const linearizeBranch = (file) => {
  const sorted = [...file.messages].sort((a, b) => a.id - b.id)
  const byId = new Map()
  for (const message of sorted) {
    const { id, parent_id: parentId } = message
    const parent = parentId === null ? undefined : byId.get(parentId)
    if (
      byId.has(id) ||
      (parentId === null ? message.role !== 'USER' : !parent) ||
      (parent && parent.role === (message.role === 'USER' ? 'USER' : 'ASSISTANT'))
    ) {
      fail('backupInvalidBranches')
    }
    byId.set(id, message)
  }
  if (!byId.has(file.current_message_id)) fail('backupInvalidBranches')

  // 从当前消息回溯到根，得到当前分支的 id 路径。
  const path = []
  let current = byId.get(file.current_message_id)
  while (current) {
    path.unshift(current)
    // 父 id 必须更小，回溯时 id 严格递减，不可能成环；深度超过消息总数即视为坏树。
    if (path.length > sorted.length) fail('backupInvalidBranches')
    current = current.parent_id === null ? undefined : byId.get(current.parent_id)
  }
  return path.map((m) => (m.role === 'USER' ? toUser(m) : toAssistant(m)))
}

/** 兼容旧名：转换单个会话为 { session, messages }。 */
export const toLocalSession = (file) => ({
  session: {
    id: file.id,
    title: file.title ?? '',
    createdAt: file.inserted_at,
    updatedAt: file.updated_at,
  },
  messages: linearizeBranch(file),
})
