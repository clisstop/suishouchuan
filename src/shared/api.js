const CODE_KEY = 'ss_code'

export const getCode = () => localStorage.getItem(CODE_KEY) || ''
export const setCode = v => localStorage.setItem(CODE_KEY, String(v || '').trim())

/* 手机端会设置它；电脑端不设置 → 请求里不带设备头，服务端视为"主人" */
const ME = { id: '', name: '' }
export function setDevice(info = {}) {
  ME.id = String(info.id || '')
  ME.name = String(info.name || '')
}
export function myDevice() {
  return { ...ME }
}

export async function request(path, { method = 'GET', body } = {}) {
  const headers = {}
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (getCode()) headers['X-Code'] = getCode()
  if (ME.id) headers['X-Device-Id'] = ME.id
  if (ME.name) headers['X-Device-Name'] = encodeURIComponent(ME.name)

  const res = await fetch(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  })

  if (res.status === 401) {
    const err = new Error('need code')
    err.needCode = true
    throw err
  }
  return res.json()
}

export const api = {
  state: ({ view = 'all', q = '', dev = '', rev = null }) =>
    request(
      `/api/state?view=${encodeURIComponent(view)}&q=${encodeURIComponent(q)}&dev=${encodeURIComponent(dev)}&rev=${rev ?? ''}`
    ),
  send: payload => request('/api/send', { method: 'POST', body: payload }),
  fav: (ids, value) => request('/api/fav', { method: 'POST', body: { ids, fav: value } }),
  move: (ids, gid) => request('/api/move', { method: 'POST', body: { ids, gid } }),
  remove: ids => request('/api/delete', { method: 'POST', body: { ids } }),
  group: payload => request('/api/group', { method: 'POST', body: payload }),
  settings: patch => request('/api/settings', { method: 'POST', body: patch })
}
