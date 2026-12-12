#!/usr/bin/env node
/**
 * 本地导入网页版导出的 ZIP → 插件历史库（绕开 webServer 鉴权，直接走内核导入器）。
 *
 * 用法：
 *   node <插件目录>/scripts/import-zip.mjs <网页版导出.zip> [会话上限]
 *
 * 例：
 *   node G:/WorkBuddy/2026-12-12-11-57-48/chat-mode-bridge/scripts/import-zip.mjs C:/Users/vivasolo/Downloads/chat-export.zip
 *
 * 行为与 POST /webchat/api/import 完全一致：checkArchiveFormat + importArchive + saveSession，
 * 写到 <DSH_HOME>/chat-mode-bridge/history（或 DSH_HOME 环境变量）。导入后无需重启，
 * 下次 pre-step 即可读到；bridge 页随后会把同一批会话灌进 IndexedDB 作为优先源。
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { importArchive, checkArchiveFormat } from '../kernel/import-archive.js'
import { saveSession } from '../kernel/history-store.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.dirname(HERE)
const zipArg = process.argv[2]

if (!zipArg) {
  console.error('用法: node scripts/import-zip.mjs <网页版导出.zip> [会话上限]')
  console.error(`脚本目录: ${ROOT}`)
  process.exit(1)
}

const zipPath = path.resolve(zipArg)
if (!fs.existsSync(zipPath)) {
  console.error(`找不到 ZIP: ${zipPath}`)
  process.exit(1)
}

const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
const storeDir = path.join(home, 'chat-mode-bridge', 'history')
const maxSessions = Number.parseInt(process.argv[3] || '50', 10)

try {
  const bytes = new Uint8Array(fs.readFileSync(zipPath))
  const format = checkArchiveFormat(bytes)
  const { manifest, sessions } = importArchive(bytes)
  const picked = Number.isFinite(maxSessions) ? sessions.slice(0, Math.max(1, maxSessions)) : sessions
  let total = 0
  const saved = []
  for (const local of picked) {
    // saveSession 内部已自动设 active，勿重复调用 setActiveSession（参数顺序也易错）。
    const result = await saveSession(local, storeDir)
    total += result.messages
    saved.push({ id: result.sessionId, messages: result.messages, file: result.file })
  }
  console.log(JSON.stringify({
    ok: true,
    zip: zipPath,
    format: format.version,
    sessionsImported: saved.length,
    sessionsTotal: sessions.length,
    messages: total,
    active: saved[saved.length - 1]?.id ?? null,
    storeDir,
    saved,
  }, null, 2))
} catch (error) {
  console.error('导入失败:', error instanceof Error ? error.message : String(error))
  process.exit(2)
}
