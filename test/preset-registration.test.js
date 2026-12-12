/**
 * preset 注册的「行为测试」：用 mock registry 驱动真正的 apply()，
 * 验证 broken 自检 + 逐级降级 —— 不是源码 grep。
 * 回归：v0.1.0~v0.1.3 模式不出现的根因是 register() 对 mount 失败不抛错、
 * 只写 record.broken，而 UI 过滤 broken；我们过去从没查过 resolve()。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../index.js'

/** 造一个内存版 agentPresets：register 按 brokenAt 判定写入 broken，resolve 读回。 */
function makeRegistry({ brokenAt = -1, list = [], throwAt = -1 } = {}) {
  const records = new Map()
  let registerCount = 0
  const reg = {
    async list() { return list },
    async register(def) {
      const n = registerCount++
      if (n === throwAt) throw new Error('unexpected mount crash')
      records.set(def.id, { ...def, broken: n === brokenAt ? `mock mount error @ tier ${n}` : undefined })
      let released = false
      return async () => {
        if (released) return
        released = true
        const cur = records.get(def.id)
        // 只有仍是本记录才删，模拟 dispose 语义
        if (cur && cur.plugins === def.plugins) records.delete(def.id)
      }
    },
    async resolve(id) {
      const rec = records.get(id)
      if (!rec) throw new Error('not found')
      return { id, broken: rec.broken }
    },
    get count() { return registerCount },
    get records() { return records },
  }
  return reg
}

/** 造一个最小 ctx：webServer.register 记录调用，agentPresets 由 registry 注入。 */
function makeCtx(reg, logs) {
  const effects = []
  return {
    agentPresets: reg,
    webServer: { register: (r) => { logs.push(`web:${r.path}`); return () => {} } },
    logger: {
      info: (m) => logs.push(`info:${m}`),
      warn: (m) => logs.push(`warn:${m}`),
    },
    provide: (name) => { logs.push(`provide:${name}`) },
    on: () => {},
    get: (name) => (name === 'agentPresets' ? reg : undefined),
    effect: (fn) => { effects.push(fn) },
    disposeEffects: async () => { for (const fn of effects.reverse()) await fn() },
  }
}

/** 等微任务队列跑完注册链。 */
const settle = () => new Promise((r) => setTimeout(r, 20))

test('完整组成可用：只注册一次，resolve 无 broken，不降级', async () => {
  const reg = makeRegistry({ brokenAt: -1 })
  const logs = []
  const ctx = makeCtx(reg, logs)
  apply(ctx, {})
  await settle()
  assert.equal(reg.count, 1, '第一级成功就不应再注册')
  assert.ok(logs.some((l) => l.startsWith('info:') && l.includes('已注册预设') && l.includes('4 行')))
  assert.ok(!logs.some((l) => l.startsWith('warn:') && l.includes('降级')), '不应降级')
})

test('完整组成 broken：释放后降级到精简组成', async () => {
  const reg = makeRegistry({ brokenAt: 0 })
  const logs = []
  const ctx = makeCtx(reg, logs)
  apply(ctx, {})
  await settle()
  assert.equal(reg.count, 2, '第一级 broken 后再注册第二级')
  assert.ok(logs.some((l) => l.startsWith('warn:') && l.includes('释放并降级')))
  assert.ok(logs.some((l) => l.startsWith('info:') && l.includes('2 行组成')))
  const rec = reg.records.get('chat-bridge')
  assert.ok(rec, '最终应有可用记录')
  assert.equal(rec.broken, undefined)
})

test('前两级都 broken：降级到空树保底，模式一定出现', async () => {
  const reg = makeRegistry({ brokenAt: -1 })
  // 覆盖 register，让前两级 broken、第三级正常
  const orig = reg.register.bind(reg)
  let n = 0
  reg.register = async (def) => {
    const cur = n++
    const dispose = await orig({ ...def })
    if (cur < 2) {
      reg.records.get(def.id).broken = `mock broken @ ${cur}`
    }
    return dispose
  }
  const logs = []
  const ctx = makeCtx(reg, logs)
  apply(ctx, {})
  await settle()
  assert.equal(reg.count, 3, '前两级 broken，第三级空树兜底')
  assert.ok(logs.some((l) => l.startsWith('info:') && l.includes('0 行组成')), '空树兜底应记为成功')
  const rec = reg.records.get('chat-bridge')
  assert.equal(rec.broken, undefined, '空树无 broken')
})

test('已存在且可用：跳过注册（避免 Duplicate）', async () => {
  const reg = makeRegistry({ list: [{ id: 'chat-bridge', broken: undefined }] })
  const logs = []
  const ctx = makeCtx(reg, logs)
  apply(ctx, {})
  await settle()
  assert.equal(reg.count, 0, '列表里已有就不注册')
})

test('已存在但 broken：记录诊断日志，不重复注册', async () => {
  const reg = makeRegistry({ list: [{ id: 'chat-bridge', broken: 'old mount error' }] })
  const logs = []
  const ctx = makeCtx(reg, logs)
  apply(ctx, {})
  await settle()
  assert.equal(reg.count, 0, '宿主残留 broken 不能直接重注（会 Duplicate）')
  assert.ok(logs.some((l) => l.startsWith('info:') && l.includes('broken: old mount error')))
})
