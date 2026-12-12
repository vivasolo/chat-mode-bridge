/**
 * P1-7 回归：ZIP bomb 防护。用 fflate 构造高压缩比 / 超大解压的归档，
 * 验证 importArchive 与 checkArchiveFormat 在解压前抛 backupTooLarge，不 OOM。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { zipSync, strToU8 } from 'fflate'
import { importArchive, checkArchiveFormat } from '../kernel/import-archive.js'

const MANIFEST = JSON.stringify({
  export_format_version: 3,
  exported_at: '2026-12-12T00:00:00.000Z',
  app_version: '1.0.0',
})

test('正常小归档可通过预检', () => {
  const zip = zipSync({ 'manifest.json': strToU8(MANIFEST) })
  const result = checkArchiveFormat(zip)
  assert.equal(result.ok, true)
  assert.equal(result.version, 3)
})

test('高压缩比归档（文本炸弹）被拒：checkArchiveFormat', () => {
  // 2MB 重复字符压到极小，压缩比远超 500。
  const payload = strToU8('A'.repeat(2 * 1024 * 1024))
  const zip = zipSync({
    'manifest.json': strToU8(MANIFEST),
    'chat_sessions/bomb.json': payload,
  }, { level: 9 })
  const compSize = zip.length
  assert.ok(compSize < 40000, `确认是高压缩比归档，实际压缩后 ${compSize} 字节`)
  assert.throws(() => checkArchiveFormat(zip), /backupUnrecognized/)
})

test('高压缩比归档被拒：importArchive 报 backupTooLarge', () => {
  const payload = strToU8('B'.repeat(2 * 1024 * 1024))
  const zip = zipSync({
    'manifest.json': strToU8(MANIFEST),
    'chat_sessions/bomb.json': payload,
  }, { level: 9 })
  assert.throws(() => importArchive(zip), /backupTooLarge/)
})

test('单条解压超 64MB 被拒', () => {
  // 用不可压缩的随机字节凑大体积，避免只测压缩比这一道。
  const size = 65 * 1024 * 1024
  const payload = new Uint8Array(size)
  for (let i = 0; i < size; i += 1) payload[i] = (i * 31) & 0xff
  const zip = zipSync({ 'manifest.json': strToU8(MANIFEST), 'chat_sessions/big.json': payload })
  assert.throws(() => importArchive(zip), /backupTooLarge: 单条解压体积超过上限/)
})

test('累计解压超 256MB 被拒（30 条各 10MB，单条均不超限）', () => {
  const files = { 'manifest.json': strToU8(MANIFEST) }
  for (let i = 0; i < 30; i += 1) {
    // 每条内容不同，避免 fflate 对相同引用去重后单条异常变大。
    const buf = new Uint8Array(10 * 1024 * 1024)
    for (let j = 0; j < buf.length; j += 1) buf[j] = (j + i) & 0xff
    files[`chat_sessions/s${i}.json`] = buf
  }
  const zip = zipSync(files)
  assert.throws(() => importArchive(zip), /backupTooLarge: 累计解压体积超过上限/)
})

test('输入体积超 128MB 被拒', () => {
  // 真随机字节不可压，zip 本身就会超过 128MB 输入上限。
  const payload = randomBytes(129 * 1024 * 1024)
  const zip = zipSync({ 'manifest.json': strToU8(MANIFEST), 'chat_sessions/huge.json': new Uint8Array(payload) })
  assert.throws(() => importArchive(zip), /backupTooLarge: 归档体积超过上限/)
})
