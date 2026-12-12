/**
 * 浏览器半边（动态插件 client half）。
 *
 * ⚠️ DSH 动态插件 client 半边由 cordis-client-runner 的 evaluator 执行，
 * 参数是固定闭包符号：React / console / styles / host / harness / setTimeout /
 * setInterval / clearTimeout / clearInterval / fetch / require / process / Buffer。
 * 其中 fetch 与 require 是 teaching trap（调用即抛错）；React 直接作为闭包符号传入。
 * 依据：dsh-upstream/packages/extensions/cordis-client-runner/src/client/evaluator.ts。
 *
 * 因此本文件：
 *   - 直接用闭包 React，不 require；UI 用原生元素，不依赖 primitives 模块；
 *   - 上传不调 fetch：按钮把 ZIP(base64) postMessage 给同源隐藏 iframe（bridge 页面），
 *     由 bridge 页面 fetch /webchat/api/import，再把结果 postMessage 回来；
 *   - inject: ['slots'] —— runner 里 inject 是服务门，空数组时拿不到 ctx.slots。
 *
 * 两件事：隐藏 iframe 承载真实 IndexedDB 数据桥；左下角输入框工具行
 * （conversation.input.left，list 型槽）加一个导入按钮。UI 任何环节失败
 * 都静默降级，不影响 iframe 数据桥。
 */
window.__ModuleLoader__.load({
  id: 'chat-mode-bridge',
  factory() {
    let frame = null

    function mountKernelFrame() {
      if (frame && frame.isConnected) return frame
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

    function ImportButton() {
      const h = React.createElement
      const [status, setStatus] = React.useState({ text: '', detail: '导入网页对话 ZIP', error: false })
      const [busy, setBusy] = React.useState(false)
      const fileRef = React.useRef(null)

      // 接收 bridge iframe 的导入回执（bridge 自身也上报 state，type 不同，互不干扰）。
      React.useEffect(() => {
        function onMessage(event) {
          if (event.origin && event.origin !== location.origin) return
          const data = event.data
          if (!data || data.source !== 'chat-bridge-kernel' || data.type !== 'chat-bridge-import-result') return
          setBusy(false)
          if (data.ok) {
            setStatus({
              text: '✓' + (data.messages || 0),
              detail: '已导入 ' + (data.sessions || 0) + ' 个会话 / ' + (data.messages || 0) + ' 条消息',
              error: false,
            })
          } else {
            setStatus({ text: '!', detail: '导入失败：' + (data.error || '未知错误'), error: true })
          }
        }
        window.addEventListener('message', onMessage)
        return () => window.removeEventListener('message', onMessage)
      }, [])

      async function upload(event) {
        const file = event.target.files && event.target.files[0]
        event.target.value = '' // 允许重复选同一个文件
        if (!file) return
        setBusy(true)
        setStatus({ text: '…', detail: '正在导入 ' + file.name, error: false })
        try {
          // FileReader 是普通浏览器 API，不在 evaluator 禁用名单里。
          const dataUrl = await new Promise((resolve, reject) => {
            const reader = new FileReader()
            reader.onload = () => resolve(reader.result)
            reader.onerror = () => reject(reader.error || new Error('read file failed'))
            reader.readAsDataURL(file)
          })
          const base64 = String(dataUrl).split(',')[1] || ''
          const target = mountKernelFrame()
          target.contentWindow.postMessage({
            source: 'chat-bridge-client',
            type: 'chat-bridge-import',
            name: file.name,
            base64,
          }, location.origin)
        } catch (err) {
          setBusy(false)
          setStatus({ text: '!', detail: '导入失败：' + (err && err.message || err), error: true })
        }
      }

      return h('span', {
        style: { display: 'inline-flex', alignItems: 'center', gap: 4 },
        title: status.detail,
      },
        h('input', {
          ref: fileRef,
          type: 'file',
          accept: '.zip,application/zip',
          style: { display: 'none' },
          onChange: upload,
        }),
        h('button', {
          type: 'button',
          disabled: busy,
          'aria-label': '导入网页对话 ZIP',
          style: {
            width: 28, height: 28, padding: 0, border: 'none', background: 'transparent',
            cursor: busy ? 'default' : 'pointer', display: 'inline-flex',
            alignItems: 'center', justifyContent: 'center', fontSize: 15,
          },
          onClick: () => { if (!busy && fileRef.current) fileRef.current.click() },
        }, '⇧'),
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
      // runner 的 service gate：不声明 slots 就拿不到 ctx.slots（v0.1.11 按钮不显示的根因）。
      inject: ['slots'],
      apply(ctx) {
        mountKernelFrame()
        try {
          if (React && ctx.slots) {
            ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
              name: 'conversation.input.left',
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
