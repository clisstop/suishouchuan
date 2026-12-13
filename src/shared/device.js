/* 设备身份：每台手机一个固定 id + 一个可读名字（电脑端靠它区分是谁传的） */

const ID_KEY = 'ss_dev_id'
const NAME_KEY = 'ss_dev_name'

function randId() {
  const c = globalThis.crypto
  if (c && c.randomUUID) return c.randomUUID().replace(/-/g, '').slice(0, 16)
  return Math.random().toString(16).slice(2, 10) + Date.now().toString(16).slice(-6)
}

/* 从 UA 里猜一个能看懂的名字：iPhone / Redmi K60 / 22081212C … */
export function guessDeviceName(ua = navigator.userAgent) {
  const u = String(ua || '')
  if (/iPhone/i.test(u)) return 'iPhone'
  if (/iPad/i.test(u)) return 'iPad'
  if (/Android/i.test(u)) {
    const m = u.match(/Android[^;)]*;\s*([^;)]+?)(?:\s+Build\/|[;)]|$)/)
    let model = m ? m[1].trim() : ''
    model = model
      .replace(/\s+(Build|wv|Mobile)\b.*$/i, '')
      .replace(/^[a-z]{2}[-_][a-z]{2}$/i, '')
      .trim()
    if (!model || /^(K|wv|\d+)$/i.test(model)) return '安卓手机'
    return model.slice(0, 14)
  }
  if (/Windows/i.test(u)) return 'Windows 电脑'
  if (/Macintosh/i.test(u)) return 'Mac'
  if (/Linux/i.test(u)) return 'Linux'
  return '未知设备'
}

export function getDevice() {
  let id = localStorage.getItem(ID_KEY)
  if (!id) {
    id = randId()
    localStorage.setItem(ID_KEY, id)
  }
  let name = localStorage.getItem(NAME_KEY)
  if (!name) {
    name = guessDeviceName()
    localStorage.setItem(NAME_KEY, name)
  }
  return { id, name }
}

export function saveDeviceName(name) {
  const v = String(name || '').trim().slice(0, 12)
  if (!v) return ''
  localStorage.setItem(NAME_KEY, v)
  return v
}

/* 同一个 dev 固定一种颜色，电脑端列表里一眼能分 */
export function devHue(dev = '') {
  let h = 0
  for (let i = 0; i < dev.length; i++) h = (h * 31 + dev.charCodeAt(i)) % 360
  return h
}
