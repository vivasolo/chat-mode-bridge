/**
 * preset 注册自测（回归 v0.1.0 / v0.1.1「模式不出现」的 bug）。
 *
 * 教训：
 *   v0.1.0 patch 声明带不存在的 chat-mode-bridge/inject 行 → mount 失败 → broken
 *   preset 被 UI 过滤；v0.1.1 只留代码 register，没走 UI 真正读取的 patch 路径。
 *   v0.1.2 用官方 patch 声明 + 代码幂等兜底，两边都要在，且不重复注册。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { definition, PRESET_ID } from '../presets/chat-bridge/definition.js'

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

test('cordis.patch.yml 用官方 agent-preset 行声明，且 plugins 不含幽灵插件', async () => {
  const patch = await fs.readFile(path.join(root, 'cordis.patch.yml'), 'utf-8')
  const effective = patch.split('\n').filter((line) => !line.trim().startsWith('#')).join('\n')
  assert.match(effective, /name:\s*['"]@deepseek-ai\/dsh-agent-preset['"]/)
  assert.match(effective, /id:\s*chat-bridge/)
  assert.match(effective, /name:\s*'@deepseek-ai\/dsh-persona'/)
  assert.match(effective, /name:\s*'@deepseek-ai\/dsh-latest-reminder'/)
  assert.match(effective, /name:\s*'@deepseek-ai\/dsh-tool-web'/)
  assert.match(effective, /name:\s*cordis:group/)
  assert.ok(!effective.includes('chat-mode-bridge/inject'), '幽灵插件行会让 preset broken 并被 UI 隐藏')
})

test('index.js 兜底注册前先 list() 去重，并把注入的子上下文传下去', async () => {
  const indexSrc = await fs.readFile(path.join(root, 'index.js'), 'utf-8')
  assert.match(indexSrc, /agentPresets/)
  assert.match(indexSrc, /\.register\(presetDefinition\)/)
  assert.match(indexSrc, /ctx\.inject\(\['agentPresets'\]/)
  assert.match(indexSrc, /registry\.list\(\)/)
  assert.match(indexSrc, /declarePreset\(serviceCtx\)/)
})
