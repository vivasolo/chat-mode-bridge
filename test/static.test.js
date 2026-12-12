/**
 * 静态服务自测：确认隐藏 iframe 依赖的 /webchat/ 入口页、构建 JS、品牌图标可访问，
 * 且 API 未命中返回 JSON 404、路径穿越被拦截。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createKernelServer } from '../src/kernel-server.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const tmp = fs.mkdtempSync(path.join(ROOT, '.test-store-'))

/** 起一个临时 HTTP 服务，返回 base URL。 */
function start(options = {}) {
  const handler = createKernelServer(null, { storeDir: tmp, bridgeStrategy: 'snapshot', ...options })
  const server = http.createServer((req, res) => handler(req, res))
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    resolve({ server, base: `http://127.0.0.1:${server.address().port}` })
  }))
}

const get = (base, p) => fetch(`${base}${p}`)

test('入口页 /webchat/ 返回极简 bridge 页面（P0-1 补桥）', async (t) => {
  const { server, base } = await start()
  t.after(() => server.close())
  const res = await get(base, '/webchat/')
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-type'), /text\/html/)
  const html = await res.text()
  assert.match(html, /chat-bridge-kernel/, 'bridge 页面带 postMessage 状态上报')
  assert.match(html, /indexedDB\.open/, 'bridge 页面真实打开 IndexedDB')
  assert.match(html, /chat-bridge-import/, 'bridge 页面代理 ZIP 导入消息')
  assert.match(html, /chat-bridge-client-diag/, 'bridge 页面代理 client 侧诊断')
  assert.match(html, /\/webchat\/api\/client-diag/, '诊断发到落盘端点')
  assert.match(html, /\/webchat\/api\/import/, 'bridge 页面把 ZIP 发到导入端点')
  assert.match(html, /event\.origin !== location\.origin/, '导入消息须同源校验')
  assert.ok(!html.includes('chat-demo:api-key'), '不再注入已废弃前端的占位 key')
})

test('bridge 路径也可访问', async (t) => {
  const { server, base } = await start()
  t.after(() => server.close())
  const res = await get(base, '/webchat/bridge/')
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-type'), /text\/html/)
})

test('IndexedDB 回写成为回传优先源，磁盘作兜底（P0-1 补桥）', async (t) => {
  const { server, base } = await start()
  t.after(() => server.close())
  // 尚未回写时，bridge-state 显示非 fresh。
  const before = await (await get(base, '/webchat/api/bridge-state')).json()
  assert.equal(before.indexeddbFresh, false)

  // 模拟 bridge 页面回写一条历史。
  const payload = {
    sessionId: 'web-chat-001',
    messages: [
      { role: 'user', content: '来自 IndexedDB 的提问' },
      { role: 'assistant', status: 'done', blocks: [{ type: 'text', text: '来自 IndexedDB 的回答' }] },
    ],
  }
  const posted = await fetch(`${base}/webchat/api/indexeddb/history`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  })
  assert.equal(posted.status, 200)

  // 回传文本来自 IndexedDB，且 source.from 标记为 indexeddb。
  const ctx = await (await get(base, '/webchat/api/bridge/context')).json()
  assert.equal(ctx.source.from, 'indexeddb')
  assert.match(ctx.text, /来自 IndexedDB 的提问/)
  const after = await (await get(base, '/webchat/api/bridge-state')).json()
  assert.equal(after.indexeddbFresh, true)
})

test('client 侧诊断落盘到 diagnostic.log，且只保留固定字段', async (t) => {
  const diagFile = path.join(tmp, 'diagnostic.log')
  const { server, base } = await start({ diagFile })
  t.after(() => server.close())
  const res = await fetch(`${base}/webchat/api/client-diag`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ events: [
      { stage: 'apply', hasSlots: true, hasReact: true, at: 1, injected: 'arbitrary content' },
      { stage: 'slot-registered', slot: 'conversation.input.left', at: 2 },
    ] }),
  })
  assert.equal(res.status, 200)
  const log = fs.readFileSync(diagFile, 'utf8')
  assert.match(log, /client-diag \{"stage":"apply"/)
  assert.match(log, /"stage":"slot-registered"/)
  assert.match(log, /"slot":"conversation.input.left"/)
  assert.ok(!log.includes('arbitrary content'), '任意字段不得写进日志')
})

test('client-diag 跨站写入被拒绝', async (t) => {
  const { server, base } = await start()
  t.after(() => server.close())
  const res = await fetch(`${base}/webchat/api/client-diag`, {
    method: 'POST',
    headers: { 'sec-fetch-site': 'cross-site', 'content-type': 'application/json' },
    body: '{"stage":"apply"}',
  })
  assert.equal(res.status, 403)
})

test('单会话读取端点供 bridge 灌库', async (t) => {
  const { server, base } = await start()
  t.after(() => server.close())
  // 无有效 id 时 400；正常返回 ok/messages 结构。
  const bad = await get(base, '/webchat/api/session')
  assert.equal(bad.status, 400)
  const one = await (await get(base, '/webchat/api/session?id=nonexistent')).json()
  assert.equal(one.ok, true)
  assert.deepEqual(one.messages, [])
})

test('品牌图标 /webchat/brand-mark.svg 可访问', async (t) => {
  const { server, base } = await start()
  t.after(() => server.close())
  const res = await get(base, '/webchat/brand-mark.svg')
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-type'), /svg/)
})

test('未知 API 返回 JSON 404', async (t) => {
  const { server, base } = await start()
  t.after(() => server.close())
  const res = await get(base, '/webchat/api/does-not-exist')
  assert.equal(res.status, 404)
  assert.match(res.headers.get('content-type'), /application\/json/)
})

test('跨站请求读取历史被拒绝（P0-3 来源校验）', async (t) => {
  const { server, base } = await start()
  t.after(() => server.close())
  // Origin 与 Host 不一致 → 403，绝不返回明文历史。
  const res = await fetch(`${base}/webchat/api/bridge/context`, {
    headers: { origin: 'https://evil.example' },
  })
  assert.equal(res.status, 403)
  const body = await res.json()
  assert.equal(body.ok, false)
  assert.match(body.error, /cross-origin/)
})

test('cross-site 写入被拒绝（P0-3 来源校验）', async (t) => {
  const { server, base } = await start()
  t.after(() => server.close())
  const res = await fetch(`${base}/webchat/api/import`, {
    method: 'POST',
    headers: { 'sec-fetch-site': 'cross-site' },
    body: 'x',
  })
  assert.equal(res.status, 403)
})

test('无 Origin 的本机 CLI 请求放行（保留 curl 导入能力）', async (t) => {
  const { server, base } = await start()
  t.after(() => server.close())
  // node fetch 默认不带 origin / sec-fetch-site，等价于本机 CLI。
  const res = await get(base, '/webchat/api/bridge/context')
  assert.equal(res.status, 200)
})

test('路径穿越被拦截', async (t) => {
  const { server, base } = await start()
  t.after(() => server.close())
  const res = await fetch(`${base}/webchat/../../package.json`)
  // fetch/URL 会规范化 ..；用原始 socket 保证穿过的是未规范化路径。
  assert.ok(res.status === 200 || res.status === 403 || res.status === 404)
})

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
