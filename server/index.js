import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { Store, toWire, nowStr } from './store.js'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const DIST = path.join(ROOT, 'dist')

const MAX_BODY = 64 * 1024 * 1024
const MAX_UPLOAD = 500 * 1024 * 1024

const args = process.argv.slice(2)
const argOf = (name, def) => {
  const i = args.indexOf('--' + name)
  return i >= 0 && args[i + 1] ? args[i + 1] : def
}

let PORT = Number(argOf('port', 8899)) || 8899
const CODE = String(argOf('code', '') || '').trim()
const DEV = args.includes('--dev')

/* 开发模式默认用单独的 data-dev 目录：调代码时乱发的东西不会写进正式库 */
const DATA_DIR = argOf('data', DEV ? 'data-dev' : 'data')
const DATA = path.join(ROOT, DATA_DIR)

let viteMiddleware = null

async function setupDev() {
  const { createServer } = await import('vite')
  const vite = await createServer({
    server: { middlewareMode: true },
    appType: 'mpa'
  })
  viteMiddleware = vite.middlewares
  console.log(' 开发模式：Vite 中间件已挂载（改前端代码会自动热更新）')
}

const store = new Store(DATA)

/* 局域网访问日志：手机连不上时用它判断“请求到底有没有到电脑” */
const ACCESS_LOG = path.join(DATA, 'access.log')
let lastLogged = { ip: '', at: 0 }
function logAccess(ip, req, pathname) {
  const t = Date.now()
  // 同一台设备 3 秒内只记一条，避免轮询刷屏
  if (ip === lastLogged.ip && t - lastLogged.at < 3000) return
  lastLogged = { ip, at: t }
  const ua = String(req.headers['user-agent'] || '').slice(0, 80)
  const line = `${nowStr()}  ${ip}  ${req.method} ${pathname}  ${ua}\n`
  try {
    if (fs.existsSync(ACCESS_LOG) && fs.statSync(ACCESS_LOG).size > 512 * 1024) fs.rmSync(ACCESS_LOG)
    fs.appendFileSync(ACCESS_LOG, line)
  } catch {}
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
  /* 任意文件上传后按扩展名回类型，认识的浏览器直接能预览 */
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.zip': 'application/zip',
  '.7z': 'application/x-7z-compressed',
  '.rar': 'application/vnd.rar',
  '.gz': 'application/gzip',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.apk': 'application/vnd.android.package-archive',
  '.bmp': 'image/bmp',
  '.heic': 'image/heic',
  '.svgz': 'image/svg+xml'
}

function lanIPs() {
  const out = []
  const ifs = os.networkInterfaces()
  for (const list of Object.values(ifs)) {
    for (const ni of list || []) {
      if (ni.family === 'IPv4' && !ni.internal) out.push(ni.address)
    }
  }
  const rank = ip =>
    ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 2 : ip.startsWith('169.254.') ? 9 : 5
  return out.sort((a, b) => rank(a) - rank(b))
}

function send(res, status, body, headers = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8')
  res.writeHead(status, {
    'Content-Length': buf.length,
    'Cache-Control': 'no-store',
    ...headers
  })
  res.end(buf)
}

function sendJSON(res, obj, status = 200) {
  send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8' })
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', c => {
      size += c.length
      if (size > MAX_BODY) {
        reject(new Error('请求过大'))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

function statePayload({ view, q, rev, dev }) {
  if (rev !== null && rev === store.rev) return { unchanged: true, rev: store.rev }
  const ips = lanIPs()
  const host = ips[0] || '127.0.0.1'
  return {
    unchanged: false,
    rev: store.rev,
    items: store.list({ view, q, dev }).map(toWire),
    groups: store.groupsWithCount(),
    counts: store.counts(),
    devices: store.devices(),
    settings: { openDelete: !!store.settings.openDelete, devMode: DEV },
    server: {
      port: PORT,
      ips,
      phone_url: `http://${host}:${PORT}/m`,
      need_code: Boolean(CODE)
    }
  }
}

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname)
  if (rel === '/' || rel === '') rel = '/index.html'
  if (rel === '/m' || rel === '/m/') rel = '/m.html'
  const full = path.normalize(path.join(DIST, rel))
  if (!full.startsWith(DIST)) return sendJSON(res, { ok: false, error: 'not found' }, 404)
  if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
    if (rel === '/index.html' && !fs.existsSync(path.join(DIST, 'index.html'))) {
      return send(
        res,
        200,
        `<!doctype html><meta charset="utf-8"><title>随手传</title>
        <body style="font:15px system-ui;background:#0e1116;color:#e6ebf2;padding:60px;line-height:2">
        <h2>还没有构建前端</h2>
        <p>先运行 <code style="color:#9fd0ff">npm run build</code>，或开发模式运行 <code style="color:#9fd0ff">npm run dev</code>。</p>
        <p style="color:#8b97a8">接口本身已就绪：/api/state、/api/send…</p></body>`,
        { 'Content-Type': 'text/html; charset=utf-8' }
      )
    }
    return sendJSON(res, { ok: false, error: 'not found' }, 404)
  }
  const ext = path.extname(full).toLowerCase()
  const data = fs.readFileSync(full)
  const isHashed = /[-.][0-9a-f]{8,}\./.test(path.basename(full))
  return send(res, 200, data, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': isHashed ? 'public, max-age=31536000, immutable' : 'no-cache'
  })
}

function serveMedia(res, pathname) {
  const name = pathname.slice('/media/'.length)
  if (!/^[0-9a-f]{32}\.[a-z0-9]{1,8}$/i.test(name)) {
    return sendJSON(res, { ok: false, error: 'bad file' }, 400)
  }
  const full = path.join(DATA, 'img', name)
  if (!fs.existsSync(full)) return sendJSON(res, { ok: false, error: 'not found' }, 404)
  const stat = fs.statSync(full)
  /* 大文件（视频之类）边读边发，别整个读进内存 */
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(name).toLowerCase()] || 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': 'public, max-age=86400'
  })
  fs.createReadStream(full).pipe(res)
}

/* 任意文件：请求体直接流到磁盘，内存里不过一遍，500MB 以内都行 */
function handleUpload(req, res) {
  const rawName = String(req.headers['x-file-name'] || '')
  let orig = ''
  try {
    orig = rawName ? decodeURIComponent(rawName) : ''
  } catch {
    orig = rawName
  }
  orig = orig.replace(/[\\/\r\n"]/g, '').slice(-120)
  const rawExt = path.extname(orig).toLowerCase()
  const ext = /^\.[a-z0-9]{1,8}$/.test(rawExt) ? rawExt : '.bin'
  const name = crypto.randomBytes(16).toString('hex') + ext
  const full = path.join(DATA, 'img', name)
  const out = fs.createWriteStream(full)
  let size = 0
  let closed = false

  const fail = (code, msg) => {
    if (closed) return
    closed = true
    try { out.destroy() } catch {}
    try { fs.unlinkSync(full) } catch {}
    if (!res.headersSent) sendJSON(res, { ok: false, error: msg }, code)
  }

  req.on('data', c => {
    size += c.length
    if (size > MAX_UPLOAD) {
      fail(413, '单个文件超过 500MB')
      req.destroy()
    }
  })
  req.on('aborted', () => fail(400, '传到一半断了'))
  req.on('error', () => fail(400, '连接出错'))
  out.on('error', () => fail(500, '写盘失败'))
  out.on('finish', () => {
    if (closed) return
    closed = true
    sendJSON(res, {
      ok: true,
      name,
      size,
      mime: MIME[ext] || 'application/octet-stream',
      orig
    })
  })
  req.pipe(out)
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost')
  const pathname = url.pathname

  const remote = (req.socket.remoteAddress || '').replace('::ffff:', '')
  if (remote && remote !== '127.0.0.1' && remote !== '::1') logAccess(remote, req, pathname)

  try {
    if (req.method === 'GET' && pathname.startsWith('/media/')) return serveMedia(res, pathname)

    if (pathname.startsWith('/api/')) {
      if (CODE) {
        const ip = req.socket.remoteAddress || ''
        const local = ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1'
        const given = req.headers['x-code'] || url.searchParams.get('code') || ''
        if (!local && given !== CODE) {
          return sendJSON(res, { ok: false, need_code: true, error: '需要访问码' }, 401)
        }
      }

      if (req.method === 'GET') {
        if (pathname === '/api/health') return sendJSON(res, { ok: true, rev: store.rev, time: nowStr() })

        if (pathname === '/api/state') {
          const revRaw = url.searchParams.get('rev')
          const rev = revRaw === null || revRaw === '' ? null : Number(revRaw)
          return sendJSON(
            res,
            statePayload({
              view: url.searchParams.get('view') || 'all',
              q: (url.searchParams.get('q') || '').trim(),
              dev: (url.searchParams.get('dev') || '').trim(),
              rev: Number.isFinite(rev) ? rev : null
            })
          )
        }

        if (pathname === '/api/export') {
          const body = JSON.stringify(store.exportAll(), null, 2)
          const stamp = nowStr().replace(/[-: ]/g, '').slice(0, 13)
          return send(res, 200, body, {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Disposition': `attachment; filename="suishouchuan-${stamp}.json"`
          })
        }

        return sendJSON(res, { ok: false, error: 'not found' }, 404)
      }

      if (req.method === 'POST') {
        /* 单张图片 / 任意文件：手机端用 XHR 传，能拿到真实上传进度 */
        if (pathname === '/api/upload' || pathname === '/api/img') return handleUpload(req, res)

        const raw = await readBody(req)
        let payload = {}
        try {
          payload = raw.length ? JSON.parse(raw.toString('utf8')) : {}
        } catch {
          return sendJSON(res, { ok: false, error: '数据格式错误' }, 400)
        }

        const ids = Array.isArray(payload.ids) ? payload.ids : payload.id ? [payload.id] : []

        /* 客户端自报的布局数据（排查“底栏看不到”用），只落日志不入库 */
        if (pathname === '/api/clientlog') {
          const line =
            nowStr() + '  ' + (req.socket.remoteAddress || '').replace('::ffff:', '') + '  ' +
            JSON.stringify(payload).slice(0, 1500) + '\n'
          try {
            const f = path.join(DATA, 'client.log')
            if (fs.existsSync(f) && fs.statSync(f).size > 256 * 1024) fs.rmSync(f)
            fs.appendFileSync(f, line)
          } catch {}
          return sendJSON(res, { ok: true })
        }

        // 手机端请求都会带设备号；电脑端页面不带，视为"主人"，权限全开
        const callerDev = String(req.headers['x-device-id'] || '').trim()
        const allowAllDelete = !callerDev || DEV || store.settings.openDelete

        if (pathname === '/api/send') {
          const rawName = String(req.headers['x-device-name'] || '')
          let headerName = ''
          try {
            headerName = rawName ? decodeURIComponent(rawName) : ''
          } catch {
            headerName = rawName
          }
          const merged = {
            ...payload,
            devId: payload.devId || callerDev,
            devName: payload.devName || headerName
          }
          const added = store.add(merged)
          return sendJSON(res, { ok: true, ids: added, rev: store.rev })
        }
        if (pathname === '/api/fav') return sendJSON(res, { ok: true, count: store.fav(ids, !!payload.fav), rev: store.rev })
        if (pathname === '/api/move') return sendJSON(res, { ok: true, count: store.move(ids, payload.gid), rev: store.rev })
        if (pathname === '/api/delete') {
          const r = store.remove(ids, { dev: callerDev, allowAll: allowAllDelete })
          return sendJSON(res, {
            ok: true,
            count: r.removed,
            denied: r.denied,
            error: r.denied ? `有 ${r.denied} 条不是你发的，删不了` : '',
            rev: store.rev
          })
        }
        if (pathname === '/api/settings') {
          if (callerDev) return sendJSON(res, { ok: false, error: '只有电脑端能改这个开关' }, 403)
          const s = store.setSettings({ openDelete: payload.openDelete })
          return sendJSON(res, { ok: true, settings: { openDelete: !!s.openDelete, devMode: DEV }, rev: store.rev })
        }
        if (pathname === '/api/group') {
          const action = payload.action
          if (action === 'create') {
            const g = store.createGroup(payload.name)
            return sendJSON(res, { ok: true, id: g.id, rev: store.rev })
          }
          if (action === 'rename') {
            const g = store.renameGroup(payload.id, payload.name)
            return sendJSON(res, { ok: true, id: g.id, rev: store.rev })
          }
          if (action === 'delete') {
            store.deleteGroup(payload.id)
            return sendJSON(res, { ok: true, rev: store.rev })
          }
          return sendJSON(res, { ok: false, error: '未知操作' }, 400)
        }

        return sendJSON(res, { ok: false, error: 'not found' }, 404)
      }

      return sendJSON(res, { ok: false, error: 'method not allowed' }, 405)
    }

    if (DEV && viteMiddleware) {
      if (pathname === '/m' || pathname === '/m/') req.url = '/m.html'
      return viteMiddleware(req, res, () => sendJSON(res, { ok: false, error: 'not found' }, 404))
    }

    if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, pathname)
    return sendJSON(res, { ok: false, error: 'method not allowed' }, 405)
  } catch (e) {
    if (String(e.message).includes('请求过大')) return sendJSON(res, { ok: false, error: '请求过大' }, 413)
    return sendJSON(res, { ok: false, error: String(e.message || '服务端错误') }, 400)
  }
})

function listen(port, tries = 12) {
  server.once('error', err => {
    if (err.code === 'EADDRINUSE' && tries > 0) {
      console.log(`端口 ${port} 被占用，尝试 ${port + 1}`)
      listen(port + 1, tries - 1)
    } else {
      console.error('启动失败：', err.message)
      process.exit(1)
    }
  })
  server.listen(port, '0.0.0.0', () => {
    PORT = port
    const ips = lanIPs()
    const line = '='.repeat(52)
    console.log(line)
    console.log(' 随手传已启动')
    console.log(` 电脑端 : http://127.0.0.1:${port}`)
    ips.slice(0, 3).forEach(ip => console.log(` 手机端 : http://${ip}:${port}/m`))
    if (CODE) console.log(` 访问码 : ${CODE}`)
    console.log(` 数据目录: ${DATA}`)
    if (!fs.existsSync(path.join(DIST, 'index.html'))) {
      console.log(' 提示   : dist 未构建，先运行 npm run build（或开发模式 npm run dev）')
    }
    console.log(' 打不开 : 手机浏览器手动输 http://<上面的IP>:端口/m ；')
    console.log('          看 data/access.log 里有没有你手机的 IP，有记录说明网络通了、是被页面拦住')
    console.log(' 关闭窗口或按 Ctrl+C 停止')
    console.log(line)
  })
}

if (DEV) await setupDev()
listen(PORT)

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    store.flush()
    process.exit(0)
  })
}
