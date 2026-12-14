import test from 'node:test'
import assert from 'node:assert/strict'
import {
  loadTurnSources, workspaceSourceId, callSearchTurns, hitsToRounds, recallForWorkspace,
} from '../kernel/memory-recall.js'

const SOURCES = [
  { id: 'root-turns', kind: 'turns', path: 'G:/DSH_Workspace/.dsh-semantic/turns.db', enabled: true },
  { id: 'fox-turns', kind: 'turns', path: 'G:/DSH_Workspace/小狐狸/.dsh-semantic/turns.db', enabled: true },
  { id: 'disabled-turns', kind: 'turns', path: 'G:/X/.dsh-semantic/turns.db', enabled: false },
  { id: 'root-mem', kind: 'memory', path: 'G:/DSH_Workspace/.dsh-meow/memory.db', enabled: true },
]

test('loadTurnSources 只取启用的 turns 源', () => {
  // 路径不存在时返回 []（不抛错）
  const empty = loadTurnSources('G:/no/such/sources.json')
  assert.deepEqual(empty, [])
})

test('workspaceSourceId 按 cwd 精确映射，未登记的工作区返回 null', () => {
  assert.equal(workspaceSourceId('G:\\DSH_Workspace', SOURCES), 'root-turns')
  assert.equal(workspaceSourceId('G:/DSH_Workspace/', SOURCES), 'root-turns')
  assert.equal(workspaceSourceId('G:\\DSH_Workspace\\小狐狸', SOURCES), 'fox-turns')
  assert.equal(workspaceSourceId('G:/DSH_Workspace/小狐狸/', SOURCES), 'fox-turns')
  assert.equal(workspaceSourceId('G:\\DSH_Workspace\\陌生人', SOURCES), null, '未知工作区不得跨库')
  assert.equal(workspaceSourceId('', SOURCES), null)
  assert.equal(workspaceSourceId('G:/DSH_Workspace', []), null)
})

test('workspaceSourceId 不会命中 disabled 源或 memory 源', () => {
  const src = [
    { id: 'disabled-turns', kind: 'turns', path: 'G:/X/.dsh-semantic/turns.db', enabled: false },
    { id: 'root-mem', kind: 'memory', path: 'G:/DSH_Workspace/.dsh-meow/memory.db', enabled: true },
  ]
  assert.equal(workspaceSourceId('G:/DSH_Workspace', src), null)
})

function fakeFetch(payload, { status = 200 } = {}) {
  return async (url, opts) => {
    assert.equal(url, 'http://127.0.0.1:8765/mcp')
    const req = JSON.parse(opts.body)
    assert.equal(req.method, 'tools/call')
    assert.equal(req.params.name, 'search_turns')
    return {
      ok: status === 200,
      status,
      json: async () => payload,
    }
  }
}

test('callSearchTurns 解析 JSON-RPC 结果并带上 source 做隔离', async () => {
  const hits = [
    { source: 'fox-turns', turn_id: 'tm-1', user_text: '你是谁', answer_text: '我是助手', created_at: 1 },
    { source: 'fox-turns', turn_id: 'tm-2', user_text: '今天几号', answer_text: '12月14日', created_at: 2 },
  ]
  const payload = { result: { content: [{ type: 'text', text: JSON.stringify({ results: hits }) }] } }
  const diags = []
  const result = await callSearchTurns(
    { query: '你是谁', source: 'fox-turns', limit: 5 },
    { fetchImpl: fakeFetch(payload), diag: (s, d) => diags.push({ s, d }) },
  )
  assert.equal(result.length, 2)
  assert.equal(result[0].turn_id, 'tm-1')
  assert.ok(diags.some((d) => d.s === 'recall-hits' && d.d.count === 2))
})

test('callSearchTurns 在 HTTP 错误 / RPC 错误 / 网络异常时返回空，不抛', async () => {
  assert.deepEqual(await callSearchTurns(
    { query: 'x', source: 'root-turns' },
    { fetchImpl: fakeFetch({}, { status: 500 }) },
  ), [])
  assert.deepEqual(await callSearchTurns(
    { query: 'x', source: 'root-turns' },
    { fetchImpl: fakeFetch({ error: { message: 'boom' } }) },
  ), [])
  assert.deepEqual(await callSearchTurns(
    { query: 'x', source: 'root-turns' },
    { fetchImpl: async () => { throw new Error('ECONNREFUSED') } },
  ), [])
  assert.deepEqual(await callSearchTurns(
    { query: 'x', source: 'root-turns' },
    { fetchImpl: undefined, url: 'http://127.0.0.1:1/mcp' },
  ), [])
})

test('hitsToRounds 只产出成对可用轮次，形状对齐 chat-demo', () => {
  const rounds = hitsToRounds([
    { user_text: '问1', answer_text: '答1' },
    { user_text: '', answer_text: '孤立回答' },
    { user_text: '问2', answer_text: '' },
  ])
  assert.equal(rounds.length, 1)
  assert.equal(rounds[0][0].role, 'user')
  assert.equal(rounds[0][0].content, '问1')
  assert.equal(rounds[0][1].role, 'assistant')
  assert.equal(rounds[0][1].status, 'done')
  assert.equal(rounds[0][1].blocks[0].text, '答1')
})

test('recallForWorkspace 端到端：cwd → 工作区库 → 命中 → 成对轮次', async () => {
  const hits = [{ source: 'fox-turns', user_text: '小狐狸你好', answer_text: '你好呀' }]
  const payload = { result: { content: [{ type: 'text', text: JSON.stringify({ results: hits }) }] } }
  const result = await recallForWorkspace(
    { cwd: 'G:\\DSH_Workspace\\小狐狸', query: '小狐狸你好', limit: 5 },
    { sources: SOURCES, fetchImpl: fakeFetch(payload) },
  )
  assert.equal(result.source, 'fox-turns')
  assert.equal(result.rounds.length, 1)
  assert.equal(result.rounds[0][0].content, '小狐狸你好')
})

test('recallForWorkspace 未登记工作区时不发请求，直接返回空', async () => {
  let called = false
  const result = await recallForWorkspace(
    { cwd: 'G:\\DSH_Workspace\\陌生人', query: '随便什么' },
    {
      sources: SOURCES,
      fetchImpl: async () => { called = true; return { ok: true, json: async () => ({}) } },
    },
  )
  assert.equal(called, false, '未知工作区绝不能查库')
  assert.equal(result.source, null)
  assert.deepEqual(result.rounds, [])
})
