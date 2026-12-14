/**
 * v0.2.0 回传检索：调用本地全局记忆库（mcp-memory）的 search_turns 命中对话轮次。
 *
 * 边界（作者裁定）：
 *   - 不新建第二套语义系统：选轮完全交给 mcp-memory 现成的关键词命中（LIKE）。
 *   - 工作区隔离：按当前会话 cwd 映射到一个 turns source，**只查该库**；
 *     未登记的工作区不放行（返回空），绝不 fallback 到别的工作区造成串味。
 *   - 只读：本模块不写任何记忆库文件。
 *
 * mcp-memory 契约（G:/WorkBuddy/mcp-memory/server.py 实读）：
 *   HTTP  POST http://127.0.0.1:8765/mcp
 *   body  {"jsonrpc":"2.0","id":1,"method":"tools/call",
 *          "params":{"name":"search_turns","arguments":{"query":...,"source":...,"limit":...}}}
 *   resp  {"result":{"content":[{"type":"text","text":"<JSON string>"}]}}
 *   也可用 stdio，但插件在 DSH 进程内无法稳定托管子进程，故选 HTTP。
 */
import fs from 'node:fs'
import path from 'node:path'

/** 默认 mcp-memory HTTP 端点；可用 config.memoryMcpUrl 覆盖。 */
const DEFAULT_MCP_URL = 'http://127.0.0.1:8765/mcp'
/** 单次查询超时：插件不能因为记忆库卡住而拖慢每轮对话。 */
const DEFAULT_TIMEOUT_MS = 1500

/**
 * sources.json 的 turns 源清单（带 kind/路径）。
 * 默认读 G:/WorkBuddy/mcp-memory/sources.json；测试可注入 sourcesLoader。
 * @returns {Array<{id:string,kind:string,path:string,enabled?:boolean}>}
 */
/** 候选路径：显式配置 → 环境变量 → 常见产物盘。读第一个存在的文件。 */
function defaultSourcesFile() {
  const candidates = [
    process.env.CHAT_BRIDGE_SOURCES,
    'G:/WorkBuddy/mcp-memory/sources.json',
  ].filter(Boolean)
  for (const file of candidates) {
    try { if (fs.existsSync(file)) return file } catch { /* ignore */ }
  }
  return null
}

export function loadTurnSources(sourcesPath) {
  try {
    const file = sourcesPath || defaultSourcesFile()
    if (!file) return []
    const data = JSON.parse(fs.readFileSync(file, 'utf8'))
    return (data.sources || []).filter((s) => s && s.kind === 'turns' && s.enabled !== false)
  } catch {
    return []
  }
}

/**
 * 从工作区绝对路径推断对应的 turns source id。
 *
 * 规则（老设计稿 §2 + sources.json 实况）：
 *   - 取 cwd 的 basename 与 source.path 的 basename 比较；
 *   - 根目录（basename 为 DSH_Workspace）→ path 直接指向 DSH_Workspace/.dsh-semantic 的源；
 *   - 子工作区（如 小狐狸）→ path 指向 DSH_Workspace/小狐狸/.dsh-semantic 的源；
 *   - 匹配不到返回 null（调用方据此放行，不跨库）。
 *
 * @param {string} cwd
 * @param {Array<{id:string,path:string}>} sources
 * @returns {string|null}
 */
export function workspaceSourceId(cwd, sources) {
  if (!cwd || !Array.isArray(sources) || sources.length === 0) return null
  const target = String(cwd).replace(/\\/g, '/').replace(/\/+$/, '')
  const targetName = target.split('/').pop() || ''
  // 按路径相似度匹配：source.path 去掉 /.dsh-semantic/turns.db 后应与 cwd 等价。
  let best = null
  let bestScore = -1
  for (const s of sources) {
    const base = String(s.path || '').replace(/\\/g, '/').replace(/\/\.dsh-semantic\/.*$/, '').replace(/\/+$/, '')
    if (!base) continue
    const baseName = base.split('/').pop() || ''
    let score = 0
    if (base === target) score = 3
    else if (baseName && baseName === targetName) score = 2
    else if (base.endsWith('/' + targetName)) score = 1
    if (score > bestScore) { bestScore = score; best = s.id }
  }
  return bestScore >= 1 ? best : null
}

/** JSON-RPC 调用 mcp-memory 的 search_turns。失败一律返回空结果，不抛给主链路。 */
export async function callSearchTurns({ query, source, limit = 5 }, {
  url = DEFAULT_MCP_URL,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl,
  diag = () => {},
} = {}) {
  const doFetch = fetchImpl || globalThis.fetch
  if (typeof doFetch !== 'function') {
    diag('recall-no-fetch', {})
    return []
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const body = {
      jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: {
        name: 'search_turns',
        arguments: {
          query: String(query || '').slice(0, 500),
          source,
          limit: Math.max(1, Math.min(Number(limit) || 5, 30)),
        },
      },
    }
    const res = await doFetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    if (!res.ok) {
      diag('recall-http-error', { status: res.status })
      return []
    }
    const payload = await res.json()
    if (payload?.error) {
      diag('recall-rpc-error', { message: payload.error.message })
      return []
    }
    const text = payload?.result?.content?.find?.((c) => c?.type === 'text')?.text
    if (!text) return []
    const data = JSON.parse(text)
    const results = Array.isArray(data?.results) ? data.results : []
    diag('recall-hits', { count: results.length, source, queryLength: String(query || '').length })
    return results
  } catch (error) {
    diag('recall-error', { message: error instanceof Error ? error.message : String(error) })
    return []
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 把 search_turns 结果渲染成 chat-demo 可复用的成对轮次 [userMsg, replyMsg]。
 * 只取 user_text / answer_text 两个字段，做成与 chat-demo 本地消息同构的形状，
 * 使 kernel/reply-adapter.js 的 isUsableReply / toContextText 原样生效。
 */
export function hitsToRounds(hits) {
  const rounds = []
  for (const hit of Array.isArray(hits) ? hits : []) {
    const q = typeof hit?.user_text === 'string' ? hit.user_text.trim() : ''
    const a = typeof hit?.answer_text === 'string' ? hit.answer_text.trim() : ''
    if (!q || !a) continue
    rounds.push([
      { role: 'user', content: q },
      { role: 'assistant', status: 'done', stopReason: null, blocks: [{ type: 'text', text: a, isTemplate: false }] },
    ])
  }
  return rounds
}

/**
 * 面向 pre-step 的高层入口：cwd + 本轮提问 → chat-demo 格式的成对轮次。
 * @returns {Promise<{rounds:Array, source:string|null, query:string}>}
 */
export async function recallForWorkspace({ cwd, query, limit = 5 }, options = {}) {
  const sources = options.sources || loadTurnSources(options.sourcesPath)
  const source = workspaceSourceId(cwd, sources)
  if (!source) {
    options.diag?.('recall-no-workspace', { cwd: cwd ?? null, available: sources.map((s) => s.id) })
    return { rounds: [], source: null, query: String(query || '') }
  }
  const hits = await callSearchTurns({ query, source, limit }, options)
  return { rounds: hitsToRounds(hits), source, query: String(query || '') }
}
