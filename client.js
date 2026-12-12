/**
 * 浏览器半边（P0-1 补桥后）。
 *
 * 与 chat-in-dsh 的关键区别：这里不注册任何可见面板 / 侧栏图标 / 会话菜单。
 * 只在主框架里挂一个不可见的同源 iframe（/webchat/ → 极简 bridge 页面）：
 *   - 真实 IndexedDB（chat-mode-bridge v11）在浏览器进程里承载会话数据；
 *   - 定期把 IndexedDB 里的 active 历史回写 Node，成为回传优先源；
 *   - 用户在 DSH 原生对话界面工作，看不到任何「界面套界面」。
 *
 * iframe 用 1x1、绝对定位、aria-hidden，纯后台运行；不参与布局、不抢焦点。
 * 桥故障时 Node 侧回退磁盘，功能不退化。
 */
window.__ModuleLoader__.load({
  id: 'chat-mode-bridge',
  factory() {
    let frame = null

    function mountKernelFrame() {
      if (frame?.isConnected) return frame
      frame = document.createElement('iframe')
      frame.src = '/webchat/'
      frame.title = 'chat-demo data kernel'
      frame.setAttribute('aria-hidden', 'true')
      frame.tabIndex = -1
      frame.style.cssText = [
        'position:absolute',
        'left:-9999px',
        'top:0',
        'width:1px',
        'height:1px',
        'opacity:0',
        'pointer-events:none',
        'border:0',
      ].join(';')
      ;(document.body || document.documentElement).appendChild(frame)
      return frame
    }

    return {
      inject: [],
      apply() {
        mountKernelFrame()
        return () => {
          frame?.remove()
          frame = null
        }
      },
    }
  },
})
