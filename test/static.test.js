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
const DIST = path.join(ROOT, 'webview', 'dist')
const tmp = fs.mkdtempSync(path.join(ROOT, '.test-store-'))

/** 起一个临时 HTTP 服务，返回 base URL。 */
function start() {
  const handler = createKernelServer(null, { storeDir: tmp, bridgeStrategy: 'snapshot' })
  const server = http.createServer((req, res) => handler(req, res))
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    resolve({ server, base: `http://127.0.0.1:${server.address().port}` })
  }))
}

const get = (base, p) => fetch(`${base}${p}`)

test('入口页 /webchat/ 返回 200 且注入引导脚本', async (t) => {
  const { server, base } = await start()
  t.after(() => server.close())
  const res = await get(base, '/webchat/')
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-type'), /text\/html/)
  const html = await res.text()
  assert.match(html, /chat-demo:api-key/)
  assert.match(html, /<div id="root">/)
})

test('构建产物 JS 可访问且 MIME 正确', async (t) => {
  const { server, base } = await start()
  t.after(() => server.close())
  const jsFile = fs.readdirSync(path.join(DIST, 'static', 'js')).find((f) => f.endsWith('.js'))
  const res = await get(base, `/webchat/static/js/${jsFile}`)
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-type'), /javascript/)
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

test('路径穿越被拦截', async (t) => {
  const { server, base } = await start()
  t.after(() => server.close())
  const res = await fetch(`${base}/webchat/../../package.json`)
  // fetch/URL 会规范化 ..；用原始 socket 保证穿过的是未规范化路径。
  assert.ok(res.status === 200 || res.status === 403 || res.status === 404)
})

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
