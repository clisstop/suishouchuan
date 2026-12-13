export const esc = s =>
  String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

export function fmtSize(n) {
  if (!n) return ''
  if (n < 1024) return n + 'B'
  if (n < 1048576) return (n / 1024).toFixed(0) + 'KB'
  return (n / 1048576).toFixed(1) + 'MB'
}

/* 文件后缀，用来在文件气泡上显示 PDF / ZIP 这种小标签 */
export function extOf(name) {
  const m = String(name || '').match(/\.([a-z0-9]{1,5})$/i)
  return (m ? m[1] : 'file').toUpperCase()
}

export function timeOf(ts) {
  return (ts || '').slice(11, 16)
}

export function dayOf(ts) {
  return (ts || '').slice(0, 10)
}

export function dayLabel(ts) {
  const d = dayOf(ts)
  if (!d) return '未知时间'
  const t = new Date(d.replace(/-/g, '/'))
  const now = new Date()
  const zero = x => new Date(x.getFullYear(), x.getMonth(), x.getDate())
  const diff = (zero(now) - zero(t)) / 86400000
  if (diff === 0) return '今天'
  if (diff === 1) return '昨天'
  return d
}

export function hostOf(u) {
  try {
    return new URL(u).host
  } catch {
    return String(u).slice(0, 40)
  }
}

export function toast(msg) {
  let el = document.querySelector('#toast')
  if (!el) {
    el = document.createElement('div')
    el.id = 'toast'
    document.body.appendChild(el)
  }
  el.textContent = msg
  el.classList.add('on')
  clearTimeout(el._t)
  el._t = setTimeout(() => el.classList.remove('on'), 1600)
}
