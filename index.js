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

  // 2) 回传桥接服务：注册到 ctx，供 preset 里的 chat-bridge-inject 插件取用。
  //    pre-step listener 只对「聊天（网页记忆）」模式的 agent 生效（见 src/bridge.js 的模式判定）。
  ctx.provide('chatBridge', createInjectService(ctx, options, kernel))
}
