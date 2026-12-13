/**
 * 图片压缩 Worker
 *
 * 为什么要单独开 Worker：解码、缩放、重编码、转二进制这些活以前都跑在页面主线程上，
 * 一张 4000×3000 的照片能把界面卡住一两秒（手机上更久），表现就是「点了发送就卡住」。
 * 放到 Worker 里之后，主线程只负责画进度条，气泡立刻出来、上传照样异步。
 *
 * 编码优先用 mozjpeg（jsquash），拿不到（旧内核 / 嵌套 worker 不可用）就退回
 * OffscreenCanvas 自带的编码器 —— 画质略差一点，但稳定且不会卡界面。
 */

const MAX_SIDE = 2560
const JPEG_QUALITY = 0.92
const JPEG_MIN_QUALITY = 0.78
const TARGET_BYTES = 1.4 * 1024 * 1024
const PNG_CONVERT_BYTES = 1.6 * 1024 * 1024
const SKIP_BELOW = 380 * 1024

let jpegEncode
let oxipngOptimise

async function getJpeg() {
  if (jpegEncode === undefined) {
    try {
      const m = await import('@jsquash/jpeg')
      jpegEncode = m.encode
    } catch {
      jpegEncode = null
    }
  }
  return jpegEncode
}

async function getOxipng() {
  if (oxipngOptimise === undefined) {
    try {
      const m = await import('@jsquash/oxipng')
      oxipngOptimise = m.optimise
    } catch {
      oxipngOptimise = null
    }
  }
  return oxipngOptimise
}

function drawTo(img, maxSide) {
  const w0 = img.width
  const h0 = img.height
  const scale = Math.min(1, maxSide / Math.max(w0, h0))
  const w = Math.max(1, Math.round(w0 * scale))
  const h = Math.max(1, Math.round(h0 * scale))
  const cv = new OffscreenCanvas(w, h)
  const cx = cv.getContext('2d', { willReadFrequently: true })
  cx.drawImage(img, 0, 0, w, h)
  return { cv, cx, w, h }
}

/* native 编码（兜底路径，也是 Worker 里最稳的一条） */
async function nativeEncode(cv, type, quality) {
  const blob = await cv.convertToBlob({ type, quality })
  return blob ? new Uint8Array(await blob.arrayBuffer()) : null
}

async function encodeJpeg(cv, cx, quality) {
  const enc = await getJpeg()
  if (enc) {
    try {
      const data = cx.getImageData(0, 0, cv.width, cv.height)
      const buf = await enc(data, { quality: Math.round(quality * 100) })
      if (buf && buf.byteLength) return new Uint8Array(buf)
    } catch {}
  }
  return nativeEncode(cv, 'image/jpeg', quality)
}

async function run(file, post) {
  const before = file.size || 0
  const type = (file.type || '').toLowerCase()
  const isPng = type === 'image/png' || /\.png$/i.test(file.name)
  const isGif = type === 'image/gif' || /\.gif$/i.test(file.name)

  /* 小图不折腾，直接原样传，省时间 */
  if (isGif || before <= SKIP_BELOW) {
    post(70, isGif ? '动画原样传' : '小图直接发')
    return { buf: new Uint8Array(await file.arrayBuffer()), mime: type || 'image/jpeg', before, after: before }
  }

  post(8, '解码')
  let img
  try {
    img = await createImageBitmap(file)
  } catch {
    post(90, '原图发送')
    return { buf: new Uint8Array(await file.arrayBuffer()), mime: type || 'image/jpeg', before, after: before }
  }

  post(20, '缩放')
  const { cv, cx } = drawTo(img, MAX_SIDE)

  let out = null
  let mime = type || 'image/jpeg'

  if (isPng) {
    post(32, 'PNG 优化')
    try {
      const oxi = await getOxipng()
      if (oxi) {
        const raw = new Uint8Array(await file.arrayBuffer())
        const r = await oxi(raw, { level: 2, interlace: false })
        if (r && r.byteLength && r.byteLength < raw.byteLength) out = new Uint8Array(r)
      }
    } catch {}
    if (!out || out.byteLength > PNG_CONVERT_BYTES) {
      post(52, 'PNG 转 WebP')
      const webp = await nativeEncode(cv, 'image/webp', 0.92)
      if (webp && (!out || webp.byteLength < out.byteLength)) {
        out = webp
        mime = 'image/webp'
      }
    }
    if (!out) out = new Uint8Array(await file.arrayBuffer())
  } else {
    let q = JPEG_QUALITY
    post(45, '重编码')
    out = await encodeJpeg(cv, cx, q)
    /* 最多再压一次：每次重编码都要几秒，手机上更久，宁可稍微大一点也不磨叽 */
    if (out && out.byteLength > TARGET_BYTES) {
      q = 0.84
      post(66, '再压一点')
      out = await encodeJpeg(cv, cx, q)
    }
    mime = 'image/jpeg'
  }

  /* 压完反而更大就保留原图 */
  if (!out || !out.byteLength || out.byteLength >= before) {
    post(85, '原图更小')
    out = new Uint8Array(await file.arrayBuffer())
    mime = type || 'image/jpeg'
  }

  post(92, '完成')
  return { buf: out, mime, before, after: out.byteLength }
}

self.onmessage = async ev => {
  const msg = ev.data || {}
  const id = msg.id
  const post = (p, label) => {
    try {
      self.postMessage({ id, p, label })
    } catch {}
  }
  try {
    const r = await run(msg.file, post)
    self.postMessage(
      { id, done: true, buf: r.buf, mime: r.mime, before: r.before, after: r.after },
      [r.buf.buffer]
    )
  } catch (e) {
    self.postMessage({ id, error: String((e && e.message) || e) })
  }
}
