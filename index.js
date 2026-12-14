/**
 * chat-mode-bridge 宿主半边。
 *
 * 职责三件事：
 *   1. 在 /webchat 下托管 chat-demo 数据内核（IndexedDB + ZIP 导入器 + 回传 API），
 *      让浏览器内核常驻但不显示面板 UI——数据层活着，界面套壳不出现。
 *   2. 注册 chatBridge 服务：在 agent/pre-step 阶段把网页历史回传给模型，
 *      使「聊天（网页记忆）」模式下导入的对话有原网页版的参与感。
 *   3. 用 ctx.agentPresets.register() 软注册「聊天（网页记忆）」preset，卸载时释放。
 *
 * 边界（作者护栏）：
 *   - 不安装本插件、不改动 DSH 本体与任何已装插件。
 *   - 不触碰情感记忆库（meow-memory / mnemon 等的数据文件一律只读或绕开）。
 *   - 网页历史在浏览器 IndexedDB，与 DSH 会话/记忆插件物理隔离，互不写回。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createKernelServer } from './src/kernel-server.js'
import { createInjectService } from './src/bridge.js'
import { definition as presetDefinition, definitionTiers } from './presets/chat-bridge/definition.js'

export const name = 'chat-mode-bridge'
export const inject = ['webServer']

/** 注册表可能晚于本插件出现，轮询等待；与 dsh-purge-community/lib/presets-plugin.js 同款。 */
const RETRY_LIMIT = 40
const RETRY_DELAY_MS = 500

/**
 * 插件入口。
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {{ kernelDir?: string; bridgeStrategy?: 'snapshot'|'native'; keepPluginTools?: boolean }} config
 */
export function apply(ctx, config = {}) {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  // Windows 上 import.meta.url.pathname 带前导 `/`（如 /G:/...），必须经 fileURLToPath。
  const here = path.dirname(fileURLToPath(import.meta.url))
  // 诊断落盘路径：默认 <DSH_HOME>/chat-mode-bridge/diagnostic.log（DSH_HOME 通常在 C 盘，
  // 但这是运行时日志、非项目产物）。也可用 config.diagFile 覆盖到 G 盘工作区。
  const diagFile = config.diagFile || path.join(home, 'chat-mode-bridge', 'diagnostic.log')
  // 版本写进诊断横幅：否则日志里 version:null，无法确认真机加载的是哪一版（v0.1.6 踩过这个坑）。
  let version = null
  try {
    version = JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8')).version ?? null
  } catch { /* ignore */ }
  const options = {
    kernelDir: config.kernelDir || path.join(here, 'kernel'),
    bridgeStrategy: config.bridgeStrategy === 'native' ? 'native' : 'snapshot',
    keepPluginTools: config.keepPluginTools !== false,
    home,
    diagFile,
    version,
    diagnose: config.diagnose !== false,
    // v0.2.0 回传配置：本地记忆库命中选轮 + 工作区隔离。
    contextRounds: Math.max(1, Math.min(Number(config.contextRounds) || 100, 500)),
    memoryMcpUrl: config.memoryMcpUrl || process.env.CHAT_BRIDGE_MCP_URL || undefined,
    memoryTimeoutMs: Math.max(100, Number(config.memoryTimeoutMs) || 1500),
    sourcesPath: config.sourcesPath || process.env.CHAT_BRIDGE_SOURCES || undefined,
  }

  // 1) 数据内核常驻：/webchat 前缀下的 HTTP 面（导入器 / 回传 API / 静态前端）。
  const kernel = createKernelServer(ctx, options)
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/webchat',
    // 数据 API 含明文历史：显式要求宿主鉴权（默认也是 required，写明以防默认值漂移）。
    auth: 'required',
    handler: (req, res) => kernel(req, res),
  }), 'chat-bridge.kernel-routes')

  // 2) 回传桥接服务：全局 pre-step listener，按 agent 的 preset id 判定是否注入。
  //    工作模式（preset != chat-bridge）一律放行原消息，行为与未装本插件时一致。
  ctx.provide('chatBridge', createInjectService(ctx, options, kernel))

  // 3) 软注册「聊天（网页记忆）」preset。
  //    不用 cordis.patch.yml 声明行：那会与官方 @deepseek-ai/dsh-web-app 层同名 loader
  //    冲突（真机日志 "cross-layer duplicate loader names"），声明行被遮蔽。
  //    不用「以 agentPresets 为依赖的 inject 子插件」：本机已验证可用的写法是
  //    ctx.get('agentPresets')，见 dsh-purge-community/lib/presets-plugin.js。
  //    先 list() 去重，避免与残留的旧声明撞出 "Duplicate agent preset"。
  let release
  let stopped = false
  let tries = 0

  const registry = () => {
    try {
      const fromProxy = ctx.agentPresets
      if (fromProxy && typeof fromProxy.register === 'function') return fromProxy
    } catch { /* 未 inject 时读属性会抛 */ }
    try {
      const fromGet = ctx.get?.('agentPresets')
      if (fromGet && typeof fromGet.register === 'function') return fromGet
    } catch { /* 服务还没起 */ }
    return null
  }

  const declare = async () => {
    if (stopped) return
    const reg = registry()
    if (!reg) {
      if (tries++ < RETRY_LIMIT) setTimeout(() => void declare(), RETRY_DELAY_MS)
      return
    }
    try {
      if (typeof reg.list === 'function') {
        const existing = await reg.list()
        const found = existing.find((p) => p?.id === presetDefinition.id)
        if (found) {
          // 存在但 broken 时不能直接重注（会 Duplicate）；诊断日志给出原因，
          // 让用户知道是宿主残留，需重启 DSH。可用则视为已注册成功。
          ctx.logger?.info?.(`chat-mode-bridge: preset "${presetDefinition.id}" 已存在${found.broken ? `（broken: ${found.broken}）` : ''}，跳过重复注册`)
          return
        }
      }
      // 逐级注册 + resolve 自检：register() 对 mount 失败不抛错，只写 record.broken，
      // UI 会过滤 broken preset（这正是 v0.1.0~v0.1.3 模式「注册成功却不出现」的根因）。
      for (const candidate of definitionTiers) {
        let dispose
        try {
          dispose = await reg.register(candidate)
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          ctx.logger?.warn?.(`chat-mode-bridge: 组成注册失败 ${message}`)
          if (/already|duplicate/i.test(message)) return
          continue // 这一级 mount 抛错，试下一级
        }
        if (stopped) { await dispose?.(); return }

        let broken
        try {
          const state = typeof reg.resolve === 'function' ? await reg.resolve(candidate.id) : null
          broken = state?.broken
        } catch (error) {
          broken = error instanceof Error ? error.message : String(error)
        }
        if (broken) {
          ctx.logger?.warn?.(`chat-mode-bridge: 组成（${candidate.plugins.length} 行）unusable: ${broken}；释放并降级`)
          await dispose?.()
          continue
        }
        release = dispose
        ctx.logger?.info?.(`chat-mode-bridge: 已注册预设 ${candidate.id}（${candidate.name}，${candidate.plugins.length} 行组成）`)
        return
      }
      ctx.logger?.warn?.(`chat-mode-bridge: 所有组成均不可用，预设未注册`)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      ctx.logger?.warn?.(`chat-mode-bridge: preset 注册失败 ${message}`)
      // 重复注册 / 定义非法属于终态；其余等注册表就绪后再试。
      if (/already|duplicate|invalid/i.test(message)) return
      if (tries++ < RETRY_LIMIT) setTimeout(() => void declare(), RETRY_DELAY_MS * 2)
    }
  }

  void declare()
  ctx.effect(() => async () => {
    stopped = true
    try { await release?.() } catch { /* ignore */ }
  }, 'chat-bridge.preset-registration')
}
