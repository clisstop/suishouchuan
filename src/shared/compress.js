/**
 * 图片压缩
 *
 * 策略（默认档：视觉无损优先）
 *  - PNG：用 oxipng（WASM）做真正的无损重编码，通常省 20%~40%
 *  - JPEG：用 mozjpeg（WASM）以 quality 92 重编码，肉眼看不出差别，通常省 40%~60%
 *  - 长边超过 2560 才缩放；缩完再压一遍
 *  - 压缩后比分片前还大，就保留原图
 *  - 严格无损模式：JPEG 不做重编码（只能省 5% 左右，不如直接传）
 */

const MAX_SIDE = 2560
const JPEG_QUALITY = 92
const JPEG_MIN_QUALITY = 78
const TARGET_BYTES = 1.4 * 1024 * 1024
const PNG_CONVERT_BYTES = 1.6 * 1024 * 1024
const WEBP_QUALITY = 0.92
const STRICT_LOSSLESS_JPEG = false

let oxiMod
let jpegMod

async function getOxipng() {
  if (oxiMod === undefined) {
    try {
      const m = await import('@jsquash/oxipng')
      oxiMod = m.optimise
    } catch (e) {
      console.warn('[compress] oxipng 不可用，改用原图', e)
      oxiMod = null
    }
  }
  return oxiMod
}

async function getJpeg() {
  if (jpegMod === undefined) {
    try {
      const m = await import('@jsquash/jpeg')
      jpegMod = m.encode
    } catch (e) {
      console.warn('[compress] mozjpeg 不可用，回退到 canvas 编码', e)
      jpegMod = null
    }
  }
  return jpegMod
}

function toBase64(buf) {
  const bytes = new Uint8Array(buf)
  const CHUNK = 0x8000
  let s = ''
  for (let i = 0; i < bytes.length; i += CHUNK) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK))
  }
  return btoa(s)
}

async function loadImage(file) {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(file)
    } catch {}
  }
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => {
      URL.revokeObjectURL(img.src)
      resolve(img)
    }
    img.onerror = reject
    img.src = URL.createObjectURL(file)
  })
}

function drawTo(img, maxSide) {
  const w0 = img.width
  const h0 = img.height
  const scale = Math.min(1, maxSide / Math.max(w0, h0))
  const w = Math.max(1, Math.round(w0 * scale))
  const h = Math.max(1, Math.round(h0 * scale))
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  ctx.drawImage(img, 0, 0, w, h)
  return { canvas, ctx, w, h, scaled: scale < 1 }
}

function canvasToBlob(canvas, type, quality) {
  return new Promise(resolve => canvas.toBlob(resolve, type, quality))
}

async function canvasToBuffer(canvas, type, quality) {
  const blob = await canvasToBlob(canvas, type, quality)
  return blob ? blob.arrayBuffer() : null
}

async function optimisePng(buf) {
  const oxi = await getOxipng()
  if (!oxi) return buf
  const before = buf.byteLength
  try {
    const out = await oxi(buf, { level: 2, interlace: false })
    return out && out.byteLength && out.byteLength < before ? out : buf
  } catch (e) {
    console.warn('[compress] oxipng 失败', e)
    return buf
  }
}

async function encodeJpeg(img, quality) {
  const { canvas, ctx } = drawTo(img, MAX_SIDE)
  const enc = await getJpeg()
  if (enc) {
    try {
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height)
      const buf = await enc(data, { quality })
      if (buf && buf.byteLength) return buf
    } catch (e) {
      console.warn('[compress] mozjpeg 失败，回退 canvas', e)
    }
  }
  return canvasToBuffer(canvas, 'image/jpeg', quality / 100)
}

/**
 * @param {File} file
 * @param {(p:number, label?:string)=>void} [onProgress] 粗粒度进度（0~90），剩下的收尾在调用方补齐
 * @returns {Promise<{data:string, mime:string, before:number, after:number, mode:string, name:string}>}
 */
export async function compressImage(file, onProgress = () => {}) {
  const tick = (p, label) => {
    try {
      onProgress(p, label)
    } catch {}
  }
  tick(6, '读取')
  const before = file.size || 0
  const type = (file.type || '').toLowerCase()
  const isPng = type === 'image/png' || /\.png$/i.test(file.name)
  const isGif = type === 'image/gif' || /\.gif$/i.test(file.name)
  const isJpeg = type === 'image/jpeg' || /\.jpe?g$/i.test(file.name)

  let img = null
  try {
    img = await loadImage(file)
  } catch {}
  tick(22, '解码')

  let out = null
  let mime = type || 'image/jpeg'
  let mode = 'raw'

  if (isGif) {
    out = await file.arrayBuffer()
    mode = 'gif'
  } else if (isPng) {
    tick(32, '调整尺寸')
    out = await optimisePng(await file.arrayBuffer())
    mime = 'image/png'
    mode = 'png-lossless'

    // 无损压完还是太大（照片型 PNG、未优化的截图），转 WebP：
    // 画质几乎看不出差别，体积常常只有原来的一到两成
    if (out.byteLength > PNG_CONVERT_BYTES && img) {
      tick(58, '转 WebP')
      const { canvas } = drawTo(img, MAX_SIDE)
      const blob = await canvasToBlob(canvas, 'image/webp', WEBP_QUALITY)
      if (blob && blob.type === 'image/webp') {
        const wbuf = await blob.arrayBuffer()
        if (wbuf.byteLength < out.byteLength) {
          out = wbuf
          mime = 'image/webp'
          mode = 'png→webp'
        }
      }
    }
  } else if (isJpeg && STRICT_LOSSLESS_JPEG) {
    out = await file.arrayBuffer()
    mime = 'image/jpeg'
    mode = 'jpeg-original'
  } else if (img) {
    tick(45, '重编码')
    let quality = JPEG_QUALITY
    out = await encodeJpeg(img, quality)
    mode = 'jpeg-q' + quality
    while (out && out.byteLength > TARGET_BYTES && quality > JPEG_MIN_QUALITY) {
      quality -= 6
      tick(quality > 84 ? 62 : 72, '降低质量重试')
      out = await encodeJpeg(img, quality)
      mode = 'jpeg-q' + quality
    }
    mime = 'image/jpeg'
  } else {
    out = await file.arrayBuffer()
    mode = 'raw'
  }
  tick(88, '打包')

  // 压完反而更大（已经是很优的图），保留原文件
  if (!out || out.byteLength >= before) {
    out = await file.arrayBuffer()
    mime = type || 'image/jpeg'
    mode = 'original'
  }

  return {
    data: toBase64(out),
    mime,
    before,
    after: out.byteLength,
    mode,
    name: file.name
  }
}
