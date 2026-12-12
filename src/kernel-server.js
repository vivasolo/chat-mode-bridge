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
import { readContextSnapshot, toContextText } from '../kernel/reply-adapter.js'
import { importArchive, checkArchiveFormat } from '../kernel/import-archive.js'
import {
  saveSession, setActiveSession, readActiveHistory, listSessions, exportActive,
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
  if (rel === '' || rel === '/') {
    sendFile(res, path.join(DIST, 'index.html'), true)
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
  const lines = ['<chat-demo-history>', '以下是从网页版导入的历史对话，按原网页版上下文规则回传。']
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
  const storeDir = options.storeDir || options.kernelDir
  const roundsFor = (opts) => readContextSnapshot({ ...opts, storeDir })

  /** 回传读取：snapshot 快照序列化；native 保留原生 messages 结构（实验）。 */
  async function readContext({ strategy = 'snapshot', limit = 20 } = {}) {
    const rounds = await roundsFor({ limit })
    if (!rounds || rounds.length === 0) return null
    const base = { strategy, rounds: rounds.length, source: { kind: 'chat-bridge-history' } }
    if (strategy === 'native') {
      return { ...base, messages: rounds, text: renderSnapshot(rounds) }
    }
    return { ...base, text: renderSnapshot(rounds) }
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
  handler.stats = stats
  handler.importZip = importZip
  return handler
}
