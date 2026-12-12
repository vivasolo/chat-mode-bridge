/**
 * P1-6 回归：历史库不再落在插件安装目录（升级即丢），默认改到 DSH_HOME，
 * 且旧 .history 数据自动迁移、不覆盖新库。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  DEFAULT_STORE, LEGACY_STORE, migrateLegacyHistory, saveSession, readActiveHistory,
} from '../kernel/history-store.js'

const tmpRoot = path.join(os.tmpdir(), `cb-histpath-${process.pid}`)

test.before(async () => { await fs.rm(tmpRoot, { recursive: true, force: true }); await fs.mkdir(tmpRoot, { recursive: true }) })
test.after(async () => { await fs.rm(tmpRoot, { recursive: true, force: true }) })

test('默认历史库在 DSH_HOME 下，不在插件 kernel 目录', () => {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  assert.equal(DEFAULT_STORE, path.join(home, 'chat-mode-bridge', 'history'))
  assert.ok(!DEFAULT_STORE.includes(`${path.sep}kernel${path.sep}`), '不能落在插件 kernel 目录')
})

test('旧库数据迁移到新库，且可读回', async () => {
  const legacy = path.join(tmpRoot, 'legacy')
  const target = path.join(tmpRoot, 'fresh')
  await fs.mkdir(path.join(legacy, 'sessions'), { recursive: true })
  await fs.writeFile(path.join(legacy, 'active.json'), JSON.stringify({ sessionId: 'old-1', updatedAt: '2026-01-01T00:00:00.000Z' }))
  await fs.writeFile(path.join(legacy, 'sessions', 'old-1.jsonl'), '{"role":"user","content":"旧数据"}\n')

  const result = await migrateLegacyHistory(target, legacy)
  assert.equal(result.migrated, true)
  assert.equal(result.from, legacy)
  assert.equal(result.to, target)
  assert.deepEqual(await readActiveHistory(target), [{ role: 'user', content: '旧数据' }])
})

test('迁移幂等：新库已存在时不再覆盖', async () => {
  const legacy = path.join(tmpRoot, 'legacy2')
  const target = path.join(tmpRoot, 'fresh2')
  await fs.mkdir(path.join(legacy, 'sessions'), { recursive: true })
  await fs.writeFile(path.join(legacy, 'active.json'), JSON.stringify({ sessionId: 'old' }))
  await fs.writeFile(path.join(legacy, 'sessions', 'old.jsonl'), '{"content":"旧"}\n')
  await saveSession({ session: { id: 'new' }, messages: [{ role: 'user', content: '新数据' }] }, target)

  const result = await migrateLegacyHistory(target, legacy)
  assert.equal(result.migrated, false)
  assert.equal(result.reason, 'target-exists')
  const history = await readActiveHistory(target)
  assert.ok(history.some((m) => m.content === '新数据'), '新数据不能被旧库覆盖')
})

test('无旧库时迁移静默跳过', async () => {
  const target = path.join(tmpRoot, 'nolegacy')
  const missing = path.join(tmpRoot, 'does-not-exist')
  const result = await migrateLegacyHistory(target, missing)
  assert.equal(result.migrated, false)
  assert.equal(result.reason, 'no-legacy')
})

test('LEGACY_STORE 指向插件 kernel/.history（仅供迁移）', () => {
  assert.ok(LEGACY_STORE.endsWith(path.join('kernel', '.history')))
})
