/** Kirim push data-only lewat Expo Push Service untuk membangunkan aplikasi driver (ping). Gagal tidak menghentikan ping. */
export async function sendPingPush(token: string | null | undefined, pingId: number) {
  if (!token || !/^Expo(nent)?PushToken\[.+\]$/.test(token)) return false
  try {
    const response = await fetch('https://exp.host/--/api/v2/push/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ to: token, data: { type: 'ping', id: pingId }, priority: 'high', ttl: 600, _contentAvailable: true }),
      signal: AbortSignal.timeout(8000),
    })
    return response.ok
  } catch {
    return false
  }
}
