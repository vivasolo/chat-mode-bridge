/**
 * 浏览器半边（P0-1 补桥 + v0.1.11 导入按钮）。
 *
 * 两件事：
 *   1) 主框架里挂一个不可见的同源 iframe（/webchat/ → 极简 bridge 页面）：
 *      - 真实 IndexedDB（chat-mode-bridge v11）在浏览器进程里承载会话数据；
 *      - 定期把 IndexedDB 里的 active 历史回写 Node，成为回传优先源；
 *      - iframe 用 1x1、绝对定位、aria-hidden，纯后台运行，不参与布局。
 *   2) 在输入框发送按钮前的 `conversation.input.right`（list 型槽）加一个导入按钮：
 *      - 选 ZIP → POST /webchat/api/import（复用 Node 侧已有的解析器与历史库）；
 *      - saveSession 自动 setActive，bridge 轮询随后灌 IndexedDB 并回写，下一轮生效。
 *
 * 安全降级：React / primitives / slots 任一不可用，只保留数据桥，按钮不注册；
 * 桥故障时 Node 侧回退磁盘，功能不退化。不遮蔽 single 槽（不动已装插件的按钮）。
 */
window.__ModuleLoader__.load({
  id: 'chat-mode-bridge',
  factory(require) {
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

    // UI 依赖全部可选：任何一步失败都不能影响 iframe 数据桥（核心功能）。
    let React = null
    let Button = null
    let IconUploadOutlineRegular = null
    try {
      React = require('react')
      const primitives = require('@deepseek-ai/dsh-client-ui-primitives')
      Button = primitives.Button
      IconUploadOutlineRegular = primitives.IconUploadOutlineRegular
    } catch {
      React = null
    }

    function ImportButton() {
      const [status, setStatus] = React.useState({ text: '', detail: '导入网页对话 ZIP', error: false })
      const [busy, setBusy] = React.useState(false)
      const fileRef = React.useRef(null)
      const h = React.createElement

      async function upload(event) {
        const file = event.target.files && event.target.files[0]
        event.target.value = '' // 允许重复选同一个文件
        if (!file) return
        setBusy(true)
        setStatus({ text: '…', detail: '正在导入 ' + file.name, error: false })
        try {
          const bytes = await file.arrayBuffer()
          const res = await fetch('/webchat/api/import', {
            method: 'POST',
            headers: { 'content-type': 'application/zip' },
            body: bytes,
          })
          const data = await res.json()
          if (!res.ok || !data.ok) throw new Error(data.error || ('HTTP ' + res.status))
          setStatus({
            text: '✓' + data.messages,
            detail: '已导入 ' + data.sessions + ' 个会话 / ' + data.messages + ' 条消息：' + file.name,
            error: false,
          })
        } catch (err) {
          setStatus({ text: '!', detail: '导入失败：' + (err && err.message || err), error: true })
        } finally {
          setBusy(false)
        }
      }

      return h('span', {
        style: { display: 'inline-flex', alignItems: 'center', gap: 4 },
      },
        h('input', {
          ref: fileRef,
          type: 'file',
          accept: '.zip,application/zip',
          style: { display: 'none' },
          onChange: upload,
        }),
        h(Button, {
          disabled: busy,
          title: status.detail,
          'aria-label': '导入网页对话 ZIP',
          style: { width: 32, height: 32, padding: 0 },
          onClick: () => { if (!busy && fileRef.current) fileRef.current.click() },
        }, h(IconUploadOutlineRegular, { size: 16 })),
        status.text
          ? h('span', {
            role: 'status',
            title: status.detail,
            style: { fontSize: 11, color: status.error ? '#f66' : '#6c6' },
          }, status.text)
          : null,
      )
    }

    return {
      inject: [],
      apply(ctx) {
        mountKernelFrame()
        // list 型槽 additive 注册：新 id 不与任何已装插件的按钮竞争。
        try {
          if (React && Button && IconUploadOutlineRegular && ctx.slots) {
            ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
              name: 'conversation.input.right',
              id: 'chat-bridge-import',
              order: 100,
              label: '导入网页对话',
            }, ImportButton))
          }
        } catch {
          // UI 注册失败不影响数据桥。
        }
        return () => {
          frame?.remove()
          frame = null
        }
      },
    }
  },
})
