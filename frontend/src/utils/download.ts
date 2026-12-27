import { apiUrl, authHeaders } from './api'

/** POST 取回文件并下载；文件名以响应头为准 */
export async function postDownload(path: string, body: unknown, fallbackName: string) {
  const res = await fetch(apiUrl(path), { method: 'POST', headers: authHeaders(), body: JSON.stringify(body) })
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    throw new Error(data.error || `导出失败 (${res.status})`)
  }
  const url = URL.createObjectURL(await res.blob())
  const a = document.createElement('a')
  a.href = url
  const m = (res.headers.get('Content-Disposition') || '').match(/filename\*=UTF-8''(.+)/)
  a.download = m ? decodeURIComponent(m[1]) : fallbackName
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}
