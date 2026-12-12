/**
 * 回传桥接：把 chat-demo 浏览器内核里的网页历史，在 pre-step 阶段注入 DSH 请求。
 *
 * 依据：DSH 官方用 agent/pre-step 注入上下文（latest-reminder / session-reference /
 * agent-instructions 都走这里）。PreStepDecision 的 enter 分支带 messages: UserMessage[]，
 * 是官方支持的注入点，不是 hack。
 *
 * 注入对象只限「聊天（网页记忆）」模式的 agent。判定失败时一律放行原消息，
 * 保证工作模式行为与未装本插件时完全一致（作者的验收标准）。
 */
import { createUserMessage } from '@deepseek-ai/dsh-llm'

const SOURCE_KIND = 'chat-bridge-history'

/**
 * 判定一个 agent 是否处于聊天记忆模式。
 * preset id 写在 agent 的 preset 元数据里；名字以实际 DSH 版本的字段为准，
 * 这里同时兼容几种常见落点，取不到一律判 false（保守，绝不误注入工作模式）。
 */
function isChatBridgeAgent(agent) {
  const marker = agent?.preset?.id ?? agent?.presetId ?? agent?.config?.preset
  return marker === 'chat-bridge'
}

/**
 * 把回传 API 产出的快照渲染成一条带来源标记的用户消息。
 * source.kind 让去重与审计可识别；form: 'snapshot' 与 DSH 原生快照语义一致。
 */
function historyMessage(text, meta = {}) {
  return createUserMessage({
    content: [{ type: 'text', text }],
    source: {
      kind: SOURCE_KIND,
      form: 'snapshot',
      sections: [{ name: 'chat-demo-history', text }],
      ...meta,
    },
  })
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {object} options
 * @param {object} kernel 数据内核 HTTP 面，提供 readContext()
 * @returns 注册到 ctx 的桥接服务
 */
export function createInjectService(ctx, options, kernel) {
  const state = { lastError: null, injectedCount: 0 }

  /**
   * pre-step listener：先走 next() 拿到原决策，再决定是否追加网页历史。
   * 任何异常都吞掉并放行，绝不让桥接故障阻断正常对话。
   */
  ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
    const decision = await next()
    if (decision.kind === 'reject' || signal.aborted) return decision
    if (!isChatBridgeAgent(agent)) return decision

    try {
      const context = await kernel.readContext({
        strategy: options.bridgeStrategy,
        limit: options.contextRounds ?? 20,
      })
      if (!context || !context.text) return decision
      const injected = historyMessage(context.text, {
        source: context.source,
        rounds: context.rounds,
      })
      state.injectedCount += 1
      state.lastError = null
      // 快照放在用户消息之后、模型调用之前；prepend listener 保证顺序在其它上下文之前。
      return { ...decision, messages: decision.messages.concat(injected) }
    } catch (error) {
      state.lastError = error instanceof Error ? error.message : String(error)
      return decision
    }
  }, { prepend: true })

  return {
    name: 'chatBridge',
    state,
    /** 供诊断/自测：当前内核里有多少轮网页历史可用。 */
    async stats() {
      try {
        return await kernel.stats()
      } catch (error) {
        return { ok: false, error: String(error) }
      }
    },
  }
}
