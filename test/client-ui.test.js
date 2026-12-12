/**
 * client.js 行为测试：按 DSH 动态插件真实闭包契约执行，不再只靠源码 grep。
 *
 * evaluator.ts 把 React / host / fetch(trap) / require(trap) 等作为参数注入闭包。
 * 这里 mock 同样的参数：React 可用、require 抛错，验证：
 *   1) 按钮注册在 list 槽 conversation.input.left（左下角），专用 id，inject 含 slots；
 *   2) client.js 不碰 require/fetch（否则动态沙箱直接抛错，v0.1.11 的根因）；
 *   3) 选 ZIP 后经 FileReader → postMessage 把 base64 发给 bridge iframe；
 *   4) bridge 收到回执后 UI 显示成功/失败状态；
 *   5) React 缺失时仍挂载 iframe，数据桥不退化。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'

const CLIENT = fileURLToPath(new URL('../client.js', import.meta.url))
const CODE = fs.readFileSync(CLIENT, 'utf8')
const ZIP = fs.readFileSync(fileURLToPath(new URL('../sample-webchat.zip', import.meta.url)))

/** 极简 React mock：useState / useRef / useEffect / createElement。 */
function makeReact(stateStore, listeners) {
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
    useEffect(fn) { fn(); return () => {} },
    createElement(type, props, ...children) { return { type, props: props || {}, children } },
  }
}

/**
 * 在 mock 浏览器里执行 client.js。
 * 传入 React 闭包符号；require 是 trap（抛错）；fetch 是 trap（抛错）。
 */
function loadClient({ withReact = true } = {}) {
  const frames = []
  const stateStore = {}
  const listeners = {}
  const posted = []
  const react = makeReact(stateStore, listeners)
  const fakeDocument = {
    body: { appendChild(el) { frames.push(el) } },
    createElement(tag) {
      const el = {
        tag,
        style: { cssText: '' },
        setAttribute() {},
        remove() {},
        isConnected: true,
      }
      if (tag === 'iframe') el.contentWindow = {
        postMessage(data, origin) { posted.push({ data, origin }) },
      }
      return el
    },
  }
  let plugin = null
  const fakeWindow = {
    __ModuleLoader__: { load(def) { plugin = def.factory() } },
    addEventListener(name, fn) { listeners[name] = fn },
    removeEventListener(name) { delete listeners[name] },
  }
  const trap = (name) => () => { throw new Error(name + ' is not available in a dynamic client half') }
  // 与 evaluator.ts 的参数顺序一致：React, console, styles, host, harness,
  // setTimeout, setInterval, clearTimeout, clearInterval, fetch, require, process, Buffer
  const run = new Function(
    'window', 'React', 'console', 'styles', 'host', 'harness',
    'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval',
    'fetch', 'require', 'process', 'Buffer', 'document', 'location', 'FileReader',
    CODE,
  )
  class MockFileReader {
    readAsDataURL(file) {
      this.result = 'data:application/zip;base64,' + file.base64
      this.onload && this.onload()
    }
  }
  run(
    fakeWindow,
    withReact ? react : undefined,
    { log() {}, info() {}, warn() {}, error() {} },
    { insert() { return () => {} } },
    { call: async () => ({}) },
    {},
    trap('setTimeout'), trap('setInterval'), trap('clearTimeout'), trap('clearInterval'),
    trap('fetch'), trap('require'), undefined, undefined,
    fakeDocument,
    { origin: 'http://localhost' },
    MockFileReader,
  )
  return { plugin, frames, stateStore, posted, listeners, react }
}

test('client.js 不调用动态沙箱禁用的 require / fetch（v0.1.11 按钮不显示的根因）', () => {
  assert.ok(!/\brequire\s*\(/.test(CODE), 'client.js 不得调用 require')
  assert.ok(!/\bfetch\s*\(/.test(CODE), 'client.js 不得直接调用 fetch')
})

test('按钮注册在左下角 list 槽 conversation.input.left，inject 声明 slots', () => {
  const { plugin } = loadClient()
  assert.deepEqual(plugin.inject, ['slots'], 'inject 是服务门，必须声明 slots 才能拿到 ctx.slots')
  const registrations = []
  const ctx = {
    slots: {
      inject(key, fn) { if (key === 'conversation.input.left') fn() },
      register(opts, component) { registrations.push({ opts, component }) },
    },
  }
  plugin.apply(ctx)
  assert.equal(registrations.length, 1)
  assert.equal(registrations[0].opts.name, 'conversation.input.left')
  assert.equal(registrations[0].opts.id, 'chat-bridge-import', '须用专用 id，不占用 shipped 单元')
})

test('选 ZIP 后经 FileReader → postMessage 把 base64 发给 bridge iframe', async () => {
  const { plugin, react, posted } = loadClient()
  let registered = null
  plugin.apply({
    slots: {
      inject(key, fn) { if (key === 'conversation.input.left') fn() },
      register(opts, component) { registered = { opts, component } },
    },
  })
  react._reset()
  const tree = registered.component()
  // 深度优先找 file input。
  const find = (node, pred) => {
    if (!node) return null
    if (pred(node)) return node
    for (const c of node.children || []) { const hit = find(c, pred); if (hit) return hit }
    return null
  }
  const input = find(tree, (n) => n.type === 'input')
  assert.ok(input, '组件须含 file input')
  assert.equal(input.props.accept, '.zip,application/zip')

  const base64 = ZIP.toString('base64')
  await input.props.onChange({ target: { files: [{ name: 'sample-webchat.zip', base64 }], value: 'x' } })

  assert.equal(posted.length, 1, '须发一条消息给 bridge iframe')
  assert.equal(posted[0].data.type, 'chat-bridge-import')
  assert.equal(posted[0].data.base64, base64, 'ZIP 内容须完整传过去')
  assert.equal(posted[0].origin, 'http://localhost', '限定同源')
})

test('bridge 回执成功后 UI 显示 ✓消息数，失败显示 ! 与原因', async () => {
  const { plugin, react, listeners } = loadClient()
  let registered = null
  plugin.apply({
    slots: {
      inject(key, fn) { if (key === 'conversation.input.left') fn() },
      register(opts, component) { registered = { opts, component } },
    },
  })
  const find = (node, pred) => {
    if (!node) return null
    if (pred(node)) return node
    for (const c of node.children || []) { const hit = find(c, pred); if (hit) return hit }
    return null
  }
  // useEffect 在首次渲染时才注册 message 监听（与真实 React 一致）。
  react._reset()
  registered.component()
  assert.ok(typeof listeners.message === 'function', '须监听 bridge 回执')

  listeners.message({
    origin: 'http://localhost',
    data: { source: 'chat-bridge-kernel', type: 'chat-bridge-import-result', ok: true, sessions: 1, messages: 4 },
  })
  react._reset()
  let status = find(registered.component(), (n) => n.props && n.props.role === 'status')
  assert.equal(String(status.children[0]), '✓4')

  listeners.message({
    origin: 'http://localhost',
    data: { source: 'chat-bridge-kernel', type: 'chat-bridge-import-result', ok: false, error: 'bad zip' },
  })
  react._reset()
  status = find(registered.component(), (n) => n.props && n.props.role === 'status')
  assert.equal(String(status.children[0]), '!')
  assert.match(String(status.props.title), /导入失败：bad zip/)

  // 跨源回执必须忽略。
  listeners.message({
    origin: 'https://evil.example',
    data: { source: 'chat-bridge-kernel', type: 'chat-bridge-import-result', ok: true, messages: 9 },
  })
  react._reset()
  status = find(registered.component(), (n) => n.props && n.props.role === 'status')
  assert.equal(String(status.children[0]), '!', '跨源消息不得改变状态')
})

test('React 缺失时仍挂载 iframe，数据桥不被 UI 拖垮', () => {
  const { plugin, frames } = loadClient({ withReact: false })
  let registered = 0
  plugin.apply({ slots: { inject() {}, register() { registered += 1 } } })
  assert.equal(frames.length, 1, '无 React 时仍须挂载 bridge iframe')
  assert.equal(registered, 0, '无 React 时不注册按钮')
})
