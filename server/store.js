import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const MAX_TEXT = 20000
const MAX_IMAGE_BYTES = 12 * 1024 * 1024
const MAX_IMAGES = 9

const EXT_BY_MIME = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/bmp': '.bmp',
  'image/heic': '.heic'
}

export function nowStr(d = new Date()) {
  const p = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

export class Store {
  constructor(dir) {
    this.dir = dir
    this.imgDir = path.join(dir, 'img')
    this.file = path.join(dir, 'db.json')
    this.items = []
    this.groups = []
    this.settings = { openDelete: false }
    this.seq = 0
    this.gseq = 0
    this.rev = 1
    this.timer = null
    fs.mkdirSync(this.imgDir, { recursive: true })
    this.#load()
  }

  #load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      this.items = Array.isArray(raw.items) ? raw.items : []
      this.groups = Array.isArray(raw.groups) ? raw.groups : []
      this.settings = { openDelete: false, ...(raw.settings || {}) }
      this.seq = raw.seq || this.items.reduce((m, i) => Math.max(m, i.id), 0)
      this.gseq = raw.gseq || this.groups.reduce((m, g) => Math.max(m, g.id), 0)
    } catch {
      // 首次运行或文件损坏：从空库开始
    }
  }

  #persist() {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.#write(), 120)
  }

  #write() {
    const tmp = this.file + '.tmp'
    const body = JSON.stringify({ seq: this.seq, gseq: this.gseq, settings: this.settings, items: this.items, groups: this.groups })
    try {
      /* 留一份上一版：万一被别的进程用空库覆盖，还能从 db.json.bak 捞回来 */
      if (fs.existsSync(this.file)) {
        try {
          fs.copyFileSync(this.file, this.file + '.bak')
        } catch {}
      }
      fs.writeFileSync(tmp, body, 'utf8')
      fs.renameSync(tmp, this.file)
    } catch (e) {
      console.error('[store] 写入失败', e.message)
    }
  }

  flush() {
    clearTimeout(this.timer)
    if (this.timer) this.#write()
    else this.#write()
  }

  bump() {
    this.rev += 1
    return this.rev
  }

  /* 手机先单张上传，浏览器能拿到真实上传进度；/api/send 里带名字引用即可 */
  putImage(buf, mime) {
    return this.#saveImgBuf(buf, mime)
  }

  #saveImgBuf(buf, mime) {
    if (!buf || !buf.length) throw new Error('图片数据为空')
    if (buf.length > MAX_IMAGE_BYTES) throw new Error('单张图片超过 12MB')
    const ext = EXT_BY_MIME[String(mime || '').split(';')[0].trim().toLowerCase()] || '.jpg'
    const name = crypto.randomBytes(16).toString('hex') + ext
    fs.writeFileSync(path.join(this.imgDir, name), buf)
    return { name, size: buf.length }
  }

  #saveImg(b64, mime) {
    if (!b64) throw new Error('图片数据为空')
    const buf = Buffer.from(b64, 'base64')
    return this.#saveImgBuf(buf, mime)
  }

  add(payload = {}) {
    const dev = String(payload.devId || '').trim().slice(0, 40)
    const device = String(payload.devName || '').trim().slice(0, 40)
    const sender = String(payload.sender || device || '手机').trim().slice(0, 20) || '手机'
    const gid = Number(payload.gid) || 0
    let text = String(payload.text || '').trim().slice(0, MAX_TEXT)
    let images = Array.isArray(payload.images) ? payload.images.slice(0, MAX_IMAGES) : []
    let files = Array.isArray(payload.files) ? payload.files.slice(0, MAX_IMAGES) : []
    if (!text && !images.length && !files.length) throw new Error('没有内容')

    let kind = payload.kind
    if (!['text', 'link', 'image', 'file'].includes(kind)) {
      kind = /^https?:\/\/\S+$/.test(text) ? 'link' : 'text'
    }

    /* 只认 data/img 下真实存在的 32 位随机文件名，避免路径穿越 */
    const stored = nm =>
      /^[0-9a-f]{32}\.[a-z0-9]{1,8}$/i.test(String(nm || '')) && fs.existsSync(path.join(this.imgDir, String(nm)))
        ? { name: String(nm), size: fs.statSync(path.join(this.imgDir, String(nm))).size }
        : null

    const at = nowStr()
    const ids = []
    let carried = false

    if (images.length) {
      images.forEach(im => {
        /* 已经上传好的直接用名字，没传过的仍按 base64 存 */
        const { name, size } = stored(im && im.name) || this.#saveImg(im && im.data, im && im.mime)
        const item = {
          id: ++this.seq,
          kind: 'image',
          content: carried ? '' : text,
          img: name,
          size,
          gid,
          fav: 0,
          sender,
          dev,
          device,
          at
        }
        carried = true
        this.items.push(item)
        ids.push(item.id)
      })
    }

    if (files.length) {
      files.forEach(f => {
        const hit = stored(f && f.name)
        if (!hit) return
        const item = {
          id: ++this.seq,
          kind: 'file',
          content: carried ? '' : text,
          img: '',
          file: hit.name,
          name: String((f && f.orig) || '文件').slice(0, 120) || '文件',
          mime: String((f && f.mime) || 'application/octet-stream').slice(0, 80),
          size: hit.size,
          gid,
          fav: 0,
          sender,
          dev,
          device,
          at
        }
        carried = true
        this.items.push(item)
        ids.push(item.id)
      })
    }

    if (!ids.length) {
      const item = {
        id: ++this.seq,
        kind,
        content: text,
        img: '',
        size: Buffer.byteLength(text),
        gid,
        fav: 0,
        sender,
        dev,
        device,
        at
      }
      this.items.push(item)
      ids.push(item.id)
    }

    this.#persist()
    this.bump()
    return ids
  }

  fav(ids = [], value = true) {
    const set = new Set(ids.map(Number))
    let n = 0
    for (const it of this.items) {
      if (set.has(it.id)) {
        it.fav = value ? 1 : 0
        n++
      }
    }
    if (n) {
      this.#persist()
      this.bump()
    }
    return n
  }

  move(ids = [], gid = 0) {
    const set = new Set(ids.map(Number))
    let n = 0
    for (const it of this.items) {
      if (set.has(it.id)) {
        it.gid = Number(gid) || 0
        n++
      }
    }
    if (n) {
      this.#persist()
      this.bump()
    }
    return n
  }

  remove(ids = [], { dev = '', allowAll = true } = {}) {
    const set = new Set(ids.map(Number))
    const keep = []
    let n = 0
    let denied = 0
    for (const it of this.items) {
      if (!set.has(it.id)) {
        keep.push(it)
        continue
      }
      // 非电脑端（带设备号）且未开权限时，只能删自己发的
      if (!allowAll && (!dev || it.dev !== dev)) {
        denied++
        keep.push(it)
        continue
      }
      n++
      const local = it.file || it.img
      if (local) {
        try {
          fs.unlinkSync(path.join(this.imgDir, local))
        } catch {}
      }
    }
    this.items = keep
    if (n) {
      this.#persist()
      this.bump()
    }
    return { removed: n, denied }
  }

  setSettings(patch = {}) {
    if (typeof patch.openDelete === 'boolean') this.settings.openDelete = patch.openDelete
    this.#persist()
    this.bump()
    return this.settings
  }

  devices() {
    const map = new Map()
    for (const it of this.items) {
      const dev = it.dev || ''
      if (!dev) continue
      const cur = map.get(dev) || { dev, name: it.device || '未知设备', count: 0, at: '' }
      cur.count++
      if (it.device && it.device !== cur.name) cur.name = it.device
      if (!cur.at || (it.at && it.at > cur.at)) cur.at = it.at
      map.set(dev, cur)
    }
    return [...map.values()].sort((a, b) => (a.at < b.at ? 1 : -1))
  }

  createGroup(name) {
    name = String(name || '').trim().slice(0, 20)
    if (!name) throw new Error('分组名不能为空')
    if (this.groups.some(g => g.name === name)) throw new Error('已有同名分组')
    const g = { id: ++this.gseq, name, at: nowStr() }
    this.groups.push(g)
    this.#persist()
    this.bump()
    return g
  }

  renameGroup(id, name) {
    name = String(name || '').trim().slice(0, 20)
    if (!name) throw new Error('分组名不能为空')
    if (this.groups.some(g => g.name === name && g.id !== Number(id))) throw new Error('已有同名分组')
    const g = this.groups.find(x => x.id === Number(id))
    if (!g) throw new Error('分组不存在')
    g.name = name
    this.#persist()
    this.bump()
    return g
  }

  deleteGroup(id) {
    const gid = Number(id)
    this.groups = this.groups.filter(g => g.id !== gid)
    for (const it of this.items) if (it.gid === gid) it.gid = 0
    this.#persist()
    this.bump()
    return true
  }

  list({ view = 'all', q = '', dev = '', limit = 300 } = {}) {
    let rows = this.items
    if (view === 'fav') rows = rows.filter(i => i.fav)
    else if (view === 'ungrouped') rows = rows.filter(i => !i.gid)
    else if (view.startsWith('g:')) {
      const gid = Number(view.slice(2))
      rows = rows.filter(i => i.gid === gid)
    }
    if (dev) rows = rows.filter(i => (i.dev || '') === dev)
    if (q) {
      const key = q.toLowerCase()
      rows = rows.filter(
        i =>
          (i.content || '').toLowerCase().includes(key) ||
          (i.sender || '').toLowerCase().includes(key) ||
          (i.device || '').toLowerCase().includes(key)
      )
    }
    return rows
      .slice()
      .sort((a, b) => b.id - a.id)
      .slice(0, limit)
  }

  groupsWithCount() {
    return this.groups
      .slice()
      .sort((a, b) => a.id - b.id)
      .map(g => ({ id: g.id, name: g.name, count: this.items.filter(i => i.gid === g.id).length }))
  }

  counts() {
    return {
      all: this.items.length,
      fav: this.items.filter(i => i.fav).length,
      ungrouped: this.items.filter(i => !i.gid).length
    }
  }

  exportAll() {
    return {
      exported_at: nowStr(),
      count: this.items.length,
      settings: this.settings,
      groups: this.groups,
      devices: this.devices(),
      items: this.items.map(i => ({ ...i, img_url: i.img ? '/media/' + i.img : '' }))
    }
  }
}

export function toWire(it) {
  return {
    id: it.id,
    kind: it.kind,
    content: it.content || '',
    img: it.img ? '/media/' + it.img : '',
    /* 任意文件：下载地址 + 原始文件名 + 类型 */
    file: it.file ? '/media/' + it.file : '',
    name: it.name || '',
    mime: it.mime || '',
    size: it.size || 0,
    gid: it.gid || 0,
    fav: it.fav ? 1 : 0,
    sender: it.sender || '',
    dev: it.dev || '',
    device: it.device || '',
    created_at: it.at
  }
}
