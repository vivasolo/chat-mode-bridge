/**
 * preset 注册自测（回归 v0.1.0 ~ v0.1.2「模式不出现」的连续踩坑）。
 *
 * 教训链：
 *   v0.1.0 patch 声明带不存在的 chat-mode-bridge/inject 行 → mount 失败 → broken 被 UI 过滤；
 *   v0.1.1 纯代码 register + ctx.inject(['agentPresets'])，未走通；
 *   v0.1.2 恢复 patch 声明 → 真机日志 cross-layer duplicate loader names，声明行被遮蔽；
 *   v0.1.3 按本机已验证的 dsh-purge-community 写法：inject=['webServer'] + 轮询
 *          ctx.get('agentPresets') + list() 去重 + register()，patch 里绝不写声明行。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { definition, definitionTiers, PRESET_ID } from '../presets/chat-bridge/definition.js'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

test('definition 形状符合 DSH agent preset', () => {
  assert.equal(definition.id, PRESET_ID)
  assert.equal(definition.id, 'chat-bridge')
  assert.equal(typeof definition.name, 'string')
  assert.ok(definition.name.length > 0)
  assert.equal(typeof definition.description, 'string')
  assert.equal(typeof definition.order, 'number')
  assert.ok(Array.isArray(definition.plugins) && definition.plugins.length > 0)
  for (const p of definition.plugins) {
    assert.equal(typeof p.id, 'string')
    assert.equal(typeof p.name, 'string')
  }
})

test('preset 不含不存在的 ./inject 插件行', () => {
  const names = definition.plugins.map((p) => p.name)
  assert.ok(!names.includes('chat-mode-bridge/inject'))
  assert.ok(!names.some((n) => n.includes('./inject')))
})

test('cordis.patch.yml 只插插件本体，绝不声明 agent-preset 行', async () => {
  const patch = await fs.readFile(path.join(root, 'cordis.patch.yml'), 'utf-8')
  const effective = patch.split('\n').filter((line) => !line.trim().startsWith('#')).join('\n')
  assert.match(effective, /id:\s*chat-mode-bridge/)
  assert.ok(!effective.includes('@deepseek-ai/dsh-agent-preset'), '同名 loader 跨层冲突会让声明行被遮蔽')
  assert.ok(!effective.includes('chat-mode-bridge/inject'), '幽灵插件行会让 preset broken 并被 UI 隐藏')
})

test('index.js 用轮询软注册，且先 list() 去重', async () => {
  const indexSrc = await fs.readFile(path.join(root, 'index.js'), 'utf-8')
  assert.match(indexSrc, /export const inject = \['webServer'\]/)
  assert.match(indexSrc, /ctx\.get\?\.\('agentPresets'\)/)
  assert.match(indexSrc, /reg\.list\(\)/)
  assert.match(indexSrc, /definitionTiers/)
  assert.match(indexSrc, /RETRY_LIMIT/)
  assert.ok(!indexSrc.includes("ctx.inject(['agentPresets']"), '不要再用未被本机验证的 inject 子插件写法')
})

test('三级组成逐级降级，末级空树保底且 id 一致', () => {
  assert.equal(definitionTiers.length, 3)
  assert.ok(definitionTiers[0].plugins.length > definitionTiers[1].plugins.length)
  assert.ok(definitionTiers[1].plugins.length > definitionTiers[2].plugins.length)
  assert.equal(definitionTiers[2].plugins.length, 0, '空树 mount 不会 broken，是模式出现的保底')
  for (const tier of definitionTiers) {
    assert.equal(tier.id, PRESET_ID, '每级 id 必须一致，否则 resolve 查不到')
    assert.equal(typeof tier.name, 'string')
  }
})

test('注册后必须调 resolve() 自检 broken（否则 broken preset 被 UI 过滤却以为成功）', async () => {
  const indexSrc = await fs.readFile(path.join(root, 'index.js'), 'utf-8')
  assert.match(indexSrc, /reg\.resolve\(/)
  assert.match(indexSrc, /state\?\.broken/)
  assert.match(indexSrc, /await dispose\?\.\(\)/, 'broken 时必须释放再降级，否则 Duplicate')
})
