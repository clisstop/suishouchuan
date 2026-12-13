import './style.css'
import { api, setCode, setDevice } from '../shared/api.js'
import { esc, fmtSize, toast as showToast } from '../shared/util.js'
import { compressImage } from '../shared/compress.js'
import { getDevice, saveDeviceName } from '../shared/device.js'

const $ = s => document.querySelector(s)

/* 本机身份：id 固定、名字可改，电脑端靠它区分是谁传的 */
const D = getDevice()
setDevice({ id: D.id, name: D.name })

const S = {
  rev: null,
  items: [],
  groups: [],
  pending: [],
  busy: false,
  stick: true,
  settings: {},
  scope: localStorage.getItem('ss_scope') === 'all' ? 'all' : 'me',
  selMode: false,
  sel: new Set(),
  imgs: [],
  vi: 0
}

const toast = showToast

/* 有的浏览器把网页画得比可见区域高：JS 拿到的 innerHeight/visualViewport 都正常，
   但底栏被底部导航栏盖在屏幕外。这个值让用户自己把底栏往上挪，存在本机。 */
const DOCK_OFFSET_KEY = 'ss_dock_offset'
/* 这类 WebView 自带底部导航栏会把网页盖掉一截，默认先上移 56px；右上角 ⚙ 可再调 */
const DEFAULT_DOCK_OFFSET = /wv\)|MiuiBrowser|MIBrowser/i.test(navigator.userAgent) ? 56 : 0
const getDockOffset = () => {
  try {
    const raw = localStorage.getItem(DOCK_OFFSET_KEY)
    if (raw === null) return DEFAULT_DOCK_OFFSET
    const n = Number(raw)
    return Number.isFinite(n) ? n : DEFAULT_DOCK_OFFSET
  } catch {
    return DEFAULT_DOCK_OFFSET
  }
}

/* 手机浏览器的地址栏会让 100vh / 100dvh 比真正能看见的区域高（vivo 这类内核尤其明显），
   直接量可视高度写进 --app-h，底栏就能一直贴在屏幕最下面；软键盘弹起时也会跟着缩 */
function syncViewport() {
  const vv = window.visualViewport
  const vvH = vv ? Math.round(vv.height) : 0
  const winH = window.innerHeight || 0
  // 取两者较小值：有些 WebView 里 visualViewport 会比真实可视区大 1~2px，取小避免多一点滚动
  const h = Math.min(vvH || winH, winH || vvH) || 0
  if (h > 0) {
    const cur = parseFloat(document.documentElement.style.getPropertyValue('--app-h')) || 0
    if (Math.abs(h - cur) >= 1) document.documentElement.style.setProperty('--app-h', h + 'px')
  }
  /* fixed 底栏要贴的是「此刻真正看得见」的那条底边：
     软键盘或浏览器工具栏挡住的部分 = 布局视口底边 - 可视视口底边 */
  const rawBottom = vv && winH ? winH - vv.offsetTop - vv.height : 0
  /* WebView 偶尔会报出离谱的 offsetTop，夹一下，保证底栏不会被顶到屏幕中间；
     用户手动上移量加在自动值之上 */
  const autoBottom = Math.max(0, Math.min(Math.round(rawBottom), Math.round(winH * 0.6)))
  const dockBottom = Math.min(winH * 0.8, autoBottom + getDockOffset())
  document.documentElement.style.setProperty('--dock-bottom', Math.round(dockBottom) + 'px')
  if (S.stick) requestAnimationFrame(() => stickBottom())
}
/* 停靠栏自身高度会随预览条/输入框变化，实时喂给 CSS，列表据此留白 */
const dockEl = $('#dock')
const syncDockHeight = () => {
  document.documentElement.style.setProperty('--dock-h', Math.round(dockEl.getBoundingClientRect().height) + 'px')
}
if (window.ResizeObserver) new ResizeObserver(syncDockHeight).observe(dockEl)
addEventListener('resize', syncDockHeight)
syncDockHeight()
let vpTimer = 0
function queueSyncViewport() {
  clearTimeout(vpTimer)
  vpTimer = setTimeout(syncViewport, 60)
}
/* 按可视高度铺满，避免手机上多出一条空白 */
syncViewport()
addEventListener('resize', queueSyncViewport)
addEventListener('orientationchange', () => setTimeout(syncViewport, 260))
if (window.visualViewport) {
  visualViewport.addEventListener('resize', queueSyncViewport)
  visualViewport.addEventListener('scroll', queueSyncViewport)
}

/* 有权限删全部吗：开发模式（--dev）或电脑端打开了开关 */
const allowAll = () => !!(S.settings.openDelete || S.settings.devMode)
const isMine = it => Boolean(it.dev) && it.dev === D.id
const canDel = it => allowAll() || isMine(it)

/* 当前筛选下要显示的条目（按 id 倒序，新→旧） */
const visible = () => (S.scope === 'all' ? S.items : S.items.filter(isMine))

/* ---------------- 时间显示 ---------------- */
const pad2 = n => String(n).padStart(2, '0')

function parseAt(s) {
  const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/)
  if (!m) return null
  return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])
}

const sameDay = (a, b) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()

function agoLabel(t, now) {
  const mins = Math.floor((now - t) / 60000)
  if (sameDay(t, now)) {
    if (mins < 1) return '刚刚'
    if (mins < 60) return mins + '分钟前'
    return Math.floor(mins / 60) + '小时前'
  }
  const d1 = new Date(now)
  d1.setDate(now.getDate() - 1)
  if (sameDay(t, d1)) return '昨天 ' + pad2(t.getHours()) + ':' + pad2(t.getMinutes())
  const d2 = new Date(now)
  d2.setDate(now.getDate() - 2)
  if (sameDay(t, d2)) return '前天 ' + pad2(t.getHours()) + ':' + pad2(t.getMinutes())
  return (
    t.getFullYear() +
    '-' + pad2(t.getMonth() + 1) + '-' + pad2(t.getDate()) +
    ' ' + pad2(t.getHours()) + ':' + pad2(t.getMinutes()) + ':' + pad2(t.getSeconds())
  )
}

/* 与上一条相差 2 分钟内不显示时间；每条都带设备名（自己的也显示） */
function stampOf(it, prev) {
  const t = parseAt(it.created_at)
  let label = ''
  if (t) {
    const p = prev ? parseAt(prev.created_at) : null
    const gap = p ? t - p : Infinity
    if (!(gap >= 0 && gap <= 120000)) label = agoLabel(t, new Date())
  }
  const who = isMine(it) ? D.name : it.device || '其他设备'
  return [label, who].filter(Boolean).join(' · ')
}

/* 只刷新时间文字，不重建列表（避免滚动位置跳动） */
function refreshStamps() {
  const list = visible().slice().reverse()
  let prev = null
  for (const it of list) {
    const el = document.querySelector(`.time[data-tid="${it.id}"]`)
    if (el) {
      const txt = stampOf(it, prev)
      if (el.textContent !== txt) el.textContent = txt
    }
    prev = it
  }
}

/* ---------------- 渲染 ---------------- */
function syncDeviceChip() {
  $('#devChip').textContent = D.name
}

function itemHtml(it, stamp) {
  const on = S.sel.has(it.id)
  const pick = `<div class="pick">${on ? '✓' : ''}</div>`
  const cls = `row${isMine(it) ? ' me' : ' other'}${on ? ' sel' : ''}${canDel(it) ? '' : ' locked'}`
  const time = `<div class="time" data-tid="${it.id}">${esc(stamp)}</div>`
  if (it.kind === 'image' && it.img) {
    /* pending：刚点发送、还在压缩/上传的图，气泡先出来，百分比画在图上 */
    if (it.pending) {
      return `<div class="${cls}" data-id="${it.id}">${pick}<div class="imgwrap">
        <img src="${it.img}" alt="" draggable="false" />
        <div class="pg"><b>0%</b><span class="st">${esc(it.stage || '压缩中')}</span><i style="width:0%"></i></div>
        ${time}</div></div>`
    }
    return `<div class="${cls}" data-id="${it.id}">${pick}<div class="imgwrap" data-zoom="${it.img}">
      <img src="${it.img}" loading="lazy" data-zoom="${it.img}" alt="" draggable="false" />
      ${time}</div></div>`
  }
  if (it.kind === 'file') {
    const nm = esc(it.name || '文件')
    const href = it.file || ''
    return `<div class="${cls}" data-id="${it.id}">${pick}<div class="filecard${it.pending ? ' pend' : ''}">
      <b class="ficon">${esc(extOf(it.name))}</b>
      <span class="fmeta">${href
        ? `<a class="fname" href="${esc(href)}" download="${nm}" target="_blank" rel="noreferrer">${nm}</a>`
        : `<span class="fname">${nm}</span>`}
        <em>${it.size ? fmtSize(it.size) : ''}</em></span>
      ${it.pending ? `<div class="pg"><b>0%</b><span class="st">${esc(it.stage || '上传中')}</span><i style="width:0%"></i></div>` : ''}
      ${time}</div></div>`
  }
  if (it.kind === 'link') {
    return `<div class="${cls}" data-id="${it.id}">${pick}<div class="bubble link">
      <a class="lnk" href="${esc(it.content)}" target="_blank" rel="noreferrer">${esc(it.content)}</a>
      ${time}</div></div>`
  }
  return `<div class="${cls}" data-id="${it.id}">${pick}<div class="bubble">${esc(it.content)}
    ${time}</div></div>`
}

function renderList(forceBottom = false) {
  const box = $('#list')
  const stick = forceBottom || S.stick
  const rows = visible()
  // 查看器顺序按时间正序，和列表从上到下一致（还在压缩的气泡先不算，等真图入库）
  S.imgs = rows
    .slice()
    .reverse()
    .filter(it => it.kind === 'image' && it.img && !it.pending)
    .map(it => it.img)

  syncSelUi()

  if (!rows.length) {
    box.innerHTML = S.scope === 'me'
      ? `<div class="empty"><b>还没有你自己发的内容</b>上面输入文字，或点 ＋ 选文件发送<br>顶部下拉切到「全部」能看所有人的</div>`
      : `<div class="empty"><b>还没有内容</b>在上面输入文字，或点 ＋ 选文件发送</div>`
    hideTip()
    return
  }

  const chrono = rows.slice().reverse()
  const html = []
  let prev = null
  for (const it of chrono) {
    html.push(itemHtml(it, stampOf(it, prev)))
    prev = it
  }
  box.innerHTML = html.join('')

  const toBottom = () => {
    box.scrollTop = box.scrollHeight
  }

  if (stick) {
    toBottom()
    requestAnimationFrame(toBottom)
    setTimeout(toBottom, 90)
    hideTip()
  }

  box.querySelectorAll('img[data-zoom]').forEach(img => {
    img.addEventListener(
      'load',
      () => {
        if (S.stick) toBottom()
      },
      { once: true }
    )
  })
}

function showTip() {
  $('#newtip').classList.add('on')
}
function hideTip() {
  $('#newtip').classList.remove('on')
}

async function refresh(force = false) {
  if (S.busy) return
  try {
    const d = await api.state({ view: 'all', rev: force ? null : S.rev })
    $('#dot').className = 'live'
    if (d.unchanged) return
    const prevTop = visible()[0]
    const oldMax = prevTop ? prevTop.id : 0
    S.rev = d.rev
    S.items = d.items
    S.groups = d.groups

    // 选中项只保留当前筛选下还看得见的
    const ids = new Set(visible().map(i => i.id))
    S.sel = new Set([...S.sel].filter(id => ids.has(id)))

    S.settings = d.settings || {}

    renderList(force)

    const top = visible()[0]
    const newMax = top ? top.id : 0
    if (!force && !S.stick && newMax > oldMax) showTip()
  } catch (e) {
    if (e.needCode) $('#codebox').classList.add('on')
    else $('#dot').className = 'off'
  }
}

/* ---------------- 图片压缩（PNG 无损重编码 / JPEG mozjpeg 高质量） ---------------- */
let pendingSeq = 0

/* 预览条里那张图的进度显示（只改文字/宽度，不重建 DOM） */
function paintProgress(job) {
  const el = document.querySelector(`#preview [data-k="${job.k}"]`)
  if (!el) return
  const pct = Math.max(0, Math.min(99, Math.round(job.progress)))
  const num = el.querySelector('.pg b')
  if (num) num.textContent = pct + '%'
  const bar = el.querySelector('.pg i')
  if (bar) bar.style.width = pct + '%'
  const sz = el.querySelector('.sz')
  if (sz) sz.textContent = job.stage || '压缩中'
}

/* 压缩没跑完时发送键变灰，避免点了没反应 */
function syncSendState() {
  if (S.busy) return
  const btn = $('#send')
  const compressing = S.pending.some(x => x.ph)
  btn.disabled = compressing
  btn.textContent = compressing ? '压缩中' : '发送'
}

/* 聊天框里那条气泡自己的进度（压缩是在点发送之后、气泡已经在列表里时跑的） */
function paintRow(it) {
  const el = document.querySelector(`.row[data-id="${it.id}"] .pg`)
  if (!el) return
  const pct = Math.max(0, Math.min(100, Math.round(it.progress)))
  const b = el.querySelector('b')
  if (b) b.textContent = pct + '%'
  const bar = el.querySelector('i')
  if (bar) bar.style.width = pct + '%'
  const st = el.querySelector('.st')
  if (st) st.textContent = it.stage || ''
}

function localStamp(ms) {
  const d = new Date(ms)
  return (
    d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
    ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds())
  )
}

/* 压缩失败时的兜底：原图直接转 base64 */
function fileToRaw(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader()
    fr.onload = () => {
      const s = String(fr.result || '')
      const i = s.indexOf(',')
      resolve({
        data: i >= 0 ? s.slice(i + 1) : '',
        mime: file.type || 'image/jpeg',
        before: file.size || 0,
        after: file.size || 0
      })
    }
    fr.onerror = () => reject(new Error('读不出文件'))
    fr.readAsDataURL(file)
  })
}

/* base64 → Blob，单张上传用 */
function b64ToBlob(b64, mime) {
  const bin = atob(b64 || '')
  const len = bin.length
  const u8 = new Uint8Array(len)
  for (let i = 0; i < len; i++) u8[i] = bin.charCodeAt(i)
  return new Blob([u8], { type: mime || 'image/jpeg' })
}

/* ---------------- 压缩 Worker（界面不卡的关键） ----------------
 * 压缩本身放到 Worker 里跑：解码、缩放、重编码、转二进制都不占主线程，
 * 点发送后气泡立刻出现，进度条照样走，页面能继续滚动、打字。
 * Worker 起不来（旧内核）就退回主线程压缩，再不行就原图直发。
 */
let zipWorker = null
let zipBroken = false
let zipSeq = 0
const zipJobs = new Map()

function getZipWorker() {
  if (zipWorker || zipBroken) return zipWorker
  try {
    zipWorker = new Worker(new URL('../shared/compress.worker.js', import.meta.url), { type: 'module' })
    zipWorker.onmessage = ev => {
      const m = ev.data || {}
      const job = zipJobs.get(m.id)
      if (!job) return
      if (m.error) {
        clearTimeout(job.to)
        zipJobs.delete(m.id)
        job.reject(new Error(m.error))
        return
      }
      if (m.done) {
        clearTimeout(job.to)
        zipJobs.delete(m.id)
        job.resolve({
          blob: new Blob([m.buf], { type: m.mime || 'image/jpeg' }),
          mime: m.mime,
          before: m.before,
          after: m.after
        })
        return
      }
      if (job.onProgress) {
        try {
          job.onProgress(m.p || 0, m.label || '')
        } catch {}
      }
    }
    zipWorker.onerror = () => {
      zipBroken = true
      zipWorker = null
      zipJobs.forEach(j => {
        clearTimeout(j.to)
        j.reject(new Error('worker 挂了'))
      })
      zipJobs.clear()
    }
  } catch {
    zipBroken = true
    zipWorker = null
  }
  return zipWorker
}

function compressInWorker(file, onProgress) {
  const w = getZipWorker()
  if (!w) return Promise.reject(new Error('没有 worker'))
  const id = ++zipSeq
  return new Promise((resolve, reject) => {
    const to = setTimeout(() => {
      zipJobs.delete(id)
      reject(new Error('压缩超时'))
    }, 180000)
    zipJobs.set(id, { resolve, reject, onProgress, to })
    try {
      w.postMessage({ id, file })
    } catch (e) {
      clearTimeout(to)
      zipJobs.delete(id)
      reject(e)
    }
  })
}

/* 外部只管调这个：优先 Worker，失败退回主线程，再失败原图 */
async function compressFile(file, onProgress) {
  try {
    return await compressInWorker(file, onProgress)
  } catch {
    try {
      const r = await compressImage(file, onProgress)
      return { blob: b64ToBlob(r.data, r.mime), mime: r.mime, before: r.before, after: r.after }
    } catch {
      return { blob: file, mime: file.type || 'application/octet-stream', before: file.size || 0, after: file.size || 0 }
    }
  }
}

/* 单个文件上传到 /api/upload，xhr.upload.onprogress 给真实进度；文件名放 header，服务端靠它取扩展名 */function uploadImage(blob, filename, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', '/api/upload')
    xhr.setRequestHeader('Content-Type', blob.type || 'application/octet-stream')
    xhr.setRequestHeader('X-Device-Id', D.id)
    try {
      xhr.setRequestHeader('X-File-Name', encodeURIComponent(String(filename || 'file')))
    } catch {}
    xhr.timeout = 600000
    xhr.upload.onprogress = e => {
      if (onProgress && e.lengthComputable && e.total) onProgress(Math.min(1, e.loaded / e.total))
    }
    xhr.onload = () => {
      let r = {}
      try {
        r = JSON.parse(xhr.responseText || '{}')
      } catch {}
      if (xhr.status === 200 && r.ok) resolve(r)
      else reject(new Error(r.error || '上传失败 ' + xhr.status))
    }
    xhr.onerror = () => reject(new Error('网络断了'))
    xhr.ontimeout = () => reject(new Error('上传超时'))
    xhr.send(blob)
  })
}

/* 选文件：图片走压缩，其它原样传；一口气全收下，选完就能点发送 */
async function addFiles(files) {
  const list = [...files]
  if (!list.length) return
  const room = Math.max(0, 9 - S.pending.length)
  if (!room) return toast('最多 9 个，先发掉或删掉几个')
  const use = list.slice(0, room)
  if (list.length > room) toast(`最多 9 个，这次只取了 ${room} 个`)

  use.forEach(f => {
    const img = f.type.startsWith('image/')
    S.pending.push({
      k: ++pendingSeq,
      file: f,
      img,
      name: f.name || '文件',
      mime: f.type || '',
      url: img ? URL.createObjectURL(f) : '',
      before: f.size || 0
    })
  })
  renderPreview()
  syncSendState()
}

/* ---------------- 待发文件 ---------------- */
function renderPreview() {
  const p = $('#preview')
  if (!S.pending.length) {
    p.classList.remove('on')
    p.innerHTML = ''
    return
  }
  p.classList.add('on')
  p.innerHTML =
    `<div class="pcnt">${S.pending.length}/9</div>` +
    S.pending
    .map(
      (x, i) => x.img
        ? `<div class="p" data-k="${x.k}"><img src="${x.url}" alt="" />
      <span class="x" data-rm="${i}">✕</span>
      <div class="sz">${x.before ? fmtSize(x.before) : ''}</div></div>`
        : `<div class="p pf" data-k="${x.k}"><b>${esc(extOf(x.name))}</b><em>${esc(clipName(x.name))}</em>
      <span class="x" data-rm="${i}">✕</span>
      <div class="sz">${x.before ? fmtSize(x.before) : ''}</div></div>`
    )
    .join('') +
    (S.pending.length < 9 ? `<button class="padd" data-add="1">＋<span>再加</span></button>` : '')
}

/* 文件名太长时中间省略，只留前 8 后 4 */
function clipName(n) {
  const s = String(n || '文件')
  return s.length > 14 ? s.slice(0, 8) + '…' + s.slice(-4) : s
}
function extOf(n) {
  const m = String(n || '').match(/\.([a-z0-9]{1,5})$/i)
  return (m ? m[1] : 'file').toUpperCase()
}

$('#preview').addEventListener('click', e => {
  if (e.target.closest('[data-add]')) {
    /* 系统选择器一次只让选一张时，点这里继续挑，攒在一起发 */
    $('#file').click()
    return
  }
  const rm = e.target.closest('[data-rm]')
  if (!rm) return
  S.pending.splice(Number(rm.dataset.rm), 1)
  renderPreview()
  syncSendState()
})

/* ---------------- 发送 ---------------- */
async function send() {
  if (S.busy) return

  const text = $('#txt').value.trim()
  const pics = S.pending.slice()
  if (!text && !pics.length) return

  S.busy = true
  const btn = $('#send')
  btn.disabled = true
  btn.textContent = '…'

  /* 每个文件先在聊天框里占一个气泡，压缩/上传的百分比就画在这条气泡上 */
  const base = Date.now()
  const tmps = pics.map((p, i) => ({
    id: 'tmp' + p.k,
    kind: p.img ? 'image' : 'file',
    img: p.url,
    file: '',
    name: p.name,
    mime: p.mime,
    size: p.before,
    pending: true,
    progress: 0,
    stage: '排队中',
    content: i === 0 ? text : '',
    device: D.name,
    dev: D.id, /* isMine 认的是 dev，写错名字会让这条气泡被「只看自己」过滤掉，看着就像点了没反应 */
    devId: D.id,
    created_at: localStamp(base + i * 1000),
    _file: p.file
  }))

  const outImg = []
  const outFile = []
  try {
    /* 先把气泡铺到聊天框里（放在 try 里，万一渲染出错也不会把发送键卡在「…」） */
    if (tmps.length) {
      S.items = [...tmps.slice().reverse(), ...S.items]
      renderList(true)
      requestAnimationFrame(() => stickBottom())
      /* 先让浏览器把气泡画出来，再开始压缩/上传，点发送就是「立刻出现」 */
      await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)))
    }

    for (let i = 0; i < tmps.length; i++) {
      const it = tmps[i]
      const isImg = it.kind === 'image'
      /* 位图才重编码；SVG/GIF 这类原样传，免得把矢量图或动画压坏 */
      const canZip = /^image\/(jpeg|jpg|png|webp|bmp|heic|heif)$/i.test(it.mime || '')
      /* 只有位图才压缩；其它文件原样上传 */
      it.stage = canZip ? '压缩' : '待上传'

      let blob
      let before = it._file.size || 0
      let after = 0
      if (canZip) {
        /* 压缩在 Worker 里跑，主线程只更新这条气泡上的百分比 */
        it.stage = '压缩'
        paintRow(it)
        try {
          const r = await compressFile(it._file, (p, label) => {
            it.progress = Math.max(it.progress, Math.min(90, p))
            if (label) it.stage = label
            paintRow(it)
          })
          blob = r.blob
          after = blob.size || 0
        } catch (e) {
          console.warn('压缩失败，原图发送', e)
          blob = it._file
          after = before
          it.stage = '原图发送'
        }

        it.progress = 100
        it.stage = '压缩完成'
        paintRow(it)

        /* 换成压好的图（blob url，别把几 MB 的 base64 堆在 DOM 里） */
        if (blob && blob !== it._file) {
          const preview = URL.createObjectURL(blob)
          it._blobUrl = preview
          const img = document.querySelector(`.row[data-id="${it.id}"] .imgwrap img`)
          if (img) img.src = preview
        }
      } else {
        blob = it._file
        after = blob.size || 0
      }

      /* 单张上传，浏览器能报真实进度，不再是一坨大 JSON 卡在那里 */
      it.progress = 0
      it.stage = '上传 0%'
      paintRow(it)
      /* 局域网传得太快，真回调可能只来一两下：把真进度当目标，显示的百分比匀速往上爬，别 8% 一下跳 100% */
      let shown = 0
      let target = 6
      let fin = false
      const t0 = Date.now()
      const upTick = () => {
        const cap = fin ? 96 : 90
        if (target < cap) target = Math.min(cap, target + 6)
        if (shown < target) {
          shown = Math.min(target, shown + Math.max(3, (target - shown) * 0.22))
          it.progress = shown
          it.stage = '上传 ' + Math.round(shown) + '%'
          paintRow(it)
        }
      }
      const upTimer = setInterval(upTick, 90)
      upTick()
      let up
      try {
        up = await uploadImage(blob, it.name, ratio => {
          target = Math.max(target, Math.min(96, ratio * 100))
        })
      } finally {
        clearInterval(upTimer)
      }
      /* 传完了但显示还停在低位时，用几帧补到 100，别从 3% 直接跳「已上传」 */
      fin = true
      while (shown < 96) {
        upTick()
        await new Promise(r => setTimeout(r, 80))
        if (Date.now() - t0 > 1500) break
      }
      it.progress = 100
      it.stage = '已上传'
      paintRow(it)
      const rest = 620 - (Date.now() - t0)
      if (rest > 0) await new Promise(r => setTimeout(r, rest))

      const rec = { name: up.name, size: up.size }
      if (isImg) outImg.push({ ...rec, before, after })
      else outFile.push({ ...rec, orig: it.name, mime: up.mime || it.mime, before, after })
    }

    const payload = { text, gid: 0, sender: D.name }
    if (outImg.length && outFile.length) {
      payload.kind = 'image'
      payload.images = outImg
      payload.files = outFile
    } else if (outImg.length) {
      payload.kind = 'image'
      payload.images = outImg
    } else if (outFile.length) {
      payload.kind = 'file'
      payload.files = outFile
    } else {
      payload.kind = /^https?:\/\/\S+$/.test(text) ? 'link' : 'text'
    }

    const res = await api.send(payload)
    if (!res.ok) throw new Error(res.error || '发送失败')

    $('#txt').value = ''
    autoGrow()
    pics.forEach(p => {
      try {
        URL.revokeObjectURL(p.url)
      } catch {}
    })
    S.pending = []
    renderPreview()
    dropTmp(tmps)
    tmps.forEach(it => {
      if (it._blobUrl) {
        try { URL.revokeObjectURL(it._blobUrl) } catch {}
      }
    })

    const saved = [...outImg, ...outFile].reduce((n, x) => n + Math.max(0, (x.before || 0) - (x.after || 0)), 0)
    toast(saved > 0 ? `已发送，省了 ${fmtSize(saved)}` : '已发送')
    setTimeout(() => refresh(true), 60)
  } catch (e) {
    dropTmp(tmps)
    renderList(true)
    toast(e.needCode ? '请先输入访问码' : '发送失败：' + e.message)
  } finally {
    S.busy = false
    btn.disabled = false
    btn.textContent = '发送'
    syncSendState()
  }
}

function dropTmp(list) {
  list.forEach(t => {
    const i = S.items.indexOf(t)
    if (i >= 0) S.items.splice(i, 1)
  })
}

function autoGrow() {
  const t = $('#txt')
  t.style.height = 'auto'
  t.style.height = Math.min(t.scrollHeight, 110) + 'px'
}

$('#send').onclick = send
$('#txt').addEventListener('input', autoGrow)
$('#txt').addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    send()
  }
})

/* ＋ 只用一个 input：multiple 能不能多选由系统选择器决定；?img=1 可强制进相册 */
if (new URLSearchParams(location.search).has('img')) $('#file').setAttribute('accept', 'image/*')
$('#pic').onclick = () => $('#file').click()

async function takeFiles(e) {
  // 先把文件抓成数组：随后把 value 清空会清掉 FileList，导致后面拿不到文件
  const files = [...(e.target.files || [])]
  e.target.value = ''
  await addFiles(files)
}
$('#file').onchange = takeFiles

$('#txt').addEventListener('paste', async e => {
  const items = [...(e.clipboardData?.items || [])]
  const imgs = items.filter(i => i.type.startsWith('image/'))
  if (!imgs.length) return
  e.preventDefault()
  const files = imgs.map(i => i.getAsFile()).filter(Boolean)
  await addFiles(files)
})

/* 顶部筛选：自己（默认）/ 全部 */
$('#scope').addEventListener('change', e => {
  S.scope = e.target.value === 'all' ? 'all' : 'me'
  localStorage.setItem('ss_scope', S.scope)
  S.sel.clear()
  S.stick = true
  renderList(true)
})

/* 本机名字：点顶部小标签就能改，电脑端会显示它 */
$('#devChip').addEventListener('click', () => {
  $('#renameInput').value = D.name
  $('#rename').classList.add('on')
})

$('#renameCancel').onclick = () => $('#rename').classList.remove('on')

$('#renameOk').onclick = () => {
  const v = saveDeviceName($('#renameInput').value)
  if (!v) return toast('名字不能为空')
  D.name = v
  setDevice({ id: D.id, name: D.name })
  syncDeviceChip()
  $('#rename').classList.remove('on')
  toast('已改名：' + v)
}

/* 底栏位置校准：滑到刚好露出输入框和发送键即可 */
const cfgSheet = $('#cfg')
$('#cfgBtn').onclick = () => {
  const v = getDockOffset()
  $('#dockOffset').value = v
  $('#dockOffsetVal').textContent = v + 'px'
  cfgSheet.classList.add('on')
}
$('#dockOffset').addEventListener('input', e => {
  $('#dockOffsetVal').textContent = e.target.value + 'px'
})
cfgSheet.addEventListener('click', e => {
  const btn = e.target.closest('[data-cfg]')
  if (!btn) return cfgSheet.classList.remove('on')
  const act = btn.dataset.cfg
  cfgSheet.classList.remove('on')
  if (act === 'cancel') return
  try {
    if (act === 'auto') localStorage.removeItem(DOCK_OFFSET_KEY)
    else localStorage.setItem(DOCK_OFFSET_KEY, String(Number($('#dockOffset').value) || 0))
  } catch {}
  syncViewport()
  toast(act === 'auto' ? '已恢复自动' : '底栏已上移')
})

$('#list').addEventListener('click', e => {
  if (longPressed) {
    longPressed = false
    return
  }
  const row = e.target.closest('.row[data-id]')
  if (S.selMode) {
    if (row) toggleSel(Number(row.dataset.id))
    return
  }
  const z = e.target.closest('[data-zoom]')
  if (!z) return
  openViewer(z.dataset.zoom)
})

/* ---------------- 图片查看器：左右切换 ---------------- */
function openViewer(src) {
  const i = S.imgs.indexOf(src)
  if (i < 0) {
    S.imgs = [src]
    S.vi = 0
  } else {
    S.vi = i
  }
  drawViewer()
  $('#mask').classList.add('on')
}

function drawViewer() {
  const n = S.imgs.length
  $('#maskimg').src = S.imgs[S.vi] || ''
  $('#mvCnt').textContent = n > 1 ? `${S.vi + 1} / ${n}` : ''
  $('#mvPrev').classList.toggle('off', S.vi <= 0)
  $('#mvNext').classList.toggle('off', S.vi >= n - 1)
}

function stepViewer(d) {
  const n = S.imgs.length
  if (n < 2) return
  const v = S.vi + d
  if (v < 0 || v > n - 1) return
  S.vi = v
  drawViewer()
}

function closeViewer() {
  $('#mask').classList.remove('on')
  $('#maskimg').src = ''
}

/* 保存图片：先 fetch 成 blob 再 a[download]，比直接跳转稳；
   个别 WebView 不认 download，就退回到新标签页打开，那边能长按保存 */
function saveName(url) {
  const ext = (String(url).match(/\.([a-z0-9]{2,4})(?:\?|$)/i) || [0, 'jpg'])[1]
  const d = new Date()
  const p = n => String(n).padStart(2, '0')
  return `随手传-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.${ext}`
}

async function saveImage(url) {
  if (!url) return
  const name = saveName(url)
  try {
    const res = await fetch(url, { cache: 'force-cache' })
    if (!res.ok) throw new Error('HTTP ' + res.status)
    const blob = await res.blob()
    const objUrl = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = objUrl
    a.download = name
    a.rel = 'noopener'
    a.style.display = 'none'
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(objUrl), 8000)
    toast('已保存：' + name)
  } catch (e) {
    /* 拿不到二进制（或跨域）就开新页，让浏览器自己处理下载/长按保存 */
    window.open(url, '_blank')
    toast('浏览器不支持直接存，已打开图片，长按可保存')
  }
}

$('#mvSave').onclick = e => {
  e.stopPropagation()
  saveImage(S.imgs[S.vi])
}

$('#mvPrev').onclick = e => {
  e.stopPropagation()
  stepViewer(-1)
}
$('#mvNext').onclick = e => {
  e.stopPropagation()
  stepViewer(1)
}
$('#mvClose').onclick = e => {
  e.stopPropagation()
  closeViewer()
}
$('#mask').onclick = e => {
  // 图片本身设了 pointer-events:none（防长按弹浏览器菜单），所以用坐标判断点在不在图上
  const r = $('#maskimg').getBoundingClientRect()
  const onImg =
    e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom
  if (onImg) return
  closeViewer()
}

/* 左右滑动换图 */
let vx = 0
let vy = 0
$('#mask').addEventListener(
  'touchstart',
  e => {
    vx = e.touches[0].clientX
    vy = e.touches[0].clientY
  },
  { passive: true }
)
$('#mask').addEventListener(
  'touchend',
  e => {
    const dx = e.changedTouches[0].clientX - vx
    const dy = e.changedTouches[0].clientY - vy
    if (Math.abs(dx) < 45 || Math.abs(dx) < Math.abs(dy)) return
    stepViewer(dx < 0 ? 1 : -1)
  },
  { passive: true }
)

$('#codeOk').onclick = () => {
  setCode($('#codeInput').value)
  $('#codebox').classList.remove('on')
  refresh(true)
}

/* 贴底逻辑：在底部就跟随新消息，往上翻不会被拉回去 */
const listEl = $('#list')
listEl.addEventListener(
  'scroll',
  () => {
    S.stick = listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight < 90
    if (S.stick) hideTip()
  },
  { passive: true }
)

function stickBottom() {
  if (!S.stick) return
  listEl.scrollTop = listEl.scrollHeight
  hideTip()
}

$('#newtip').onclick = () => {
  S.stick = true
  listEl.scrollTop = listEl.scrollHeight
  hideTip()
}

/* ---------------- 长按菜单：复制 / 删除 ---------------- */
const sheet = $('#sheet')
let sheetItem = null
let pressTimer = null
let pressStart = null
let longPressed = false

function openSheet(id) {
  const it = S.items.find(i => i.id === id)
  if (!it) return
  sheetItem = it
  const isImg = it.kind === 'image'
  const ok = canDel(it)
  $('#sheetTip').textContent = !ok
    ? (it.device || '别的设备') + ' 传的，只能在电脑上删'
    : isImg
      ? '图片' + (it.content ? '：' + it.content.slice(0, 20) : '')
      : (it.content || '').slice(0, 40)
  const copyBtn = $('#sheet [data-sheet="copy"]')
  copyBtn.style.display = isImg && !it.content ? 'none' : 'block'
  copyBtn.textContent = isImg ? '复制说明文字' : '复制文字'
  $('#sheet [data-sheet="save"]').style.display = isImg && it.img ? 'block' : 'none'
  $('#sheet [data-sheet="del"]').style.display = ok ? 'block' : 'none'
  sheet.classList.add('on')
  if (navigator.vibrate) navigator.vibrate(12)
}

function closeSheet() {
  sheet.classList.remove('on')
  sheetItem = null
}

const endPress = () => {
  clearTimeout(pressTimer)
  pressStart = null
}

listEl.addEventListener('pointerdown', e => {
  if (S.selMode) return
  const row = e.target.closest('.row[data-id]')
  if (!row) return
  longPressed = false
  pressStart = { x: e.clientX, y: e.clientY }
  clearTimeout(pressTimer)
  pressTimer = setTimeout(() => {
    longPressed = true
    openSheet(Number(row.dataset.id))
  }, 460)
})

listEl.addEventListener('pointermove', e => {
  if (!pressStart) return
  if (Math.abs(e.clientX - pressStart.x) > 8 || Math.abs(e.clientY - pressStart.y) > 8) endPress()
})

listEl.addEventListener('pointerup', endPress)
listEl.addEventListener('pointercancel', endPress)
listEl.addEventListener('pointerleave', endPress)

listEl.addEventListener('contextmenu', e => {
  const row = e.target.closest('.row[data-id]')
  if (!row) return
  e.preventDefault()
  openSheet(Number(row.dataset.id))
})

/* 图片上长按，浏览器会弹自己的菜单（保存图片 / 在新标签页打开），列表和大图查看器里都关掉 */
document.addEventListener(
  'contextmenu',
  e => {
    if (e.target.closest('.row[data-id], #mask, .bubble, .imgwrap') || e.target.tagName === 'IMG') {
      e.preventDefault()
    }
  },
  { passive: false }
)

sheet.addEventListener('click', async e => {
  const btn = e.target.closest('[data-sheet]')
  if (!btn) return closeSheet()

  const act = btn.dataset.sheet
  if (act === 'cancel') return closeSheet()

  const it = sheetItem
  if (!it) return closeSheet()

  if (act === 'save') {
    closeSheet()
    saveImage(it.img)
    return
  }

  if (act === 'copy') {
    const text = it.content || location.origin + it.img
    try {
      await navigator.clipboard.writeText(text)
      toast('已复制')
    } catch {
      toast('复制失败，请长按文字手动选择')
    }
    closeSheet()
    return
  }

  if (act === 'del') {
    closeSheet()
    if (!confirm('删除这条消息？删除后不可恢复，图片文件也会一起删掉。')) return
    const r = await api.remove([it.id])
    if (r.ok && r.count) {
      toast('已删除')
      refresh(true)
    } else {
      toast(r.error || (r.denied ? '这条不是你传的，删不了' : '删除失败'))
    }
  }
})

/* ---------------- 多选 ---------------- */
function syncSelUi() {
  document.body.classList.toggle('selmode', S.selMode)
  $('#selBtn').textContent = '多选'
  $('#selBtn').classList.toggle('on', S.selMode)
  const n = S.sel.size
  $('#selCnt').textContent = n
  const minable = visible().filter(i => canDel(i))
  const all = minable.length > 0 && n === minable.length
  $('#actAll').textContent = all ? '取消全选' : '全选'
}

function setSelMode(on) {
  S.selMode = on
  if (!on) S.sel.clear()
  syncSelUi()
  renderList()
}

function toggleSel(id) {
  const it = S.items.find(i => i.id === id)
  if (!it) return
  if (!canDel(it)) {
    toast('这台设备传的内容只能在电脑上删')
    return
  }
  S.sel.has(id) ? S.sel.delete(id) : S.sel.add(id)
  const row = $(`.row[data-id="${id}"]`)
  if (row) {
    const on = S.sel.has(id)
    row.classList.toggle('sel', on)
    row.querySelector('.pick').textContent = on ? '✓' : ''
  }
  syncSelUi()
}

$('#selBtn').onclick = () => setSelMode(!S.selMode)

$('#actbar').addEventListener('click', async e => {
  const btn = e.target.closest('[data-act]')
  if (!btn) return
  const act = btn.dataset.act
  const ids = [...S.sel]

  if (act === 'exit') return setSelMode(false)

  if (act === 'all') {
    const mine = visible().filter(i => canDel(i)).map(i => i.id)
    if (ids.length && ids.length === mine.length) S.sel.clear()
    else {
      S.sel.clear()
      mine.forEach(id => S.sel.add(id))
    }
    syncSelUi()
    renderList()
    return
  }

  if (!ids.length) return toast('先选中内容')

  if (act === 'del') {
    if (!confirm(`删除选中的 ${ids.length} 条？图片文件一并删除，不可恢复。`)) return
    const r = await api.remove(ids)
    if (r.ok) {
      if (r.denied) toast(`删了 ${r.count} 条，${r.denied} 条不是你传的没删掉`)
      else toast('已删除 ' + r.count + ' 条')
      S.sel.clear()
      setSelMode(false)
    } else {
      toast(r.error || '删除失败')
    }
  }
})

/* 下拉刷新 */
let startY = 0
let pulling = false
document.addEventListener(
  'touchstart',
  e => {
    if ($('#list').scrollTop <= 0) {
      startY = e.touches[0].clientY
      pulling = true
    }
  },
  { passive: true }
)
document.addEventListener(
  'touchend',
  e => {
    if (pulling && e.changedTouches[0].clientY - startY > 90) {
      refresh(true)
      toast('已刷新')
    }
    pulling = false
  },
  { passive: true }
)

refresh(true)
syncDeviceChip()
$('#scope').value = S.scope
/* 触屏设备却按桌面宽度排版，说明浏览器开了“桌面版网页”，底栏会被挤出屏幕，提示一下 */
if (navigator.maxTouchPoints > 0 && innerWidth >= 720) {
  setTimeout(() => toast('浏览器像是「桌面版网页」模式，切回手机版底栏才贴底'), 900)
}
setInterval(() => {
  if (!document.hidden) refresh()
}, 1500)
/* 有些老内核地址栏收起后不会触发 resize，定时复核一次视口与底栏位置 */
setInterval(() => {
  if (!document.hidden) syncViewport()
}, 1000)
/* 相对时间（3分钟前 / 2小时前）要自己走，不然会一直停在旧值 */
setInterval(() => {
  if (!document.hidden) refreshStamps()
}, 30000)
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refresh()
})
