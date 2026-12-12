/**
 * ZIP 导入器（Node 侧）：读 deepseek_data-*.zip，校验并线性化为本地会话。
 *
 * 与 chat-demo importArchive.ts 等价：
 *   - 首个条目必须是 manifest.json，版本 <= 3；
 *   - 校验 chat_session_index.json 与各会话一一对应；
 *   - 每个会话按 current_message_id 线性化当前分支。
 *
 * 差别：上游写浏览器 IndexedDB；这里产出普通 JS 对象，由调用方持久化到本地历史库。
 * 图片原件不落盘（回传不需要图片字节，只需文件名/身份），与上游「缺失原件只留元数据」一致。
 */
import { unzipSync } from 'fflate'
import { checkManifest, readSessionFile, readSessionIndex, EXPORT_FORMAT_VERSION } from './schema.js'
import { toLocalSession } from './to-local.js'

const MANIFEST_PATH = 'manifest.json'
const INDEX_PATH = 'chat_session_index.json'
const SESSION_RE = /^chat_sessions\/([^/]+)\.json$/

const utf8 = new TextDecoder('utf-8', { fatal: true })

const parseJson = (bytes, path) => {
  try {
    return JSON.parse(utf8.decode(bytes))
  } catch {
    throw new Error(`backupInvalidJson: ${path}`)
  }
}

/**
 * 导入归档。
 * @param {Buffer|Uint8Array} zipBytes ZIP 文件字节
 * @returns {{ manifest: object, sessions: Array, index: Array }}
 */
export function importArchive(zipBytes) {
  const bytes = zipBytes instanceof Uint8Array ? zipBytes : new Uint8Array(zipBytes)
  let entries
  try {
    entries = unzipSync(bytes)
  } catch (error) {
    throw new Error(`backupUnrecognized: ${error instanceof Error ? error.message : String(error)}`)
  }

  // ZIP 条目顺序在 unzipSync 后不保证，按路径取；先校验 manifest。
  const paths = Object.keys(entries).map((p) => p.normalize('NFC'))
  if (!paths.includes(MANIFEST_PATH)) throw new Error('backupUnrecognized')
  const manifest = parseJson(entries[MANIFEST_PATH], MANIFEST_PATH)
  checkManifest(manifest)

  const sessionEntries = []
  for (const path of paths) {
    const match = SESSION_RE.exec(path)
    if (match) sessionEntries.push({ path, sessionId: match[1] })
  }
  const sessions = sessionEntries.map(({ path, sessionId }) => {
    const raw = parseJson(entries[path], path)
    const local = toLocalSession(readSessionFile(raw))
    if (local.session.id !== sessionId) throw new Error('backupIncomplete')
    return local
  })

  let index = []
  if (paths.includes(INDEX_PATH)) {
    index = readSessionIndex(parseJson(entries[INDEX_PATH], INDEX_PATH))
    const listed = new Set(index.map((entry) => entry.id))
    const imported = new Set(sessions.map((s) => s.session.id))
    if (
      listed.size !== index.length ||
      listed.size !== imported.size ||
      [...imported].some((id) => !listed.has(id))
    ) {
      throw new Error('backupIncomplete')
    }
  }

  return { manifest, sessions, index }
}

/** 只做格式预检，不导入：用于 UI 选择 ZIP 时快速判断。 */
export function checkArchiveFormat(zipBytes) {
  const bytes = zipBytes instanceof Uint8Array ? zipBytes : new Uint8Array(zipBytes)
  let entries
  try {
    entries = unzipSync(bytes)
  } catch {
    throw new Error('backupUnrecognized')
  }
  if (!entries[MANIFEST_PATH]) throw new Error('backupUnrecognized')
  checkManifest(parseJson(entries[MANIFEST_PATH], MANIFEST_PATH))
  return { ok: true, version: EXPORT_FORMAT_VERSION }
}
