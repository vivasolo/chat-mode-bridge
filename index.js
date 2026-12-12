/**
 * chat-mode-bridge 宿主半边。
 *
 * 职责两件事：
 *   1. 在 /webchat 下托管 chat-demo 数据内核（IndexedDB + ZIP 导入器 + 回传 API），
 *      让浏览器内核常驻但不显示面板 UI——数据层活着，界面套壳不出现。
 *   2. 注册 chat-bridge-inject 服务：在 agent/pre-step 阶段把网页历史回传给模型，
 *      使「聊天（网页记忆）」模式下导入的对话有原网页版的参与感。
 *
 * 边界（作者护栏）：
 *   - 不安装本插件、不改动 DSH 本体与任何已装插件。
 *   - 不触碰情感记忆库（meow-memory / mnemon 等的数据文件一律只读或绕开）。
 *   - 网页历史在浏览器 IndexedDB，与 DSH 会话/记忆插件物理隔离，互不写回。
 */
import os from 'node:os'
import path from 'node:path'
import { createKernelServer } from './src/kernel-server.js'
import { createInjectService } from './src/bridge.js'
import { definition as presetDefinition } from './presets/chat-bridge/definition.js'

export const name = 'chat-mode-bridge'
export const inject = ['webServer', 'agents']

/**
 * 插件入口。
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {{ kernelDir?: string; bridgeStrategy?: 'snapshot'|'native'; keepPluginTools?: boolean }} config
 */
export function apply(ctx, config = {}) {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  const options = {
    kernelDir: config.kernelDir || path.join(path.dirname(new URL(import.meta.url).pathname), 'kernel'),
    bridgeStrategy: config.bridgeStrategy === 'native' ? 'native' : 'snapshot',
    keepPluginTools: config.keepPluginTools !== false,
    home,
  }

  // 1) 数据内核常驻：/webchat 前缀下的 HTTP 面（导入器 / 回传 API / 静态前端）。
  const kernel = createKernelServer(ctx, options)
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/webchat',
    handler: (req, res) => kernel(req, res),
  }), 'chat-bridge.kernel-routes')

  // 2) 回传桥接服务：全局 pre-step listener，按 agent 的 preset id 判定是否注入。
  //    工作模式（preset != chat-bridge）一律放行原消息，行为与未装本插件时一致。
  ctx.provide('chatBridge', createInjectService(ctx, options, kernel))

  // 3) 注册「聊天（网页记忆）」preset。
  //    普通 npm 插件必须在宿主代码里调用 ctx.agentPresets.register()；
  //    cordis.patch.yml 里写 agent-preset 那行只对 bundle 有效，对 npm 插件无效。
  //    注册表可能比本插件晚出现，用 inject 兜底；dispose 由本插件持有，卸载时注销。
  let disposePreset
  const declarePreset = async () => {
    if (disposePreset) return
    let registry
    try {
      registry = ctx.get('agentPresets')
    } catch {
      return // 该部署没有 preset 注册表，静默跳过，不影响其它功能
    }
    if (!registry || typeof registry.register !== 'function') return
    try {
      const dispose = await registry.register(presetDefinition)
      if (typeof dispose === 'function') disposePreset = dispose
      ctx.logger?.info?.(`chat-mode-bridge: preset "${presetDefinition.id}" declared — 选择「${presetDefinition.name}」开始聊天记忆模式`)
    } catch (error) {
      ctx.logger?.warn?.(`chat-mode-bridge: preset 注册失败: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  try { ctx.inject(['agentPresets'], () => { void declarePreset() }) } catch { void declarePreset() }
  ctx.effect(() => () => { if (typeof disposePreset === 'function') disposePreset() }, 'chat-bridge.preset-dispose')
}
