/**
 * preset 注册自测（回归 v0.1.0「模式不出现」的 bug）。
 *
 * 断言：
 *   1. definition 形状符合官方 { id, name, description, order, plugins }
 *   2. preset 里不再出现不存在的 ./inject 插件行
 *   3. index.js 源码确实调用了 ctx.agentPresets.register()（防止回退到 bundle patch 写法）
 *   4. cordis.patch.yml 不再声明 agent-preset 行（那对 npm 插件无效）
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

test('index.js 用 register() API 注册，且 cordis.patch.yml 无 agent-preset 行', async () => {
  const indexSrc = await fs.readFile(path.join(root, 'index.js'), 'utf-8')
  assert.match(indexSrc, /agentPresets/)
  assert.match(indexSrc, /\.register\(presetDefinition\)/)
  assert.match(indexSrc, /ctx\.inject\(\['agentPresets'\]/)

  const patch = await fs.readFile(path.join(root, 'cordis.patch.yml'), 'utf-8')
  const effective = patch.split('\n').filter((line) => !line.trim().startsWith('#')).join('\n')
  assert.ok(!effective.includes('dsh-agent-preset'), 'cordis.patch.yml 不应声明 agent-preset（bundle 专用）')
})
