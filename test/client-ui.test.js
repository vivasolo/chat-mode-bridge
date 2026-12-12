/**
 * client.js 行为测试：mock 浏览器环境真跑上传链路，不再只靠源码 grep。
 *
 * 做法：把 client.js 当普通脚本执行，喂进 mock window / require / document / fetch，
 * 拿到 ModuleLoader 注册的 plugin 定义；用假 ctx 触发 apply，从 slot 注册里取出
 * ImportButton 组件，渲染后模拟文件选择事件，把真实 sample-webchat.zip 发到临时
 * HTTP 服务端，验证：
 *   1) 按钮注册在 list 型槽 conversation.input.right，且用专用 id（不遮蔽别人）；
 *   2) 选择 ZIP 后确实 POST 到 /webchat/api/import 并写入历史库；
 *   3) UI 显示成功状态；失败时显示错误状态且不抛异常。
 * 同时验证 React/primitives 不可用时仍挂载 iframe（核心数据桥不被 UI 拖垮）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createKernelServer } from '../src/kernel-server.js'

const CODE = fs.readFileSync(fileURLToPath(new URL('../client.js', import.meta.url)), 'utf8')
const ZIP = fs.readFileSync(fileURLToPath(new URL('../sample-webchat.zip', import.meta.url)))

/** 极简 React mock：够跑 useState / useRef / createElement，不做真实渲染。 */
function makeReact(stateStore) {
  let cursor = 0
  return {
    _reset() { cursor = 0 },
    useState(initial) {
      const i = cursor++
      if (!(i in stateStore)) stateStore[i] = initial
      return [stateStore[i], (v) => { stateStore[i] = typeof v === 'function' ? v(stateStore[i]) : v }]
    },
    useRef(initial) {
      const i = cursor++
      if (!(i in stateStore)) stateStore[i] = { current: initial }
      return stateStore[i]
    },
    createElement(type, props, ...children) {
      return { type, props: props || {}, children }
    },
  }
}

/** 在 mock 浏览器里执行 client.js，返回 { plugin, frames, stateStore }。 */
function loadClient({ withUI = true, fetchImpl = global.fetch } = {}) {
  const frames = []
  const stateStore = {}
  const react = makeReact(stateStore)
  const fakeDocument = {
    body: {
      appendChild(el) { frames.push(el) },
    },
    createElement() {
      return {
        style: { cssText: '' },
        setAttribute() {},
        remove() {},
        isConnected: true,
      }
    },
  }
  let plugin = null
  const fakeWindow = {
    __ModuleLoader__: {
      load(def) { plugin = def.factory(withUI ? fakeRequire : () => { throw new Error('no deps') }) },
    },
  }
  function fakeRequire(name) {
    if (name === 'react') return react
    if (name === '@deepseek-ai/dsh-client-ui-primitives') {
      return { Button: 'Button', IconUploadOutlineRegular: 'IconUploadOutlineRegular' }
    }
    throw new Error('unknown module: ' + name)
  }
  const run = new Function('window', 'require', 'document', 'fetch', CODE)
  run(fakeWindow, fakeRequire, fakeDocument, fetchImpl)
  return { plugin, frames, stateStore, react }
}

/** 起临时内核 HTTP 服务。 */
function startServer(storeDir) {
  const handler = createKernelServer(null, { storeDir, bridgeStrategy: 'snapshot' })
  const server = http.createServer((req, res) => handler(req, res))
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    resolve({ server, base: `http://127.0.0.1:${server.address().port}` })
  }))
}

/** 深度优先找虚拟节点。 */
function find(node, pred) {
  if (!node) return null
  if (pred(node)) return node
  for (const child of node.children || []) {
    const hit = find(child, pred)
    if (hit) return hit
  }
  return null
}

test('client.js 把导入按钮注册到 list 槽 conversation.input.right（专用 id，不遮蔽单槽）', () => {
  const { plugin } = loadClient()
  const registrations = []
  const ctx = {
    slots: {
      inject(key, fn) { if (key === 'conversation.input.right') fn() },
      register(opts, component) { registrations.push({ opts, component }) },
    },
  }
  plugin.apply(ctx)
  assert.equal(registrations.length, 1)
  assert.equal(registrations[0].opts.name, 'conversation.input.right')
  assert.equal(registrations[0].opts.id, 'chat-bridge-import', '须用专用 id，避免占用 shipped 单元')
})

test('选 ZIP 后经按钮 POST 到 /webchat/api/import 并真正写入历史库', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-client-ui-'))
  const { server, base } = await startServer(tmp)
  t.after(() => { server.close(); fs.rmSync(tmp, { recursive: true, force: true }) })

  const realFetch = global.fetch
  const { plugin, react } = loadClient({ fetchImpl: (url, opts) => realFetch(base + url, opts) })
  let registered = null
  plugin.apply({
    slots: {
      inject(key, fn) { if (key === 'conversation.input.right') fn() },
      register(opts, component) { registered = { opts, component } },
    },
  })
  assert.ok(registered, '按钮须注册成功')

  // 渲染一次，取出隐藏 file input 的 onChange。
  react._reset()
  const tree = registered.component()
  const input = find(tree, (n) => n.type === 'input')
  assert.ok(input, '组件须含 file input')
  assert.equal(input.props.accept, '.zip,application/zip')

  const ab = ZIP.buffer.slice(ZIP.byteOffset, ZIP.byteOffset + ZIP.byteLength)
  await input.props.onChange({
    target: { files: [{ name: 'sample-webchat.zip', arrayBuffer: async () => ab }], value: 'x' },
  })

  // 服务端历史库确实多了会话（上传链路真跑通，不是只看代码里有 fetch）。
  const sessions = await (await realFetch(base + '/webchat/api/sessions')).json()
  assert.ok(Array.isArray(sessions.sessions) && sessions.sessions.length > 0, '导入后历史库须有会话')

  // 再渲染一次，UI 显示成功状态。
  react._reset()
  const tree2 = registered.component()
  const status = find(tree2, (n) => n.props && n.props.role === 'status')
  assert.ok(status, '成功时须显示状态')
  assert.match(String(status.children[0]), /^✓\d+$/, '状态须显示已导入消息数')
})

test('导入失败时 UI 显示错误，不抛异常', async () => {
  const { plugin, react } = loadClient({
    fetchImpl: async () => ({ ok: false, status: 400, json: async () => ({ ok: false, error: 'bad zip' }) }),
  })
  let registered = null
  plugin.apply({
    slots: {
      inject(key, fn) { if (key === 'conversation.input.right') fn() },
      register(opts, component) { registered = { opts, component } },
    },
  })
  react._reset()
  const input = find(registered.component(), (n) => n.type === 'input')
  await input.props.onChange({
    target: { files: [{ name: 'bad.zip', arrayBuffer: async () => new ArrayBuffer(4) }], value: 'x' },
  })
  react._reset()
  const status = find(registered.component(), (n) => n.props && n.props.role === 'status')
  assert.ok(status)
  assert.equal(String(status.children[0]), '!')
  assert.match(String(status.props.title), /导入失败：bad zip/)
})

test('React / primitives 不可用时仍挂载 iframe，数据桥不被 UI 拖垮', () => {
  const { plugin, frames } = loadClient({ withUI: false })
  let registered = 0
  plugin.apply({
    slots: {
      inject() {},
      register() { registered += 1 },
    },
  })
  assert.equal(frames.length, 1, '无 UI 依赖时仍须挂载 bridge iframe')
  assert.equal(registered, 0, '无 UI 依赖时不注册按钮')
})
