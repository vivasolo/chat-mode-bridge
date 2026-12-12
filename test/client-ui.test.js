/**
 * client.js 行为测试：按 DSH「静态 client 模块」真实契约执行，不再只靠源码 grep。
 *
 * 契约来源：apps/web/tests/fixtures/plugins/fixture-input-extension/client.js
 *   window.__ModuleLoader__.load({ id, factory(require) { const React = require('react');
 *     return { inject: ['slots'], apply(ctx) { ctx.slots.inject(...) } } } })
 * 本测试用 new Function 注入 window/document/location/FileReader/fetch 全局，
 * 只把 require 作为 factory 参数传入——若 client.js 误用全局 require 或裸 React
 * （v0.1.12 的 bug），这里会直接抛错。
 *
 * 验证：
 *   1) 官方契约：factory(require) + require('react') + inject ['slots']；
 *   2) 按钮注册在左下角 list 槽 conversation.input.left，专用 id；
 *   3) 选 ZIP 后经 FileReader → postMessage 把 base64 发给 bridge iframe；
 *   4) bridge 回执后 UI 显示成功/失败状态，跨源回执忽略；
 *   5) React 缺失时仍挂载 iframe，数据桥不退化；
 *   6) client 侧诊断走 fetch 落盘，fetch 不可用时退回 iframe 通道。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const CLIENT = fileURLToPath(new URL('../client.js', import.meta.url))
const CODE = fs.readFileSync(CLIENT, 'utf8')
const ZIP = fs.readFileSync(fileURLToPath(new URL('../sample-webchat.zip', import.meta.url)))

/** 极简 React mock：useState / useRef / useEffect / createElement。 */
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
    useEffect(fn) { fn(); return () => {} },
    createElement(type, props, ...children) { return { type, props: props || {}, children } },
  }
}

/** 在 mock 浏览器里执行 client.js（静态 client 模块契约）。 */
function loadClient({ withReact = true, withFetch = true } = {}) {
  const frames = []
  const stateStore = {}
  const listeners = {}
  const posted = []
  const diags = []
  const react = makeReact(stateStore)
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
    __ModuleLoader__: {
      load(def) {
        const injectedRequire = (spec) => {
          if (spec === 'react') {
            if (!withReact) throw new Error('react unavailable')
            return react
          }
          throw new Error('unexpected require: ' + spec)
        }
        plugin = def.factory(injectedRequire)
      },
    },
    addEventListener(name, fn) { listeners[name] = fn },
    removeEventListener(name) { delete listeners[name] },
  }
  const mockFetch = withFetch
    ? (url, init) => {
      if (String(url).includes('/webchat/api/client-diag')) diags.push(JSON.parse(init.body))
      return Promise.resolve({ ok: true })
    }
    : () => { throw new Error('fetch unavailable') }
  class MockFileReader {
    readAsDataURL(file) {
      this.result = 'data:application/zip;base64,' + file.base64
      this.onload && this.onload()
    }
  }
  const run = new Function('window', 'document', 'location', 'FileReader', 'fetch', CODE)
  run(
    fakeWindow,
    fakeDocument,
    { origin: 'http://localhost' },
    MockFileReader,
    mockFetch,
  )
  return { plugin, frames, stateStore, posted, listeners, react, diags }
}

/** 深度优先找渲染树节点。 */
const find = (node, pred) => {
  if (!node) return null
  if (pred(node)) return node
  for (const c of node.children || []) { const hit = find(c, pred); if (hit) return hit }
  return null
}

/** 标准 ctx.slots mock，记录注册项。 */
function slotsCtx(registrations) {
  return {
    slots: {
      inject(key, fn) { if (key === 'conversation.input.left') fn() },
      register(opts, component) { registrations.push({ opts, component }) },
    },
  }
}

test('按静态 client 模块契约加载：factory(require) + require(react) + inject slots', () => {
  const { plugin, frames, diags } = loadClient()
  assert.ok(plugin, '须向 __ModuleLoader__ 注册插件')
  assert.deepEqual(plugin.inject, ['slots'], 'inject 是服务门，必须声明 slots')
  assert.equal(typeof plugin.apply, 'function')
  assert.equal(frames.length, 0, 'factory 阶段尚未挂载 iframe，apply 才挂')
  assert.deepEqual(diags.map((d) => d.stage), ['factory', 'react'])
  assert.equal(diags[0].hasRequire, true)
  assert.equal(diags[1].ok, true, 'require(react) 须成功')
})

test('按钮注册在左下角 list 槽 conversation.input.left，专用 id', () => {
  const { plugin, diags } = loadClient()
  const registrations = []
  plugin.apply(slotsCtx(registrations))
  assert.equal(registrations.length, 1)
  assert.equal(registrations[0].opts.name, 'conversation.input.left')
  assert.equal(registrations[0].opts.id, 'chat-bridge-import', '须用专用 id，不占用 shipped 单元')
  assert.equal(typeof registrations[0].component, 'function')
  assert.ok(diags.some((d) => d.stage === 'apply' && d.hasSlots === true && d.hasReact === true))
  assert.ok(diags.some((d) => d.stage === 'slot-registered'))
})

test('选 ZIP 后经 FileReader → postMessage 把 base64 发给 bridge iframe', async () => {
  const { plugin, react, posted, diags } = loadClient()
  const registrations = []
  plugin.apply(slotsCtx(registrations))
  react._reset()
  const tree = registrations[0].component()
  const input = find(tree, (n) => n.type === 'input')
  assert.ok(input, '组件须含 file input')
  assert.equal(input.props.accept, '.zip,application/zip')

  const base64 = ZIP.toString('base64')
  await input.props.onChange({ target: { files: [{ name: 'sample-webchat.zip', base64 }], value: 'x' } })

  const messages = posted.filter((p) => p.data.type === 'chat-bridge-import')
  assert.equal(messages.length, 1, '须发一条导入消息给 bridge iframe')
  assert.equal(messages[0].data.base64, base64, 'ZIP 内容须完整传过去')
  assert.equal(messages[0].origin, 'http://localhost', '限定同源')
  assert.ok(diags.some((d) => d.stage === 'upload-start'))
  assert.ok(diags.some((d) => d.stage === 'upload-sent'))
})

test('bridge 回执成功后 UI 显示 ✓消息数并预填引导语，失败显示 ! 与原因', () => {
  const { plugin, react, listeners, diags } = loadClient()
  const registrations = []
  const inserts = []
  const inputActions = {
    captureInsertion() { return { start: 0, end: 0, draftRev: 7 } },
    insertText(text, span) { inserts.push({ text, span }); return true },
  }
  const props = { inputActions }
  plugin.apply(slotsCtx(registrations))
  // useEffect 在首次渲染时才注册 message 监听（与真实 React 一致）。
  react._reset()
  registrations[0].component(props)
  assert.ok(typeof listeners.message === 'function', '须监听 bridge 回执')

  listeners.message({
    origin: 'http://localhost',
    data: { source: 'chat-bridge-kernel', type: 'chat-bridge-import-result', ok: true, sessions: 1, messages: 4 },
  })
  assert.equal(inserts.length, 1, '导入成功后须预填一次')
  assert.equal(inserts[0].text, '继续', '引导语短且可删改')
  assert.equal(inserts[0].span.draftRev, 7, '须带 revision-guarded span')
  assert.ok(diags.some((d) => d.stage === 'prefill' && d.ok === true))
  react._reset()
  let tree = registrations[0].component(props)
  let status = find(tree, (n) => n.props && n.props.role === 'status')
  assert.equal(String(status.children[0]), '✓4')
  assert.match(String(tree.props.title), /下一轮生效/, '提示须说明何时生效')

  listeners.message({
    origin: 'http://localhost',
    data: { source: 'chat-bridge-kernel', type: 'chat-bridge-import-result', ok: false, error: 'bad zip' },
  })
  react._reset()
  tree = registrations[0].component(props)
  status = find(tree, (n) => n.props && n.props.role === 'status')
  assert.equal(String(status.children[0]), '!')
  assert.match(String(status.props.title), /导入失败：bad zip/)
  assert.equal(inserts.length, 1, '失败回执不得预填')

  // 跨源回执必须忽略。
  listeners.message({
    origin: 'https://evil.example',
    data: { source: 'chat-bridge-kernel', type: 'chat-bridge-import-result', ok: true, messages: 9 },
  })
  react._reset()
  status = find(registrations[0].component(props), (n) => n.props && n.props.role === 'status')
  assert.equal(String(status.children[0]), '!', '跨源消息不得改变状态')
  assert.ok(diags.filter((d) => d.stage === 'import-result').length === 2, '只记两条合法回执')
})

test('inputActions 缺失或 insertText 拒绝时，导入结果仍正确且不崩', () => {
  for (const props of [
    {},
    { inputActions: { captureInsertion: () => ({ start: 0, end: 0, draftRev: 1 }), insertText: () => false } },
    { inputActions: { captureInsertion() { throw new Error('editor locked') } } },
  ]) {
    const { plugin, react, listeners, diags } = loadClient()
    const registrations = []
    plugin.apply(slotsCtx(registrations))
    react._reset()
    registrations[0].component(props)
    listeners.message({
      origin: 'http://localhost',
      data: { source: 'chat-bridge-kernel', type: 'chat-bridge-import-result', ok: true, sessions: 1, messages: 264 },
    })
    react._reset()
    const tree = registrations[0].component(props)
    const status = find(tree, (n) => n.props && n.props.role === 'status')
    assert.equal(String(status.children[0]), '✓264')
    assert.match(String(tree.props.title), /下一轮生效/)
    assert.ok(diags.some((d) => d.stage === 'prefill' && d.ok === false))
  }
})

test('React 缺失时仍挂载 iframe，数据桥不被 UI 拖垮', () => {
  const { plugin, frames, diags } = loadClient({ withReact: false })
  let registered = 0
  plugin.apply({ slots: { inject() {}, register() { registered += 1 } } })
  assert.equal(frames.length, 1, '无 React 时仍须挂载 bridge iframe')
  assert.equal(registered, 0, '无 React 时不注册按钮')
  assert.ok(diags.some((d) => d.stage === 'react' && d.ok === false))
  assert.ok(diags.some((d) => d.stage === 'slot-skipped'))
})

test('fetch 不可用时诊断退回 iframe 通道，iframe onload 后冲刷', () => {
  const { plugin, frames, posted } = loadClient({ withFetch: false })
  plugin.apply({ slots: { inject() {}, register() {} } })
  assert.equal(frames.length, 1)
  assert.equal(posted.length, 0, 'iframe 未 ready 前不得发消息')
  frames[0].onload()
  const diagMessages = posted.filter((p) => p.data.type === 'chat-bridge-client-diag')
  assert.equal(diagMessages.length, 1)
  assert.ok(diagMessages[0].data.events.length >= 4, 'factory/react/apply/slot 事件须全部冲刷')
  assert.equal(diagMessages[0].origin, 'http://localhost')
})
