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

  // 3) 「聊天（网页记忆）」preset 的幂等兜底。
  //    正式声明在 cordis.patch.yml（官方 @deepseek-ai/dsh-agent-preset 行，与内置 5 个模式
  //    完全同款，能进新建会话的模式选择器）。这里只在该部署没走 patch 时补注册：
  //    先 list() 看 id 是否已存在——包括 broken 的旧声明——存在就不重复注册，避免
  //    "Duplicate agent preset" 把兜底路径也一起弄坏。
  //    注册表可能比本插件晚出现；ctx.inject 回调带的子上下文有 agentPresets 依赖，
  //    必须把它传下去，不能闭包里继续用外层 ctx。
  let disposePreset
  const declarePreset = async (serviceCtx) => {
    if (disposePreset) return
    const registry = serviceCtx?.get?.('agentPresets') ?? ctx.get?.('agentPresets')
    if (!registry || typeof registry.register !== 'function') return
    try {
      if (typeof registry.list === 'function') {
        const existing = await registry.list()
        if (existing.some((preset) => preset?.id === presetDefinition.id)) {
          ctx.logger?.info?.(`chat-mode-bridge: preset "${presetDefinition.id}" 已由 profile patch 声明，跳过重复注册`)
          return
        }
      }
      const dispose = await registry.register(presetDefinition)
      if (typeof dispose === 'function') disposePreset = dispose
      ctx.logger?.info?.(`chat-mode-bridge: preset "${presetDefinition.id}" declared — 选择「${presetDefinition.name}」开始聊天记忆模式`)
    } catch (error) {
      ctx.logger?.warn?.(`chat-mode-bridge: preset 注册失败: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  ctx.inject(['agentPresets'], (serviceCtx) => { void declarePreset(serviceCtx) })
  ctx.effect(() => () => { if (typeof disposePreset === 'function') disposePreset() }, 'chat-bridge.preset-dispose')
}
