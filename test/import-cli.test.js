/**
 * 导入脚本行为测试：真实 spawn 子进程跑 scripts/import-zip.mjs，
 * 验证 ZIP → 历史库 → readContextSnapshot 全链路，并锁住 setActiveSession 参数顺序 bug。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { zipSync, strToU8 } from 'fflate'
import { readContextSnapshot } from '../kernel/reply-adapter.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const SCRIPT = path.join(ROOT, 'scripts', 'import-zip.mjs')
const T = '2026-12-01T00:00:00.000Z'

function makeZip() {
  const message = (id, parent, role, text) => ({
    id, parent_id: parent, role, status: 'FINISHED',
    thinking_enabled: false, search_enabled: false, accumulated_token_usage: 0,
    inserted_at: T,
    fragments: [{ type: role === 'USER' ? 'REQUEST' : 'RESPONSE', content: text }],
  })
  const session = {
    id: 'cli-test', title: 'CLI 测试', current_message_id: 2,
    inserted_at: T, updated_at: T,
    messages: [
      message(1, null, 'USER', 'CLI 问'),
      message(2, 1, 'ASSISTANT', 'CLI 答'),
    ],
  }
  return Buffer.from(zipSync({
    'manifest.json': strToU8(JSON.stringify({ export_format_version: 3, exported_at: T, app_version: 'test' })),
    'chat_sessions/cli-test.json': strToU8(JSON.stringify(session)),
    'chat_session_index.json': strToU8(JSON.stringify([
      { id: 'cli-test', title: 'CLI 测试', pinned: false, message_count: 2, inserted_at: T, updated_at: T },
    ])),
  }))
}

test('导入脚本：ZIP 写入历史库并可被 readContextSnapshot 读回', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-import-cli-'))
  const zipPath = path.join(dir, 'in.zip')
  fs.writeFileSync(zipPath, makeZip())
  try {
    const result = spawnSync(process.execPath, [SCRIPT, zipPath], {
      encoding: 'utf8',
      env: { ...process.env, DSH_HOME: dir },
    })
    assert.equal(result.status, 0, `脚本应成功退出，stderr=${result.stderr}`)
    const out = JSON.parse(result.stdout)
    assert.equal(out.ok, true)
    assert.equal(out.sessionsImported, 1)
    assert.equal(out.messages, 2)
    assert.equal(out.active, 'cli-test', 'active 须指向导入的会话（锁住 setActiveSession 参数顺序）')
    const storeDir = path.join(dir, 'chat-mode-bridge', 'history')
    const rounds = await readContextSnapshot({ storeDir, limit: 20 })
    assert.equal(rounds.length, 1, '一对问答须读回 1 轮')
    assert.match(rounds[0][0].content, /CLI 问/)
    assert.match(rounds[0][1].blocks[0].text, /CLI 答/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
