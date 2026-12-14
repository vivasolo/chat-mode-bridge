/**
 * 回传桥接：把网页历史在 pre-step 阶段注入 DSH 请求。
 *
 * 依据：DSH 官方用 agent/pre-step 注入上下文（latest-reminder / session-reference /
 * agent-instructions 都走这里）。PreStepDecision 的 enter 分支带 messages: UserMessage[]，
 * 是官方支持的注入点，不是 hack。
 *
 * 注入对象只限「聊天（网页记忆）」模式的 agent。判定失败时一律放行原消息，
 * 保证工作模式行为与未装本插件时完全一致（作者的验收标准）。
 *
 * ⚠️ v0.1.4 诊断探针：P0-2（preset 实际字段）/ P1-4（messages 顺序）/ P1-5（重复注入）
 *    三个问题都需要真机取证才能定修法。这里只加只读日志，不改判定与注入逻辑。
 *    取证后按 config.diagnose=false 关闭。
 */
/**
 * DSH 运行时的 createUserMessage；本地单测环境没有该宿主包，降级为等价最小实现。
 * 真机仍走 DSH 官方实现，行为不变；测试只验证注入逻辑（role/content/source）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { PRESET_ID } from '../presets/chat-bridge/definition.js'

let createUserMessage
try {
  ({ createUserMessage } = await import('@deepseek-ai/dsh-llm'))
} catch {
  createUserMessage = (opts) => ({ role: 'user', ...opts })
}

const SOURCE_KIND = 'chat-bridge-history'

/**
 * 判定一个 agent 是否处于聊天记忆模式。
 *
 * P0-2 真机证据（v0.1.6 diagnostic.log 15:08:52 / 15:09:01 两轮）：
 *   agent 上 preset.id / presetId / config.preset / meta.agentPreset 四个字段**全为 null**，
 *   唯一可靠落点是官方 API ctx.get('agentPresets').presetForSession(agent.session)，
 *   真机返回字符串 "chat-bridge"。
 * 因此改为：officialPreset 优先（字符串或对象 id 都兼容），agent 自身字段仅作兜底。
 */
const normalizePresetId = (value) => {
  if (typeof value === 'string') return value
  if (value && typeof value === 'object') return value.id ?? value.presetId ?? null
  return null
}

function isChatBridgeAgent(agent, officialPreset) {
  const officialId = normalizePresetId(officialPreset)
  if (officialId) return officialId === PRESET_ID
  // 兜底：官方 API 未就绪/无该 session 记录时，才退回 agent 自身字段。
  const marker = agent?.preset?.id ?? agent?.presetId ?? agent?.config?.preset ?? agent?.meta?.agentPreset
  return marker === PRESET_ID
}

/**
 * 诊断日志：同时写两处——
 *   1) ctx.logger.info `[chat-bridge:diag]`（前 8 条，供 DevTools Console 看）；
 *   2) 落盘到 options.diagFile（全量、带时间戳，供直接读文件取证，不依赖 logger 是否进 Console）。
 *
 * 落盘是这次的关键：真机证明 ctx.logger 不进 DevTools Console，翻文件也找不到，
 * 所以诊断必须自己写文件才能拿到。写文件全程 try/catch，失败绝不影响主链路。
 * config.diagnose=false 可彻底关闭两处。
 */
function makeDiag(ctx, enabled, diagFile) {
  let budget = enabled ? 8 : 0
  if (enabled && diagFile) {
    try { fs.mkdirSync(path.dirname(diagFile), { recursive: true }) } catch { /* ignore */ }
  }
  return (label, data) => {
    if (!enabled) return
    // 1) 控制台（限量）
    if (budget > 0) {
      budget -= 1
      try {
        ctx.logger?.info?.(`[chat-bridge:diag] ${label} ${JSON.stringify(data)}`)
      } catch { /* ignore */ }
    }
    // 2) 落盘（全量，不随 budget 截断）
    if (diagFile) {
      try {
        const line = `${new Date().toISOString()} ${label} ${JSON.stringify(data)}\n`
        fs.appendFileSync(diagFile, line, 'utf8')
      } catch { /* ignore */ }
    }
  }
}

/**
 * v0.2.0：取本轮用户输入全文作为检索词。
 * 只取 DSH 原生用户消息（source.kind==='user' 或无 kind 的 role=user），
 * 跳过我们注入的快照与其它插件注入，避免用历史当 query 自我放大。
 */
function currentUserQuery(messages) {
  const list = Array.isArray(messages) ? messages : []
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const m = list[i]
    const kind = m?.source?.kind
    if (kind && kind !== 'user') continue
    if (m?.role !== 'user') continue
    const parts = Array.isArray(m?.content)
      ? m.content.map((b) => (typeof b?.text === 'string' ? b.text : '')).join('')
      : (typeof m?.content === 'string' ? m.content : '')
    const text = String(parts).trim()
    if (text) return text
  }
  return ''
}

/** 把消息压成可打印的摘要（只看 role / source.kind / 正文前 60 字）。 */
function summarizeMessages(messages) {
  return (Array.isArray(messages) ? messages : []).map((m) => {
    let text = ''
    if (typeof m?.content === 'string') text = m.content
    else if (Array.isArray(m?.content)) {
      text = m.content.map((b) => (typeof b?.text === 'string' ? b.text : '')).join('')
    }
    return { role: m?.role, kind: m?.source?.kind, text: text.slice(0, 60) }
  })
}

/**
 * P1-4 真机修复（v0.1.7 取证）：把历史快照插到「本轮用户消息之前」作为前情。
 *
 * 真机 messages-before 形状（v0.1.7 diagnostic.log 15:16:46）：
 *   [ {kind:'plugin:meow-memory'}, {kind:'user', text:本轮输入}, {kind:'runtime-context'} ]
 *   —— 本轮用户消息不是最后一条，后面还跟着 runtime-context；无脑 concat 到尾部
 *   会把历史放到运行时上下文之后，失去「前情」作用。
 * 识别锚点：最后一条 DSH 原生用户消息（source.kind === 'user'，或 role=user 且无 kind）。
 * 找不到锚点时退回追加到尾部（安全兜底，不改变消息条数）。
 */
function insertHistoryBeforeUserTurn(messages, injected) {
  const list = Array.isArray(messages) ? messages.slice() : []
  let at = -1
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const m = list[i]
    const isUserTurn = m?.source?.kind === 'user' || (m?.role === 'user' && !m?.source?.kind)
    if (isUserTurn) { at = i; break }
  }
  list.splice(at >= 0 ? at : list.length, 0, injected)
  return list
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
  const diag = makeDiag(ctx, options.diagnose !== false, options.diagFile)

  // 启动横幅：写进诊断文件。只要文件里有这一行，就证明插件加载 + listener 注册成功；
  // 缺它说明插件没装载；有它但没有 agent-preset-fields 说明 pre-step 没触发（会话未起跑）。
  diag('service-ready', { version: options.version ?? null, hasDiagFile: Boolean(options.diagFile) })

  /**
   * pre-step listener：先走 next() 拿到原决策，再决定是否追加网页历史。
   * 任何异常都吞掉并放行，绝不让桥接故障阻断正常对话。
   */
  ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
    const decision = await next()
    if (decision.kind === 'reject' || signal.aborted) return decision

    // P0-2 取证：把 agent 上所有可能的 preset 落点原样打印（只读，不参与判定）。
    let officialPreset = null
    try {
      officialPreset = ctx.get?.('agentPresets')?.presetForSession?.(agent?.session) ?? null
    } catch { /* 注册表未就绪 */ }
    diag('agent-preset-fields', {
      keys: Object.keys(agent ?? {}),
      'preset.id': agent?.preset?.id ?? null,
      presetId: agent?.presetId ?? null,
      'config.preset': agent?.config?.preset ?? null,
      'meta.agentPreset': agent?.meta?.agentPreset ?? null,
      officialPresetForSession: officialPreset,
      judgedHit: isChatBridgeAgent(agent, officialPreset),
    })

    if (!isChatBridgeAgent(agent, officialPreset)) return decision

    try {
      // P1-4 取证：注入前 decision.messages 的实际顺序（最后一条是否本轮用户输入）。
      diag('messages-before', summarizeMessages(decision.messages))

      // v0.2.0 主路径：本轮用户输入作 query，按 cwd 隔离查当前工作区的记忆库。
      // DSH 官方 plugin-reference 就用 agent.session.header.cwd（源码实读），不是猜字段。
      const cwd = agent?.session?.header?.cwd ?? null
      const query = currentUserQuery(decision.messages)
      let context = null
      if (typeof kernel.recallContext === 'function' && cwd && query) {
        try {
          context = await kernel.recallContext({ cwd, query, limit: options.contextRounds ?? 100 })
          if (!context) diag('recall-empty', { cwd, queryLength: query.length })
        } catch (error) {
          diag('recall-failed', { message: error instanceof Error ? error.message : String(error) })
        }
      }
      // 兜底：记忆库未命中/不可用时，保留旧回传链（ZIP 导入的网页历史仍生效）。
      if (!context) {
        context = await kernel.readContext({
          strategy: options.bridgeStrategy,
          limit: options.contextRounds ?? 100,
        })
      }
      if (!context || !context.text) {
        diag('context-empty', { rounds: context?.rounds ?? 0 })
        return decision
      }
      const injected = historyMessage(context.text, {
        source: context.source,
        rounds: context.rounds,
      })
      state.injectedCount += 1
      state.lastError = null

      // P1-5 取证：本轮 decision.messages 里已有的同源快照条数（>0 即重复注入）。
      const existingSnapshots = summarizeMessages(decision.messages)
        .filter((m) => m.kind === SOURCE_KIND).length
      // source.from 由内核 readContext() 给出：'indexeddb'（浏览器回写源，TTL 内）
      // 或 'disk'（Node 磁盘兜底）。用于真机确认实际走的是哪条回传链。
      diag('inject', {
        rounds: context.rounds,
        source: context.source?.from ?? null,
        workspace: context.source?.workspace ?? null,
        queryLength: query.length,
        existingSnapshots,
        injectedCount: state.injectedCount,
      })

      // P1-4 取证后（v0.1.7）：快照插到本轮用户消息之前作为前情，不再无脑追加到尾部。
      diag('messages-after', summarizeMessages(
        insertHistoryBeforeUserTurn(decision.messages, injected),
      ))
      return { ...decision, messages: insertHistoryBeforeUserTurn(decision.messages, injected) }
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
