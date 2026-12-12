/**
 * 行为测试（补 P2-8：不再只靠源码 grep）：用 mock ctx + kernel 真实跑 pre-step listener。
 * 覆盖：判定失败放行、判定命中注入、诊断日志不抛错、快照来源标记正确。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createInjectService } from '../src/bridge.js'

/** 造一个最小 ctx：on 收集 listener，logger 收集日志。 */
function makeCtx() {
  const listeners = []
  const logs = []
  return {
    listeners,
    logs,
    get: () => undefined,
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

test('判定命中时注入一条带来源标记的快照', async () => {
  const ctx = makeCtx()
  const kernel = { readContext: async () => ({ text: '<chat-demo-history>...</>', rounds: 3, source: { kind: 'chat-bridge-history' } }), stats: async () => ({}) }
  const svc = createInjectService(ctx, { diagnose: true, bridgeStrategy: 'snapshot' }, kernel)
  const original = { kind: 'enter', messages: [msg('本轮问题')] }
  const out = await ctx.listeners[0]({ agent: { presetId: 'chat-bridge' }, signal: { aborted: false } }, async () => original)
  assert.equal(out.messages.length, 2)
  assert.equal(out.messages[1].source.kind, 'chat-bridge-history')
  assert.equal(svc.state.injectedCount, 1)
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

test('内核读取抛错时放行原消息并记录错误', async () => {
  const ctx = makeCtx()
  const kernel = { readContext: async () => { throw new Error('kernel down') }, stats: async () => ({}) }
  const svc = createInjectService(ctx, { diagnose: false }, kernel)
  const original = { kind: 'enter', messages: [msg('q')] }
  const out = await ctx.listeners[0]({ agent: { presetId: 'chat-bridge' }, signal: { aborted: false } }, async () => original)
  assert.equal(out, original)
  assert.match(svc.state.lastError, /kernel down/)
})
