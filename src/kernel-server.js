/**
 * 数据内核 HTTP 面：/webchat 前缀。
 *
 * 已接入真实链路：
 *   POST /webchat/api/import           -> importArchive（fflate 解 ZIP）→ 本地历史库
 *   GET  /webchat/api/bridge/context   -> 回传 API（getContextRounds + toContextText）
 *   GET  /webchat/api/sessions         -> 列出本地会话
 *   GET  /webchat/api/export           -> 导出 active 会话（意义系统接入口）
 *   POST /webchat/api/active           -> 切换 active 会话
 *
 * 浏览器隐藏 iframe 里的 chat-demo 前端仍由 /webchat/ 静态托管（接入时从上游放 dist）。
 * 本 Node 侧内核与浏览器 IndexedDB 是两份存储：导入器写本地历史库 + 浏览器前端各自导入。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readContextSnapshot, toContextText, isUsableReply } from '../kernel/reply-adapter.js'
import { recallForWorkspace } from '../kernel/memory-recall.js'
import { importArchive, checkArchiveFormat } from '../kernel/import-archive.js'
import {
  saveSession, setActiveSession, readActiveHistory, listSessions, exportActive,
  readSession, readActiveSessionId, migrateLegacyHistory,
} from '../kernel/history-store.js'

/** 构建产物位置：随包分发的 chat-demo 前端（隐藏 iframe 运行，承载 IndexedDB）。 */
const DIST = fileURLToPath(new URL('../webview/dist/', import.meta.url))
const BRAND_MARK = fileURLToPath(new URL('../webview/brand-mark.svg', import.meta.url))

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp',
  '.gif': 'image/gif', '.ico': 'image/x-icon', '.map': 'application/json; charset=utf-8',
}

/** 页面启动前铺好登录态：网页版要 API Key 才进主界面；真鉴权由 DSH 侧负责，这里塞占位值。 */
const BOOTSTRAP = `<script>(function(){try{var s=window.localStorage;
if(!s.getItem('chat-demo:api-key'))s.setItem('chat-demo:api-key','dsh');
if(!s.getItem('chat-demo:locale'))s.setItem('chat-demo:locale','zh-CN');
}catch(e){}})();</script>`

const json = (res, code, body) => {
  res.statusCode = code
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(body))
}

/**
 * 来源校验（纵深防御，P0-3）：历史是明文，API 不该被跨站页面读取/写入。
 * 宿主 webServer 路由本身已声明 auth: 'required'（见 index.js），身份由 DSH 校验；
 * 这里再挡一层浏览器跨站请求：
 *   - Sec-Fetch-Site: cross-site → 拒绝；
 *   - 带 Origin 时要求与 Host 同源；
 *   - 无 Origin 的本机 CLI（curl / 用户手动导入）放行，保留离线导入能力。
 */
function isAllowedSource(req) {
  const headers = req.headers || {}
  if (headers['sec-fetch-site'] === 'cross-site') return false
  const origin = headers.origin
  if (!origin) return true
  const host = headers.host
  try {
    const parsed = new URL(origin)
    return !host || parsed.host.toLowerCase() === String(host).toLowerCase()
  } catch {
    return false
  }
}

const readBody = (req) => new Promise((resolve, reject) => {
  const chunks = []
  req.on('data', (c) => chunks.push(c))
  req.on('end', () => resolve(Buffer.concat(chunks)))
  req.on('error', reject)
})

/** 目标路径是否落在基准目录内（防止 `..` 跳出静态产物目录）。 */
function isInside(base, target) {
  const root = base.endsWith('/') || base.endsWith('\\') ? base : `${base}${path.sep}`
  return target === base || target.startsWith(root)
}

/** 桥页面位置：极简同源 bridge（IndexedDB 承载 + 回写），替换 6.4M 的 chat-demo 前端。 */
const BRIDGE_INDEX = fileURLToPath(new URL('../webview/bridge/index.html', import.meta.url))

/** 托管静态产物：入口页注入引导脚本，其余按扩展名给 MIME。 */
function sendFile(res, file, isIndex = false) {
  let buf
  try {
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('not found')
      return
    }
    buf = fs.readFileSync(file)
    if (isIndex) buf = Buffer.from(buf.toString('utf8').replace(/<head>/iu, `<head>${BOOTSTRAP}`))
  } catch {
    res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' }).end('read error')
    return
  }
  const type = MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream'
  res.writeHead(200, { 'content-type': type, 'content-length': buf.length, 'cache-control': 'no-cache' })
  res.end(buf)
}

/** /webchat 静态资源分发。返回 false 表示不是静态请求（交给 404）。 */
function serveStatic(req, res, url, method) {
  if (method !== 'GET' && method !== 'HEAD') return false
  let rel = url.slice('/webchat'.length)
  if (rel === '' || rel === '/' || rel === '/bridge' || rel === '/bridge/') {
    // 根路径与 bridge 路径都返回极简数据桥页面（IndexedDB 承载，不再是 6.4M 前端）。
    sendFile(res, BRIDGE_INDEX)
    return true
  }
  if (rel === '/brand-mark.svg') {
    sendFile(res, BRAND_MARK)
    return true
  }
  // 去掉查询串已经在调用方做过；这里只做路径解码 + 穿越防护。
  let decoded
  try {
    decoded = decodeURIComponent(rel)
  } catch {
    res.writeHead(400).end('bad path')
    return true
  }
  const target = path.resolve(DIST, `.${decoded}`)
  if (!isInside(path.resolve(DIST), target)) {
    res.writeHead(403).end('forbidden')
    return true
  }
  sendFile(res, target)
  return true
}

/** 把成对轮次渲染成可注入的快照文本（保留正文、附件名、阅读链接签名）。 */
export function renderSnapshot(rounds) {
  const lines = ['<chat-demo-history>', '以下是本地记忆库命中的历史对话原话，按 chat-demo 上下文规则回传。']
  for (const [user, reply] of rounds) {
    const q = toContextText('user', user)
    const a = toContextText('assistant', reply)
    if (q) lines.push(`[用户] ${q}`)
    if (a) lines.push(`[助手] ${a}`)
  }
  lines.push('</chat-demo-history>')
  return lines.join('\n')
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {object} options
 * @returns {{ (req, res): void, readContext: Function, stats: Function, importZip: Function }}
 */
export function createKernelServer(ctx, options) {
  // P1-6：默认历史库落到 DSH_HOME，不随插件升级丢失；显式 storeDir 优先（测试/自定义）。
  const storeDir = options.storeDir
    || (options.home ? path.join(options.home, 'chat-mode-bridge', 'history') : options.kernelDir)
  // 一次性迁移旧插件目录的数据（幂等，不覆盖新库）。
  void migrateLegacyHistory(storeDir).then((result) => {
    if (result.migrated) ctx.logger?.info?.(`chat-mode-bridge: 历史库已从 ${result.from} 迁移到 ${result.to}`)
  }, () => { /* 迁移失败不阻断启动 */ })
  const roundsFor = (opts) => readContextSnapshot({ ...opts, storeDir })

  // P0-1 补桥：浏览器 IndexedDB 回写来的 active 历史。优先用它，磁盘作兜底。
  // 带时间戳，超过 TTL 视为陈旧自动回退磁盘（iframe 未加载 / 桥故障时不影响功能）。
  const indexedDb = { messages: null, at: 0 }
  const IDB_TTL_MS = 60_000

  /** 回传读取：优先浏览器 IndexedDB 回写源，缺失/陈旧时回退 Node 磁盘。 */
  async function readContext({ strategy = 'snapshot', limit = 20 } = {}) {
    let rounds
    let source = 'disk'
    if (indexedDb.messages && Date.now() - indexedDb.at < IDB_TTL_MS) {
      rounds = await readContextSnapshot({ history: indexedDb.messages, limit })
      if (rounds && rounds.length > 0) source = 'indexeddb'
    }
    if (!rounds || rounds.length === 0) {
      rounds = await roundsFor({ limit })
    }
    if (!rounds || rounds.length === 0) return null
    const base = { strategy, rounds: rounds.length, source: { kind: 'chat-bridge-history', from: source } }
    if (strategy === 'native') {
      return { ...base, messages: rounds, text: renderSnapshot(rounds) }
    }
    return { ...base, text: renderSnapshot(rounds) }
  }

  /**
   * v0.2.0 回传：按当前工作区 cwd 隔离，用本轮用户输入全文调 mcp-memory 命中轮次。
   *
   * 与旧 readContext 的区别：
   *   - 选轮由 mcp-memory 的关键词命中决定（不新建语义系统，作者裁定）；
   *   - 只查当前工作区对应的 turns.db，未登记则空（不跨库）；
   *   - 命中轮次经 chat-demo 的 isUsableReply 过滤后按原话渲染。
   * 任何失败都返回 null，让 pre-step 放行原消息。
   *
   * @param {{cwd:string, query:string, limit?:number}} params
   */
  async function recallContext({ cwd, query, limit } = {}) {
    const cap = Math.max(1, Math.min(Number(limit) || options.contextRounds || 100, 500))
    const recallOptions = {
      sourcesPath: options.sourcesPath,
      url: options.memoryMcpUrl,
      timeoutMs: options.memoryTimeoutMs,
      diag: (stage, data) => {
        if (!options.diagFile) return
        try {
          fs.appendFileSync(
            options.diagFile,
            `${new Date().toISOString()} recall-diag ${JSON.stringify({ stage, ...data })}\n`,
            'utf8',
          )
        } catch { /* 诊断不阻断主链路 */ }
      },
    }
    const { rounds, source } = await recallForWorkspace({ cwd, query, limit: cap }, recallOptions)
    if (!source || !Array.isArray(rounds) || rounds.length === 0) return null
    // chat-demo 规则：只保留「用户 + 可用回答」成对轮次。
    const usable = rounds.filter(([user, reply]) => user && isUsableReply(reply))
    if (usable.length === 0) return null
    const sliced = usable.slice(-cap)
    return {
      strategy: 'recall',
      rounds: sliced.length,
      source: { kind: 'chat-bridge-history', from: 'memory', workspace: source },
      text: renderSnapshot(sliced),
      messages: sliced,
    }
  }

  /** 供诊断：当前回传源与桥状态。 */
  function bridgeState() {
    return {
      indexeddbFresh: !!(indexedDb.messages && Date.now() - indexedDb.at < IDB_TTL_MS),
      indexeddbRounds: indexedDb.messages ? (indexedDb.messages.length / 2) : 0,
      indexeddbAt: indexedDb.at,
    }
  }

  /** 导入 ZIP → 本地历史库；返回会话数与消息数。 */
  async function importZip(zipBytes) {
    checkArchiveFormat(zipBytes)
    const { manifest, sessions } = importArchive(zipBytes)
    let total = 0
    const saved = []
    for (const local of sessions) {
      const result = await saveSession(local, storeDir)
      total += result.messages
      saved.push(result)
    }
    return { ok: true, version: manifest.export_format_version, sessions: saved.length, messages: total, saved }
  }

  async function stats() {
    const [rounds, sessions] = await Promise.all([roundsFor({ limit: 0 }), listSessions(storeDir)])
    return { ok: true, rounds: rounds?.length ?? 0, sessions, storeDir }
  }

  /** HTTP 分发。 */
  function handler(req, res) {
    const url = (req.url || '/').split('?')[0]
    const method = req.method || 'GET'

    // 所有数据 API 统一过来源校验；静态资源与引导页不受影响。
    if (url.startsWith('/webchat/api/') && !isAllowedSource(req)) {
      json(res, 403, { ok: false, error: 'forbidden: cross-origin' })
      return
    }

    if (url === '/webchat/api/bridge/context' && method === 'GET') {
      void readContext({ strategy: options.bridgeStrategy }).then(
        (result) => json(res, 200, result ?? { strategy: options.bridgeStrategy, rounds: 0, text: '' }),
        (error) => json(res, 500, { ok: false, error: String(error) }),
      )
      return
    }
    if (url === '/webchat/api/import' && method === 'POST') {
      void readBody(req).then(
        async (body) => {
          try {
            json(res, 200, await importZip(body))
          } catch (error) {
            json(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) })
          }
        },
        (error) => json(res, 400, { ok: false, error: String(error) }),
      )
      return
    }
    if (url === '/webchat/api/sessions' && method === 'GET') {
      void listSessions(storeDir).then(
        (sessions) => json(res, 200, { ok: true, sessions }),
        (error) => json(res, 500, { ok: false, error: String(error) }),
      )
      return
    }
    if (url === '/webchat/api/session' && method === 'GET') {
      // 单会话读取：bridge 页面用它把磁盘会话灌进 IndexedDB。
      const id = new URL(req.url || '/', 'http://localhost').searchParams.get('id')
      if (!id) { json(res, 400, { ok: false, error: 'missing id' }); return }
      void readSession(id, storeDir).then(
        (messages) => json(res, 200, { ok: true, id, messages }),
        (error) => json(res, 500, { ok: false, error: String(error) }),
      )
      return
    }
    if (url === '/webchat/api/active' && method === 'GET') {
      void readActiveSessionId(storeDir).then(
        (sessionId) => json(res, 200, { ok: true, sessionId }),
        (error) => json(res, 500, { ok: false, error: String(error) }),
      )
      return
    }
    if (url === '/webchat/api/indexeddb/history' && method === 'POST') {
      // bridge 页面把 IndexedDB 里的 active 历史回写进来；做结构校验防污染。
      void readBody(req).then(
        (body) => {
          try {
            const parsed = JSON.parse(body.toString('utf8'))
            if (!Array.isArray(parsed.messages) || !parsed.sessionId) {
              json(res, 400, { ok: false, error: 'invalid history payload' })
              return
            }
            indexedDb.messages = parsed.messages
            indexedDb.at = Date.now()
            json(res, 200, { ok: true, messages: parsed.messages.length, sessionId: parsed.sessionId })
          } catch (error) {
            json(res, 400, { ok: false, error: String(error) })
          }
        },
        (error) => json(res, 400, { ok: false, error: String(error) }),
      )
      return
    }
    if (url === '/webchat/api/bridge-state' && method === 'GET') {
      json(res, 200, { ok: true, ...bridgeState() })
      return
    }
    if (url === '/webchat/api/client-diag' && method === 'POST') {
      // client 半边（静态 client 模块 / bridge iframe 代理）落盘诊断到 diagnostic.log。
      // 只保留固定字段，避免任意内容写进日志；同源/来源校验已在上面统一做过。
      void readBody(req).then(
        (body) => {
          try {
            const parsed = JSON.parse(body.toString('utf8'))
            const events = Array.isArray(parsed.events) ? parsed.events : [parsed]
            const clean = events.slice(0, 32).map((row) => {
              const out = {}
              for (const key of [
                'stage', 'at', 'hasRequire', 'ok', 'error', 'hasSlots', 'hasReact',
                'slot', 'messages', 'name', 'size', 'bytes', 'channel',
              ]) {
                if (row && row[key] !== undefined && row[key] !== null) out[key] = row[key]
              }
              return out
            })
            if (options.diagFile) {
              try {
                fs.mkdirSync(path.dirname(options.diagFile), { recursive: true })
                fs.appendFileSync(
                  options.diagFile,
                  clean.map((row) => `${new Date().toISOString()} client-diag ${JSON.stringify(row)}\n`).join(''),
                  'utf8',
                )
              } catch { /* 诊断失败不影响请求 */ }
            }
            json(res, 200, { ok: true, count: clean.length })
          } catch (error) {
            json(res, 400, { ok: false, error: String(error) })
          }
        },
        (error) => json(res, 400, { ok: false, error: String(error) }),
      )
      return
    }
    if (url === '/webchat/api/active' && method === 'POST') {
      void readBody(req).then(
        async (body) => {
          try {
            const { sessionId } = JSON.parse(body.toString('utf8'))
            await setActiveSession(sessionId, storeDir)
            const messages = await readActiveHistory(storeDir)
            json(res, 200, { ok: true, sessionId, messages: messages.length })
          } catch (error) {
            json(res, 400, { ok: false, error: String(error) })
          }
        },
        (error) => json(res, 400, { ok: false, error: String(error) }),
      )
      return
    }
    if (url === '/webchat/api/export' && method === 'GET') {
      void exportActive(storeDir).then(
        (data) => json(res, 200, { ok: true, data }),
        (error) => json(res, 500, { ok: false, error: String(error) }),
      )
      return
    }
    if (url === '/webchat/api/stats' && method === 'GET') {
      void stats().then(
        (data) => json(res, 200, data),
        (error) => json(res, 500, { ok: false, error: String(error) }),
      )
      return
    }
    // API 路由未命中：/webchat/api/* 明确 404，其余交给静态产物。
    if (url.startsWith('/webchat/api/')) {
      json(res, 404, { ok: false, error: 'not found' })
      return
    }
    if (url.startsWith('/webchat') && serveStatic(req, res, url, method)) return
    json(res, 404, { ok: false, error: 'not found' })
  }

  handler.readContext = readContext
  handler.recallContext = recallContext
  handler.stats = stats
  handler.importZip = importZip
  handler.bridgeState = bridgeState
  return handler
}
