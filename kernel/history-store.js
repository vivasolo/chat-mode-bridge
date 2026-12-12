/**
 * 本地历史库：把导入的网页会话线性化结果持久化到 G 盘，供 pre-step 回传读取。
 *
 * 设计要点（对应作者大目标「本地留存、方便意义系统处理」）：
 *   - 存储是明文 JSONL，不是浏览器私库——后续意义系统可直接读取处理。
 *   - 一个会话一个文件：sessions/{sessionId}.jsonl，一行一条本地消息。
 *   - active.json 记录当前聊天模式回传哪个会话（最近导入的，或显式切换的）。
 *   - 只读回传，不写回 DSH 会话、不碰情感记忆库。
 *
 * 默认目录：<DSH_HOME>/chat-mode-bridge/history/（P1-6：不随插件升级丢失）；
 * 旧版 <plugin>/kernel/.history/ 会在启动时自动迁移过来。可用 storeDir / CHAT_BRIDGE_STORE 覆盖。
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
/** v0.1.0~v0.1.4 的错误位置（插件安装目录）——升级会清空，仅用于迁移读取。 */
const LEGACY_STORE = path.join(HERE, '.history')
/** P1-6：历史库落到 DSH_HOME，不随插件升级/重装丢失；可用 CHAT_BRIDGE_STORE 覆盖。 */
const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
const DEFAULT_STORE = path.join(DSH_HOME, 'chat-mode-bridge', 'history')
const ACTIVE_FILE = 'active.json'

/**
 * 把旧插件目录 .history 迁到新 DSH_HOME 路径（幂等）。
 * 仅当新库没有 active.json 且旧库有时才复制，避免覆盖用户升级后的新数据。
 */
export async function migrateLegacyHistory(targetDir, fromDir = LEGACY_STORE) {
  const target = storeRoot(targetDir)
  try {
    await fs.access(path.join(target, ACTIVE_FILE))
    return { migrated: false, reason: 'target-exists' }
  } catch { /* 新库还没有数据 */ }
  try {
    await fs.access(path.join(fromDir, ACTIVE_FILE))
  } catch {
    return { migrated: false, reason: 'no-legacy' }
  }
  await fs.mkdir(target, { recursive: true })
  await fs.cp(fromDir, target, { recursive: true, force: false })
  return { migrated: true, from: fromDir, to: target }
}

const safeId = (id) => {
  const value = String(id)
  if (!value || /[/\\]/.test(value) || value === '.' || value === '..') {
    throw new Error(`invalid session id: ${value}`)
  }
  return value
}

const storeRoot = (storeDir) => storeDir || process.env.CHAT_BRIDGE_STORE || DEFAULT_STORE

/**
 * 保存一个导入会话：写 sessions/{id}.jsonl，并设为 active。
 * @param {{ session: object, messages: Array }} local
 * @param {string} [storeDir]
 * @returns {Promise<{ sessionId: string, messages: number, file: string }>}
 */
export async function saveSession(local, storeDir) {
  const root = storeRoot(storeDir)
  const sessionDir = path.join(root, 'sessions')
  await fs.mkdir(sessionDir, { recursive: true })
  const sessionId = safeId(local.session.id)
  const file = path.join(sessionDir, `${sessionId}.jsonl`)
  const body = local.messages.map((m) => JSON.stringify(m)).join('\n') + '\n'
  await fs.writeFile(file, body, 'utf8')
  await setActiveSession(sessionId, storeDir)
  return { sessionId, messages: local.messages.length, file }
}

/** 设置当前回传会话。 */
export async function setActiveSession(sessionId, storeDir) {
  const root = storeRoot(storeDir)
  await fs.mkdir(root, { recursive: true })
  await fs.writeFile(
    path.join(root, ACTIVE_FILE),
    JSON.stringify({ sessionId: safeId(sessionId), updatedAt: new Date().toISOString() }, null, 2),
    'utf8',
  )
}

/** 读取指定会话的消息数组；没有该会话时返回 []。 */
export async function readSession(sessionId, storeDir) {
  const root = storeRoot(storeDir)
  try {
    const body = await fs.readFile(path.join(root, 'sessions', `${safeId(sessionId)}.jsonl`), 'utf8')
    return body.split(/\r?\n/u).filter(Boolean).map((line) => JSON.parse(line))
  } catch {
    return []
  }
}

/** 读取当前 active 会话 id；没有时返回 null。 */
export async function readActiveSessionId(storeDir) {
  const root = storeRoot(storeDir)
  try {
    const active = JSON.parse(await fs.readFile(path.join(root, ACTIVE_FILE), 'utf8'))
    return active?.sessionId ?? null
  } catch {
    return null
  }
}

/** 读取当前 active 会话的消息数组；没有库时返回 []（pre-step 放行原消息）。 */
export async function readActiveHistory(storeDir) {
  const root = storeRoot(storeDir)
  let active
  try {
    active = JSON.parse(await fs.readFile(path.join(root, ACTIVE_FILE), 'utf8'))
  } catch {
    return []
  }
  if (!active?.sessionId) return []
  try {
    const body = await fs.readFile(path.join(root, 'sessions', `${safeId(active.sessionId)}.jsonl`), 'utf8')
    return body.split(/\r?\n/u).filter(Boolean).map((line) => JSON.parse(line))
  } catch {
    return []
  }
}

/** 列出库里所有会话，供诊断与意义系统处理。 */
export async function listSessions(storeDir) {
  const root = storeRoot(storeDir)
  try {
    const names = await fs.readdir(path.join(root, 'sessions'))
    return names.filter((n) => n.endsWith('.jsonl')).map((n) => n.slice(0, -6))
  } catch {
    return []
  }
}

/** 删除一个会话（不清 active 以外的文件）。 */
export async function deleteSession(sessionId, storeDir) {
  const root = storeRoot(storeDir)
  await fs.unlink(path.join(root, 'sessions', `${safeId(sessionId)}.jsonl`))
}

/** 导出当前会话为可读 JSON（意义系统接入口）。 */
export async function exportActive(storeDir) {
  const root = storeRoot(storeDir)
  let active
  try {
    active = JSON.parse(await fs.readFile(path.join(root, ACTIVE_FILE), 'utf8'))
  } catch {
    return null
  }
  return {
    sessionId: active?.sessionId ?? null,
    updatedAt: active?.updatedAt ?? null,
    messages: await readActiveHistory(storeDir),
    storeDir: root,
  }
}

export { DEFAULT_STORE, LEGACY_STORE }
