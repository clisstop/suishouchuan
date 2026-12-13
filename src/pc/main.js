import './style.css'
import { api, setCode } from '../shared/api.js'
import { esc, fmtSize, timeOf, dayLabel, hostOf, toast, extOf } from '../shared/util.js'
import { devHue } from '../shared/device.js'

const $ = s => document.querySelector(s)

const S = {
  view: 'all',
  q: '',
  dev: '',
  rev: null,
  items: [],
  groups: [],
  devices: [],
  settings: {},
  counts: { all: 0, fav: 0, ungrouped: 0 },
  sel: new Set(),
  selMode: false,
  busy: false,
  stick: true,
  imgs: [],
  vi: 0
}

/* ---------------- 渲染 ---------------- */
function groupName(gid) {
  if (!gid) return '未分组'
  const g = S.groups.find(x => x.id === gid)
  return g ? g.name : '未分组'
}

function renderNav() {
  const base = [
    { id: 'all', name: '全部', c: S.counts.all },
    { id: 'fav', name: '★ 收藏', c: S.counts.fav },
    { id: 'ungrouped', name: '未分组', c: S.counts.ungrouped }
  ]
  let html = base
    .map(
      p => `<div class="nitem ${S.view === p.id ? 'on' : ''}" data-view="${p.id}">
        <span class="n">${esc(p.name)}</span><span class="c">${p.c || 0}</span></div>`
    )
    .join('')

  html += `<div class="nsep">分组</div>`
  html += S.groups.length
    ? S.groups
        .map(
          g => `<div class="nitem ${S.view === 'g:' + g.id ? 'on' : ''}" data-view="g:${g.id}">
          <span class="n">${esc(g.name)}</span><span class="c">${g.count || 0}</span>
          <span class="more" data-gmore="${g.id}" title="重命名 / 删除">⋯</span></div>`
        )
        .join('')
    : `<div class="tip" style="padding-left:10px">还没有分组，点下面新建</div>`

  // 来源设备：点一下只看这台手机传的
  if (S.devices.length) {
    html += `<div class="nsep">来源设备</div>`
    html += S.devices
      .map(
        dv => `<div class="nitem ${S.dev === dv.dev ? 'on' : ''}" data-dev="${esc(dv.dev)}">
        <span class="devdot" style="--c:hsl(${devHue(dv.dev)} 70% 60%)"></span>
        <span class="n">${esc(dv.name || '未知设备')}</span><span class="c">${dv.count}</span></div>`
      )
      .join('')
  }

  $('#nav').innerHTML = html
}

function cardHtml(it) {
  const sel = S.sel.has(it.id)
  // 设备名以最新一次上报为准（手机改了名，历史消息也跟着换）
  const dv = S.devices.find(d => d.dev && d.dev === it.dev)
  const devName = (dv && dv.name) || it.device || '未知设备'
  let body = ''

  if (it.kind === 'image' && it.img) {
    body =
      `<img class="thumb" src="${it.img}" alt="" loading="lazy" data-zoom="${it.img}">` +
      (it.content ? `<div class="txt" style="margin-top:8px">${esc(it.content)}</div>` : '')
  } else if (it.kind === 'file' && it.file) {
    const nm = esc(it.name || '文件')
    body =
      `<div class="filecard">
        <b class="ficon">${esc(extOf(it.name))}</b>
        <div class="fmeta">
          <a class="fname" href="${esc(it.file)}" download="${nm}" target="_blank" rel="noreferrer">${nm}</a>
          <em>${fmtSize(it.size || 0)}</em>
        </div>
      </div>` +
      (it.content ? `<div class="txt" style="margin-top:8px">${esc(it.content)}</div>` : '')
  } else if (it.kind === 'link') {
    body = `<div class="linkbox">
        <div class="ico">↗</div>
        <div>
          <a href="${esc(it.content)}" target="_blank" rel="noreferrer">${esc(it.content)}</a>
          <div style="font-size:11px;color:#67728a;margin-top:2px">${esc(hostOf(it.content))}</div>
        </div>
      </div>`
  } else {
    const long = (it.content || '').length > 260
    body =
      `<div class="txt ${long ? 'fade' : ''}" data-txt="${it.id}">${esc(it.content)}</div>` +
      (long ? `<span class="morelnk" data-expand="${it.id}">展开全文</span>` : '')
  }

  return `<div class="card ${sel ? 'sel' : ''}" data-id="${it.id}">
    <div class="pick">${sel ? '✓' : ''}</div>
    <button class="fav ${it.fav ? 'on' : ''}" data-fav="${it.id}" title="收藏">${it.fav ? '★' : '☆'}</button>
    ${body}
    <div class="meta">
      ${it.dev || it.device
        ? `<span class="devc" title="来自 ${esc(devName)}"><i style="--c:hsl(${devHue(it.dev || '')} 70% 60%)"></i>${esc(devName)}</span>`
        : ''}
      <span class="g">${esc(groupName(it.gid))}</span>
      <span>${timeOf(it.created_at)}</span>
      ${it.size ? `<span>${fmtSize(it.size)}</span>` : ''}
      <span class="acts">
        <button data-copy="${it.id}" title="复制">复制</button>
        <button data-move="${it.id}" title="移动分组">分组</button>
        <button class="del" data-del="${it.id}" title="删除">删除</button>
      </span>
    </div>
  </div>`
}

function renderList(forceBottom = false) {
  const box = $('#list')

  // 图片查看器的顺序：按时间正序（左=更早），和列表从上到下一致
  S.imgs = S.items
    .slice()
    .reverse()
    .filter(it => it.kind === 'image' && it.img)
    .map(it => it.img)

  if (!S.items.length) {
    box.innerHTML = `<div class="empty"><b>${S.q ? '没有匹配的内容' : '还没有收到东西'}</b>
      ${S.q ? '换个关键词试试' : '手机打开左侧地址，随便发段文字或图片试试'}</div>`
    hideTip()
    return
  }

  const stick = forceBottom || S.stick
  let html = ''
  let lastDay = ''
  let buf = []
  const flush = () => {
    if (buf.length) {
      html += `<div class="grid">${buf.join('')}</div>`
      buf = []
    }
  }

  // 正序渲染：和聊天一样，最新的永远在最下面
  for (const it of S.items.slice().reverse()) {
    const d = dayLabel(it.created_at)
    if (d !== lastDay) {
      flush()
      html += `<div class="dsep">${esc(d)} · ${esc((it.created_at || '').slice(0, 10))}</div>`
      lastDay = d
    }
    buf.push(cardHtml(it))
  }
  flush()
  box.innerHTML = html

  const toBottom = () => {
    box.scrollTop = box.scrollHeight
  }

  if (stick) {
    toBottom()
    requestAnimationFrame(toBottom)
    setTimeout(toBottom, 90)
    hideTip()
  }

  // 图片是懒加载的，加载完高度会变，贴在底部时要跟着补一次
  box.querySelectorAll('.thumb').forEach(img => {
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

function syncBatchBar() {
  $('#batchbar').classList.toggle('on', S.sel.size > 0)
  $('#selCnt').textContent = S.sel.size
  const ms = $('#moveSel')
  const cur = ms.value
  ms.innerHTML =
    `<option value="">移动到分组…</option><option value="0">未分组</option>` +
    S.groups.map(g => `<option value="${g.id}">${esc(g.name)}</option>`).join('')
  ms.value = cur
}

function renderAll(forceBottom = false) {
  renderNav()
  renderList(forceBottom)
  syncBatchBar()
}

/* ---------------- 数据 ---------------- */
function setStatus(ok) {
  const s = $('#status')
  s.className = ok ? 'live' : 'off'
  s.lastElementChild.textContent = ok ? '实时接收中' : '连接断开，重试…'
}

async function refresh(force = false) {
  if (S.busy) return
  S.busy = true
  try {
    const d = await api.state({ view: S.view, q: S.q, dev: S.dev, rev: force ? null : S.rev })
    setStatus(true)
    if (d.unchanged) return

    const keep = S.sel
    const oldMax = S.items.length ? S.items[0].id : 0
    S.rev = d.rev
    S.items = d.items
    S.groups = d.groups
    S.counts = d.counts
    S.devices = d.devices || []
    S.settings = d.settings || {}

    $('#openDelete').checked = !!S.settings.openDelete
    $('#openDeleteWrap').classList.toggle('on', !!(S.settings.openDelete || S.settings.devMode))

    const ids = new Set(S.items.map(i => i.id))
    S.sel = new Set([...keep].filter(id => ids.has(id)))

    $('#phoneUrl').textContent = d.server.phone_url
    $('#phoneUrl').title = d.server.phone_url

    if (d.server.ips && d.server.ips.length > 1) {
      $('#tip').innerHTML =
        '备用地址：' +
        d.server.ips
          .slice(1, 3)
          .map(ip => `http://${ip}:${d.server.port}/m`)
          .join('<br>') +
        '<br>手机与电脑需在同一 WiFi。'
    }

    renderAll(force)

    const newMax = S.items.length ? S.items[0].id : 0
    if (!force && !S.stick && newMax > oldMax) showTip()
  } catch (e) {
    if (e.needCode) $('#codebox').classList.add('on')
    else setStatus(false)
  } finally {
    S.busy = false
  }
}

/* ---------------- 访问码 ---------------- */
$('#codeOk').onclick = () => {
  setCode($('#codeInput').value)
  $('#codebox').classList.remove('on')
  refresh(true)
}

/* ---------------- 侧栏 ---------------- */
$('#nav').addEventListener('click', async e => {
  const more = e.target.closest('[data-gmore]')
  if (more) {
    e.stopPropagation()
    const gid = Number(more.dataset.gmore)
    const g = S.groups.find(x => x.id === gid)
    if (!g) return

    const ans = prompt(`分组「${g.name}」：输入新名字可重命名；输入 0 删除该分组`, g.name)
    if (ans === null) return

    if (ans.trim() === '0') {
      if (!confirm(`删除分组「${g.name}」？组内内容会移动到未分组。`)) return
      await api.group({ action: 'delete', id: gid })
      if (S.view === 'g:' + gid) S.view = 'all'
      toast('分组已删除')
      refresh(true)
      return
    }

    if (!ans.trim() || ans.trim() === g.name) return
    const r = await api.group({ action: 'rename', id: gid, name: ans.trim() })
    toast(r.ok ? '已重命名' : r.error || '重命名失败')
    refresh(true)
    return
  }

  const item = e.target.closest('[data-view]')
  if (item) {
    S.view = item.dataset.view
    S.dev = ''
    S.sel.clear()
    refresh(true)
    return
  }

  const devItem = e.target.closest('[data-dev]')
  if (devItem) {
    S.dev = S.dev === devItem.dataset.dev ? '' : devItem.dataset.dev
    S.sel.clear()
    refresh(true)
  }
})

$('#newGroup').onclick = async () => {  const name = prompt('新分组名称（例如：工作、待读、购物）')
  if (!name || !name.trim()) return
  const r = await api.group({ action: 'create', name: name.trim() })
  toast(r.ok ? '已创建分组' : r.error || '创建失败')
  refresh(true)
}

$('#exportBtn').onclick = () => {
  location.href = '/api/export'
}

/* 手机删除权限开关（只在电脑端能改） */
$('#openDelete').onchange = async e => {
  const on = e.target.checked
  const r = await api.settings({ openDelete: on })
  if (r.ok) {
    toast(on ? '已开启：手机可以删任何人的内容' : '已关闭：手机只能删自己传的')
  } else {
    toast(r.error || '改不了这个开关')
    e.target.checked = !on
  }
  refresh(true)
}

$('#copyUrl').onclick = async () => {
  const u = $('#phoneUrl').textContent.trim()
  try {
    await navigator.clipboard.writeText(u)
    toast('地址已复制')
  } catch {
    toast(u)
  }
}

$('#toggleSel').onclick = () => {
  S.selMode = !S.selMode
  $('#app').classList.toggle('selmode', S.selMode)
  $('#toggleSel').classList.toggle('on', S.selMode)
  $('#toggleSel').textContent = S.selMode ? '退出选择' : '批量选择'
  if (!S.selMode) S.sel.clear()
  syncBatchBar()
  renderList()
}

let qTimer
$('#q').addEventListener('input', e => {
  clearTimeout(qTimer)
  qTimer = setTimeout(() => {
    S.q = e.target.value.trim()
    refresh(true)
  }, 260)
})

/* ---------------- 卡片操作 ---------------- */
$('#list').addEventListener('click', async e => {
  const cardEl = e.target.closest('.card')

  // 多选模式：点卡片任意位置（含图片）都是勾选，不弹大图
  if (S.selMode && cardEl) {
    const id = Number(cardEl.dataset.id)
    S.sel.has(id) ? S.sel.delete(id) : S.sel.add(id)
    cardEl.classList.toggle('sel', S.sel.has(id))
    cardEl.querySelector('.pick').textContent = S.sel.has(id) ? '✓' : ''
    syncBatchBar()
    return
  }

  const zoom = e.target.closest('[data-zoom]')
  if (zoom) {
    openLightbox(zoom.dataset.zoom)
    return
  }

  const exp = e.target.closest('[data-expand]')
  if (exp) {
    const el = document.querySelector(`[data-txt="${exp.dataset.expand}"]`)
    if (el) {
      el.classList.toggle('open')
      exp.textContent = el.classList.contains('open') ? '收起' : '展开全文'
    }
    return
  }

  const favBtn = e.target.closest('[data-fav]')
  if (favBtn) {
    e.stopPropagation()
    const it = S.items.find(i => i.id === Number(favBtn.dataset.fav))
    if (!it) return
    await api.fav([it.id], !it.fav)
    refresh(true)
    return
  }

  const copyBtn = e.target.closest('[data-copy]')
  if (copyBtn) {
    e.stopPropagation()
    const it = S.items.find(i => i.id === Number(copyBtn.dataset.copy))
    if (!it) return
    try {
      await navigator.clipboard.writeText(it.content || location.origin + it.img)
      toast('已复制')
    } catch {
      toast('复制失败，请手动选中')
    }
    return
  }

  const moveBtn = e.target.closest('[data-move]')
  if (moveBtn) {
    e.stopPropagation()
    const it = S.items.find(i => i.id === Number(moveBtn.dataset.move))
    if (!it) return
    const list = S.groups.map((g, i) => `${i + 1}. ${g.name}`).join('\n')
    const def = it.gid ? String(S.groups.findIndex(g => g.id === it.gid) + 1) : '0'
    const ans = prompt(`把这条移到哪个分组？\n${list}\n输入序号；输入 0 = 未分组`, def)
    if (ans === null) return
    const n = parseInt(ans, 10)
    const gid = !n || n < 1 ? 0 : S.groups[n - 1]?.id || 0
    await api.move([it.id], gid)
    toast('已移动')
    refresh(true)
    return
  }

  const delBtn = e.target.closest('[data-del]')
  if (delBtn) {
    e.stopPropagation()
    if (!confirm('删除这一条？图片文件也会一并删除。')) return
    await api.remove([Number(delBtn.dataset.del)])
    toast('已删除')
    refresh(true)
    return
  }
})

/* ---------------- 图片查看器：左右切换 ---------------- */
function openLightbox(src) {
  const i = S.imgs.indexOf(src)
  if (i < 0) {
    S.imgs = [src]
    S.vi = 0
  } else {
    S.vi = i
  }
  drawLightbox()
  $('#lb').classList.add('on')
}

function drawLightbox() {
  const n = S.imgs.length
  $('#lbimg').src = S.imgs[S.vi] || ''
  $('#lbCnt').textContent = n > 1 ? `${S.vi + 1} / ${n}` : ''
  $('#lbPrev').classList.toggle('off', S.vi <= 0)
  $('#lbNext').classList.toggle('off', S.vi >= n - 1)
}

function stepLightbox(d) {
  const n = S.imgs.length
  if (n < 2) return
  const v = S.vi + d
  if (v < 0 || v > n - 1) return
  S.vi = v
  drawLightbox()
}

function closeLightbox() {
  $('#lb').classList.remove('on')
  $('#lbimg').src = ''
}

$('#lbPrev').onclick = e => {
  e.stopPropagation()
  stepLightbox(-1)
}
$('#lbNext').onclick = e => {
  e.stopPropagation()
  stepLightbox(1)
}
$('#lbClose').onclick = e => {
  e.stopPropagation()
  closeLightbox()
}
$('#lb').onclick = e => {
  if (e.target.tagName === 'IMG') return
  closeLightbox()
}

/* ---------------- 批量操作 ---------------- */
$('#batchbar').addEventListener('click', async e => {
  const btn = e.target.closest('[data-act]')
  if (!btn) return

  const act = btn.dataset.act
  const ids = [...S.sel]

  if (act === 'clear') {
    S.sel.clear()
    S.selMode = false
    $('#app').classList.remove('selmode')
    $('#toggleSel').classList.remove('on')
    $('#toggleSel').textContent = '批量选择'
    syncBatchBar()
    renderList()
    return
  }

  if (act === 'all') {
    if (S.sel.size === S.items.length) S.sel.clear()
    else S.items.forEach(i => S.sel.add(i.id))
    syncBatchBar()
    renderList()
    return
  }

  if (!ids.length) return toast('先选中内容')

  if (act === 'fav' || act === 'unfav') {
    await api.fav(ids, act === 'fav')
    toast(act === 'fav' ? '已收藏' : '已取消收藏')
    refresh(true)
    return
  }

  if (act === 'move') {
    const v = $('#moveSel').value
    if (v === '') return toast('先选一个分组')
    await api.move(ids, Number(v))
    toast('已移动')
    refresh(true)
    return
  }

  if (act === 'del') {
    if (!confirm(`删除选中的 ${ids.length} 条？图片文件一并删除，不可恢复。`)) return
    await api.remove(ids)
    S.sel.clear()
    toast('已删除')
    refresh(true)
  }
})

document.addEventListener('keydown', e => {
  if ($('#lb').classList.contains('on')) {
    if (e.key === 'ArrowLeft') return stepLightbox(-1)
    if (e.key === 'ArrowRight') return stepLightbox(1)
    if (e.key === 'Escape') return closeLightbox()
  }
  if (e.key === 'Escape') {
    if (S.selMode) $('#toggleSel').click()
  }
  if ((e.ctrlKey || e.metaKey) && e.key === 'f') {
    e.preventDefault()
    $('#q').focus()
  }
})

/* ---------------- 贴底 / 新消息提示 ---------------- */
const listEl = $('#list')
listEl.addEventListener(
  'scroll',
  () => {
    S.stick = listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight < 120
    if (S.stick) hideTip()
  },
  { passive: true }
)

$('#newtip').onclick = () => {
  S.stick = true
  listEl.scrollTop = listEl.scrollHeight
  hideTip()
}

/* ---------------- 启动 ---------------- */
refresh(true)
setInterval(() => {
  if (!document.hidden) refresh()
}, 1200)
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refresh()
})
