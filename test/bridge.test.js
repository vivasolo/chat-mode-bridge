/**
 * 行为测试（补 P2-8：不再只靠源码 grep）：用 mock ctx + kernel 真实跑 pre-step listener。
 * 覆盖：判定失败放行、判定命中注入、诊断日志不抛错、快照来源标记正确。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createInjectService } from '../src/bridge.js'

/** 造一个最小 ctx：on 收集 listener，logger 收集日志。可注入 agentPresets 模拟注册表。 */
function makeCtx(agentPresets) {
  const listeners = []
  const logs = []
  return {
    listeners,
    logs,
    get: (name) => (name === 'agentPresets' ? agentPresets : undefined),
    logger: { info: (m) => logs.push(m), warn: () => {} },
    on(name, fn) {
      if (name === 'agent/pre-step') listeners.push(fn)
    },
  }
}

const msg = (text, kind) => ({
  role: 'user',
  content: [{ type: 'text', text }],
  ...(kind ? { source: { kind } } : {}),
})

test('判定失败（非 chat-bridge agent）放行原消息，零注入', async () => {
  const ctx = makeCtx()
  const kernel = { readContext: async () => ({ text: 'history', rounds: 2 }), stats: async () => ({}) }
  const svc = createInjectService(ctx, { diagnose: true }, kernel)
  const original = { kind: 'enter', messages: [msg('本轮问题')] }
  const next = async () => original
  const out = await ctx.listeners[0]({ agent: { presetId: 'default' }, signal: { aborted: false } }, next)
  assert.equal(out, original, '未命中应原样返回同一对象')
  assert.equal(svc.state.injectedCount, 0)
})

test('判定命中时注入一条带来源标记的快照，且插到本轮用户消息之前', async () => {
  const ctx = makeCtx()
  const kernel = { readContext: async () => ({ text: '<chat-demo-history>...</>', rounds: 3, source: { kind: 'chat-bridge-history' } }), stats: async () => ({}) }
  const svc = createInjectService(ctx, { diagnose: true, bridgeStrategy: 'snapshot' }, kernel)
  const original = { kind: 'enter', messages: [msg('本轮问题', 'user')] }
  const out = await ctx.listeners[0]({ agent: { presetId: 'chat-bridge' }, signal: { aborted: false } }, async () => original)
  assert.equal(out.messages.length, 2)
  assert.equal(out.messages[0].source.kind, 'chat-bridge-history', '历史须在本轮用户消息之前')
  assert.equal(out.messages[1].source.kind, 'user')
  assert.equal(svc.state.injectedCount, 1)
})

test('P1-4 真机三条顺序：快照插到 user 之前，不打扰 meow-memory 与 runtime-context', async () => {
  const ctx = makeCtx({ presetForSession: () => 'chat-bridge' })
  const kernel = { readContext: async () => ({ text: '<history>', rounds: 2 }), stats: async () => ({}) }
  createInjectService(ctx, { diagnose: true }, kernel)
  // 复刻 v0.1.7 diagnostic.log 15:16:46 的真机形状
  const original = {
    kind: 'enter',
    messages: [
      msg('===== 长期记忆 =====', 'plugin:meow-memory'),
      msg('希望你一切都好', 'user'),
      msg('<system-reminder>', 'runtime-context'),
    ],
  }
  const out = await ctx.listeners[0]({ agent: {}, signal: { aborted: false } }, async () => original)
  const kinds = out.messages.map((m) => m.source?.kind)
  assert.deepEqual(kinds, ['plugin:meow-memory', 'chat-bridge-history', 'user', 'runtime-context'],
    '快照须紧邻本轮用户输入之前，且 meow-memory/runtime-context 相对顺序不变')
  assert.match(ctx.logs.join('\n'), /"kind":"user"[^}]*"text":"希望你一切都好"/, 'messages-before 须如实记录真机顺序')
})

test('P0-2 真机场景：agent 四个字段全 null，官方 API presetForSession 返回字符串时命中注入', async () => {
  // 复刻 v0.1.6 diagnostic.log 15:08:52 的真机形状：
  // preset.id / presetId / config.preset / meta.agentPreset 全 null，
  // 只有 ctx.get('agentPresets').presetForSession(session) === 'chat-bridge'。
  const ctx = makeCtx({ presetForSession: () => 'chat-bridge' })
  const kernel = { readContext: async () => ({ text: '<history>', rounds: 2 }), stats: async () => ({}) }
  const svc = createInjectService(ctx, { diagnose: true }, kernel)
  const agent = { session: {}, preset: {}, config: {}, meta: {} }
  const original = { kind: 'enter', messages: [msg('本轮问题', 'user')] }
  const out = await ctx.listeners[0]({ agent, signal: { aborted: false } }, async () => original)
  assert.equal(out.messages.length, 2, '官方 API 命中必须注入，不能因 agent 字段全 null 而放行')
  assert.equal(out.messages[0].source.kind, 'chat-bridge-history')
  assert.equal(svc.state.injectedCount, 1)
  assert.match(ctx.logs.join('\n'), /"judgedHit":true/, '诊断须记录命中')
})

test('官方 API 返回对象 {id} 时同样命中', async () => {
  const ctx = makeCtx({ presetForSession: () => ({ id: 'chat-bridge' }) })
  const kernel = { readContext: async () => ({ text: 'h', rounds: 1 }), stats: async () => ({}) }
  const svc = createInjectService(ctx, { diagnose: false }, kernel)
  const out = await ctx.listeners[0]({ agent: {}, signal: { aborted: false } }, async () => ({ kind: 'enter', messages: [msg('q')] }))
  assert.equal(svc.state.injectedCount, 1)
  assert.equal(out.messages.length, 2)
})

test('官方 API 存在但返回别的 preset 时不注入（即使 agent 兜底字段是 chat-bridge）', async () => {
  const ctx = makeCtx({ presetForSession: () => 'default' })
  const kernel = { readContext: async () => ({ text: 'h', rounds: 1 }), stats: async () => ({}) }
  const svc = createInjectService(ctx, { diagnose: false }, kernel)
  const out = await ctx.listeners[0]({ agent: { presetId: 'chat-bridge' }, signal: { aborted: false } }, async () => ({ kind: 'enter', messages: [msg('q')] }))
  assert.equal(svc.state.injectedCount, 0, '官方 API 已明确是别的模式，不能被兜底字段误判')
  assert.equal(out.messages.length, 1)
})

test('diagnose=false 时完全不打诊断日志', async () => {
  const ctx = makeCtx()
  const kernel = { readContext: async () => ({ text: 'h', rounds: 1 }), stats: async () => ({}) }
  createInjectService(ctx, { diagnose: false }, kernel)
  await ctx.listeners[0]({ agent: { presetId: 'chat-bridge' }, signal: { aborted: false } }, async () => ({ kind: 'enter', messages: [msg('q')] }))
  assert.equal(ctx.logs.length, 0)
})

test('diagnose=true 时打印 agent 字段与 messages 顺序（真机探针）', async () => {
  const ctx = makeCtx()
  const kernel = { readContext: async () => ({ text: 'h', rounds: 1 }), stats: async () => ({}) }
  createInjectService(ctx, { diagnose: true }, kernel)
  await ctx.listeners[0](
    {
      agent: { presetId: 'chat-bridge', meta: { agentPreset: 'chat-bridge' } },
      signal: { aborted: false },
    },
    async () => ({ kind: 'enter', messages: [msg('q')] }),
  )
  const joined = ctx.logs.join('\n')
  assert.match(joined, /agent-preset-fields/)
  assert.match(joined, /meta\.agentPreset/)
  assert.match(joined, /messages-before/)
  assert.match(joined, /inject/)
})

test('inject 日志如实记录回传来源：indexeddb 回写 / disk 兜底', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-source-'))
  const file = path.join(dir, 'diagnostic.log')
  for (const from of ['indexeddb', 'disk']) {
    const ctx = makeCtx()
    const kernel = {
      readContext: async () => ({ text: 'h', rounds: 2, source: { kind: 'chat-bridge-history', from } }),
      stats: async () => ({}),
    }
    createInjectService(ctx, { diagnose: true, diagFile: file }, kernel)
    await ctx.listeners[0](
      { agent: { presetId: 'chat-bridge' }, signal: { aborted: false } },
      async () => ({ kind: 'enter', messages: [msg('q', 'user')] }),
    )
  }
  const lines = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/).filter((l) => l.includes(' inject '))
  assert.equal(lines.length, 2, '两轮各一条 inject')
  assert.match(lines[0], /"source":"indexeddb"/, '第一轮须记录 IndexedDB 回写源')
  assert.match(lines[1], /"source":"disk"/, '第二轮须记录磁盘兜底源')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('v0.2.0：命中模式从 cwd + 本轮用户输入查记忆库，注入来源标为 memory', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-recall-'))
  const file = path.join(dir, 'diagnostic.log')
  const ctx = makeCtx()
  const calls = []
  const kernel = {
    recallContext: async (args) => { calls.push(args); return { text: '<history>', rounds: 2, source: { kind: 'chat-bridge-history', from: 'memory', workspace: 'fox-turns' } } },
    readContext: async () => { throw new Error('不应走兜底') },
    stats: async () => ({}),
  }
  const svc = createInjectService(ctx, { diagnose: true, diagFile: file }, kernel)
  const original = { kind: 'enter', messages: [msg('小狐狸你好', 'user')] }
  const out = await ctx.listeners[0](
    { agent: { presetId: 'chat-bridge', session: { header: { cwd: 'G:\\DSH_Workspace\\小狐狸' } } }, signal: { aborted: false } },
    async () => original,
  )
  assert.equal(calls.length, 1)
  assert.equal(calls[0].query, '小狐狸你好', '本轮用户输入须作为查询词')
  assert.match(calls[0].cwd, /小狐狸/)
  assert.equal(out.messages.length, 2)
  assert.equal(out.messages[0].source.kind, 'chat-bridge-history')
  assert.equal(svc.state.injectedCount, 1)
  const lines = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/)
  const inj = lines.find((l) => l.includes(' inject '))
  assert.match(inj, /"source":"memory"/, '诊断须记录命中来源')
  assert.match(inj, /"workspace":"fox-turns"/, '诊断须记录工作区库')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('v0.2.0：query 只取原生用户消息，跳过插件注入与历史快照', async () => {
  let captured = ''
  const kernel = {
    recallContext: async ({ query }) => { captured = query; return null },
    readContext: async () => null,
    stats: async () => ({}),
  }
  const ctx = makeCtx()
  createInjectService(ctx, { diagnose: false }, kernel)
  await ctx.listeners[0](
    {
      agent: { presetId: 'chat-bridge', session: { header: { cwd: 'G:/x' } } },
      signal: { aborted: false },
    },
    async () => ({
      kind: 'enter',
      messages: [
        msg('旧历史文本', 'chat-bridge-history'),
        msg('插件注入', 'plugin:meow-memory'),
        msg('本轮真正的问题', 'user'),
        msg('<system-reminder>', 'runtime-context'),
      ],
    }),
  )
  assert.equal(captured, '本轮真正的问题')
})

test('v0.2.0：记忆库未命中时回退旧回传链（ZIP 导入历史不丢）', async () => {
  const ctx = makeCtx()
  let fallback = 0
  const kernel = {
    recallContext: async () => null,
    readContext: async () => { fallback += 1; return { text: '<zip>', rounds: 1, source: { from: 'disk' } } },
    stats: async () => ({}),
  }
  createInjectService(ctx, { diagnose: false }, kernel)
  const out = await ctx.listeners[0](
    { agent: { presetId: 'chat-bridge', session: { header: { cwd: 'G:/x' } } }, signal: { aborted: false } },
    async () => ({ kind: 'enter', messages: [msg('问题', 'user')] }),
  )
  assert.equal(fallback, 1, '未命中须回退旧链')
  assert.equal(out.messages.length, 2)
  assert.match(out.messages[0].content[0].text, /zip/)
})

test('v0.2.0：无 cwd 时不调记忆库，直接走兜底', async () => {
  let recalled = false
  const kernel = {
    recallContext: async () => { recalled = true; return null },
    readContext: async () => ({ text: 'h', rounds: 1 }),
    stats: async () => ({}),
  }
  const ctx = makeCtx()
  createInjectService(ctx, { diagnose: false }, kernel)
  await ctx.listeners[0](
    { agent: { presetId: 'chat-bridge', session: {} }, signal: { aborted: false } },
    async () => ({ kind: 'enter', messages: [msg('q', 'user')] }),
  )
  assert.equal(recalled, false, 'cwd 缺失不得猜工作区查库')
})

test('内核读取抛错时放行原消息并记录错误', async () => {
  const ctx = makeCtx()
  const kernel = { readContext: async () => { throw new Error('kernel down') }, stats: async () => ({}) }
  const svc = createInjectService(ctx, { diagnose: false }, kernel)
  const original = { kind: 'enter', messages: [msg('q')] }
  const out = await ctx.listeners[0]({ agent: { presetId: 'chat-bridge' }, signal: { aborted: false } }, async () => original)
  assert.equal(out, original)
  assert.match(svc.state.lastError, /kernel down/)
})

test('诊断落盘：写 service-ready 横幅 + 全量 pre-step 字段，不受 console budget 截断', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-diag-'))
  const file = path.join(dir, 'nested', 'diagnostic.log')
  const ctx = makeCtx()
  const kernel = { readContext: async () => ({ text: 'h', rounds: 1 }), stats: async () => ({}) }
  createInjectService(ctx, { diagnose: true, diagFile: file, version: '0.1.6' }, kernel)
  // 跑 12 轮，超过 console 的 8 条预算，验证文件仍全量写入。
  for (let i = 0; i < 12; i += 1) {
    await ctx.listeners[0](
      { agent: { presetId: 'chat-bridge', meta: { agentPreset: 'chat-bridge' } }, signal: { aborted: false } },
      async () => ({ kind: 'enter', messages: [msg('q')] }),
    )
  }
  const text = fs.readFileSync(file, 'utf8')
  const lines = text.trim().split(/\r?\n/)
  assert.match(lines[0], /service-ready/, '首行须为启动横幅，证明 listener 注册成功')
  assert.match(lines[0], /0\.1\.6/)
  assert.ok(lines.filter((l) => l.includes('agent-preset-fields')).length === 12, '12 轮字段须全量落盘，不受 8 条预算截断')
  assert.match(text, /meta\.agentPreset/)
  assert.ok(ctx.logs.length <= 9, 'console 仍受预算限制（含横幅共 8~9 条）')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('diagnose=false 时不写诊断文件', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-diag-'))
  const file = path.join(dir, 'diagnostic.log')
  const ctx = makeCtx()
  const kernel = { readContext: async () => null, stats: async () => ({}) }
  createInjectService(ctx, { diagnose: false, diagFile: file }, kernel)
  await ctx.listeners[0]({ agent: { presetId: 'x' }, signal: { aborted: false } }, async () => ({ kind: 'enter', messages: [msg('q')] }))
  assert.equal(fs.existsSync(file), false, '关闭诊断时不产生文件')
  fs.rmSync(dir, { recursive: true, force: true })
})
