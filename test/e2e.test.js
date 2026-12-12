/**
 * 端到端自测：构造真实 export_format_version:3 的 ZIP → 导入 → 回传 → 快照。
 *
 * 覆盖「记忆不出错」的关键规则：
 *   1. FINISHED 正常回答 → 进上下文
 *   2. FAILED 失败轮次      → 剔除
 *   3. CONTENT_FILTER 拒答 → 剔除
 *   4. READ_LINK 仅签名     → 保留在回传文本
 *   5. current_message_id 分支选择（停在 id=2，id=3/4 的后续轮次不进上下文）
 *   6. 本地历史库落盘 + export 可读
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { zipSync, strToU8 } from 'fflate'
import { importArchive, checkArchiveFormat } from '../kernel/import-archive.js'
import { getContextRounds, toContextText, readContextSnapshot } from '../kernel/reply-adapter.js'
import { saveSession, exportActive, listSessions } from '../kernel/history-store.js'
import { renderSnapshot } from '../src/kernel-server.js'

const T = '2026-12-12T03:00:00.000Z'
const msg = (id, parent, role, status, fragments) => ({
  id, parent_id: parent, role, status, thinking_enabled: false, search_enabled: false,
  accumulated_token_usage: 100, inserted_at: T, fragments,
})
const req = (content) => ({ type: 'REQUEST', content })
const res = (content) => ({ type: 'RESPONSE', content })

function buildZip() {
  const session = {
    id: 'web-chat-001',
    title: '网页版历史',
    pinned: false,
    current_message_id: 2, // 停在第二条：只保留 id1→id2 这一轮
    inserted_at: T,
    updated_at: T,
    messages: [
      msg(1, null, 'USER', 'FINISHED', [req('网页版的第一问')]),
      msg(2, 1, 'ASSISTANT', 'FINISHED', [
        res('网页版的第一答'),
        { type: 'READ_LINK', results: [{ signature: 'sig-only-no-url' }] },
      ]),
      // 以下分支在 current_message_id 之后，不应进上下文
      msg(3, 2, 'USER', 'FINISHED', [req('被停在后面的问')]),
      msg(4, 3, 'ASSISTANT', 'FAILED', [res('失败回答')]),
    ],
  }
  const failedSession = {
    id: 'web-chat-002',
    title: '失败轮次会话',
    pinned: false,
    current_message_id: 4,
    inserted_at: T,
    updated_at: T,
    messages: [
      msg(1, null, 'USER', 'FINISHED', [req('正常问')]),
      msg(2, 1, 'ASSISTANT', 'FINISHED', [res('正常答')]),
      msg(3, 2, 'USER', 'FINISHED', [req('失败问')]),
      msg(4, 3, 'ASSISTANT', 'FAILED', [res('不该进上下文')]),
      msg(5, 4, 'USER', 'FINISHED', [req('拒答问')]),
      msg(6, 5, 'ASSISTANT', 'CONTENT_FILTER', [
        { type: 'TEMPLATE_RESPONSE', content: '拒答模板' },
      ]),
    ],
  }
  return Buffer.from(zipSync({
    'manifest.json': strToU8(JSON.stringify({ export_format_version: 3 })),
    'chat_sessions/web-chat-001.json': strToU8(JSON.stringify(session)),
    'chat_sessions/web-chat-002.json': strToU8(JSON.stringify(failedSession)),
    'chat_session_index.json': strToU8(JSON.stringify([
      { id: 'web-chat-001', title: '网页版历史', pinned: false, message_count: 4, inserted_at: T, updated_at: T },
      { id: 'web-chat-002', title: '失败轮次会话', pinned: false, message_count: 6, inserted_at: T, updated_at: T },
    ])),
  }))
}

test('格式预检识别 v3 归档', () => {
  assert.deepEqual(checkArchiveFormat(buildZip()), { ok: true, version: 3 })
})

test('导入器线性化当前分支，忽略 current_message_id 之后的节点', () => {
  const { sessions } = importArchive(buildZip())
  const first = sessions.find((s) => s.session.id === 'web-chat-001')
  assert.equal(first.messages.length, 2, '只保留 id1 提问 + id2 回答')
  assert.equal(first.messages[0].content, '网页版的第一问')
  assert.equal(first.messages[1].status, 'done')
})

test('FINISHED 进上下文，FAILED / 拒答模板被剔除', () => {
  const { sessions } = importArchive(buildZip())
  const second = sessions.find((s) => s.session.id === 'web-chat-002')
  const rounds = getContextRounds(second.messages)
  assert.equal(rounds.length, 1, '只有正常轮次进上下文；失败与拒答被剔除')
  assert.equal(rounds[0][0].content, '正常问')
  assert.ok(!renderSnapshot(rounds).includes('不该进上下文'))
  assert.ok(!renderSnapshot(rounds).includes('拒答模板'))
})

test('READ_LINK 仅签名回传保留', () => {
  const { sessions } = importArchive(buildZip())
  const first = sessions.find((s) => s.session.id === 'web-chat-001')
  const text = toContextText('assistant', first.messages[1])
  assert.ok(text.includes('网页版的第一答'))
  assert.ok(text.includes('sig-only-no-url'), '仅签名的 READ_LINK 也进回传文本')
})

test('本地历史库落盘、active 切换、export 可读', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'chat-bridge-test-'))
  const { sessions } = importArchive(buildZip())
  await saveSession(sessions[0], dir)
  assert.equal((await listSessions(dir)).length, 1)
  const rounds = await readContextSnapshot({ storeDir: dir, limit: 0 })
  assert.equal(rounds.length, 1, '回传读取来自真实落盘的历史')
  const exported = await exportActive(dir)
  assert.equal(exported.messages.length, 2)
  await fs.rm(dir, { recursive: true, force: true })
})
