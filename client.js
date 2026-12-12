/**
 * 浏览器半边：静态 client 模块（published protocol consumer）。
 *
 * 契约依据（不是动态插件闭包！）：
 *   - dsh-upstream/apps/web/tests/fixtures/plugins/fixture-input-extension/client.js
 *   - dsh-upstream/packages/client/modules/src/client/manifest.ts（ClientBundleRegistration）
 * 我们通过 package.json 的 dsh.client + exports["./client"] 分发，走
 * window.__ModuleLoader__.load({ id, factory(require) }) 静态模块路径：
 *   - factory 收到注入的 require，require('react') 是官方 fixture 的用法；
 *   - 返回 { inject: ['slots'], apply(ctx) }，inject 是服务门，空数组拿不到 ctx.slots；
 *   - cordis-client-runner/src/client/evaluator.ts 的闭包沙箱（禁 require/fetch）
 *     只适用于 agent 现场 define 的动态插件，与这里无关。
 *
 * 版本沿革：v0.1.11 输在 inject: []；v0.1.12 误按动态闭包写成裸 React
 * （静态 realm 没有这个变量），apply 第一行抛错被 catch 吞掉，图标仍不显示。
 * v0.1.13 回到官方 fixture 契约，并给 client 侧加落盘诊断。
 *
 * 两件事：隐藏 iframe 承载真实 IndexedDB 数据桥；左下角输入工具栏
 * （conversation.input.left，list 型槽）加「导入网页对话 ZIP」按钮。
 * 上传经 iframe postMessage 代理（bridge 页面调 /webchat/api/import）。
 * UI 任何环节失败都静默降级，不影响 iframe 数据桥。
 */
window.__ModuleLoader__.load({
  id: 'chat-mode-bridge',
  factory(require) {
    let frame = null
    let frameReady = false
    const pendingDiag = []

    /** client 侧诊断落盘（diagnostic.log）；fetch 不可用时退回 iframe 通道。 */
    function diag(stage, extra) {
      const event = Object.assign({ stage, at: Date.now() }, extra || {})
      try {
        const p = fetch('/webchat/api/client-diag', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(event),
        })
        if (p && typeof p.catch === 'function') p.catch(() => {})
      } catch {
        pendingDiag.push(event)
        flushDiag()
      }
    }

    function flushDiag() {
      if (!frameReady || !frame || !frame.contentWindow || pendingDiag.length === 0) return
      const events = pendingDiag.splice(0)
      try {
        frame.contentWindow.postMessage({
          source: 'chat-bridge-client',
          type: 'chat-bridge-client-diag',
          events,
        }, location.origin)
      } catch {
        pendingDiag.unshift(...events)
      }
    }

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
      frame.onload = function () { frameReady = true; flushDiag() }
      ;(document.body || document.documentElement).appendChild(frame)
      return frame
    }

    diag('factory', { hasRequire: typeof require === 'function' })

    // 官方 fixture 写法：factory(require) 里的 require('react')。
    let React = null
    try {
      React = require('react')
      diag('react', { ok: true })
    } catch (err) {
      diag('react', { ok: false, error: String(err && err.message || err) })
    }

    /** 导入成功后预填的引导语：短、可撤销、可直接改，不替用户发送。 */
    const PREFILL = '继续'

    function ImportButton(props) {
      const h = React.createElement
      const inputActions = props && props.inputActions
      const [status, setStatus] = React.useState({ text: '', detail: '导入网页对话 ZIP', error: false })
      const [busy, setBusy] = React.useState(false)
      const fileRef = React.useRef(null)

      React.useEffect(() => {
        diag('render', { slot: 'conversation.input.left' })
        function onMessage(event) {
          if (event.origin && event.origin !== location.origin) return
          const data = event.data
          if (!data || data.source !== 'chat-bridge-kernel' || data.type !== 'chat-bridge-import-result') return
          diag('import-result', { ok: !!data.ok, messages: data.messages || 0, error: data.error || null })
          setBusy(false)
          if (data.ok) {
            // 官方 inputActions：captureInsertion 带 draftRev，insertText 是 CAS，
            // 导入期间用户已开始编辑时会自动拒绝，绝不覆盖草稿。没有 submit 调用。
            let prefilled = false
            try {
              if (inputActions && typeof inputActions.insertText === 'function'
                && typeof inputActions.captureInsertion === 'function') {
                const span = inputActions.captureInsertion()
                prefilled = inputActions.insertText(PREFILL, span) === true
              }
            } catch { /* 预填失败不影响导入结果 */ }
            diag('prefill', { ok: prefilled })
            setStatus({
              text: '✓' + (data.messages || 0),
              detail: '已导入 ' + (data.sessions || 0) + ' 个会话 / ' + (data.messages || 0) + ' 条消息'
                + (prefilled ? ' · 已预填「继续」，发送后下一轮生效' : ' · 发送后下一轮生效'),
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
        diag('upload-start', { name: file.name, size: file.size || null })
        try {
          // FileReader 是普通浏览器 API，静态 client 模块 realm 可用。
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
          diag('upload-sent', { bytes: base64.length })
        } catch (err) {
          diag('upload-error', { error: String(err && err.message || err) })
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
      // 服务门：不声明 slots 就拿不到 ctx.slots（v0.1.11 按钮不显示的根因之一）。
      inject: ['slots'],
      apply(ctx) {
        mountKernelFrame()
        diag('apply', { hasSlots: Boolean(ctx.slots), hasReact: Boolean(React) })
        try {
          if (React && ctx.slots) {
            ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
              name: 'conversation.input.left',
              id: 'chat-bridge-import',
              order: 100,
              label: '导入网页对话',
            }, ImportButton))
            diag('slot-registered', { slot: 'conversation.input.left' })
          } else {
            diag('slot-skipped', { hasSlots: Boolean(ctx.slots), hasReact: Boolean(React) })
          }
        } catch (err) {
          diag('slot-error', { error: String(err && err.message || err) })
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
