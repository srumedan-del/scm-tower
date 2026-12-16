/**
 * Antrean titik GPS di penyimpanan HP (localStorage). Setiap titik langsung disimpan lokal,
 * lalu dikirim per batch ke server bila ada koneksi. Titik yang gagal terkirim tetap di antrean
 * dan dicoba lagi, jadi lokasi tidak hilang saat melewati daerah tanpa sinyal.
 * Server memakai upsert pada (trip_id, driver_id, recorded_at), sehingga kirim ulang aman.
 */
export type QueuedPoint = {
  trip_id: string
  latitude: number
  longitude: number
  speed_kmh: number
  distance_from_last_meters: number
  recorded_at: string
}

export type SendResult = { success: boolean; error?: string }

const KEY = 'scm-driver-gps-queue-v1'
const MAX_POINTS = 15_000
const BATCH_SIZE = 200
const RETRY_BASE_MS = 15_000
const RETRY_MAX_MS = 120_000

const pointKey = (point: QueuedPoint) => `${point.trip_id}|${point.recorded_at}`

function read(): QueuedPoint[] {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(KEY) ?? '[]')
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function write(points: QueuedPoint[]) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(points))
  } catch {
    // Penyimpanan penuh: buang separuh titik tertua agar titik terbaru tetap tersimpan.
    try { window.localStorage.setItem(KEY, JSON.stringify(points.slice(Math.floor(points.length / 2)))) } catch { /* abaikan */ }
  }
  window.dispatchEvent(new Event('gps-queue-change'))
}

export function pendingGpsCount() {
  return typeof window === 'undefined' ? 0 : read().length
}

export function lastQueuedPoint(tripId: string): QueuedPoint | null {
  const queue = read()
  for (let i = queue.length - 1; i >= 0; i--) if (queue[i].trip_id === tripId) return queue[i]
  return null
}

export function enqueueGpsPoint(point: QueuedPoint) {
  const queue = read()
  if (queue.some(item => pointKey(item) === pointKey(point))) return
  queue.push(point)
  write(queue.length > MAX_POINTS ? queue.slice(queue.length - MAX_POINTS) : queue)
}

let flushing = false
let failures = 0
let nextAttemptAt = 0

/** Kirim antrean per batch; berhenti saat gagal dan coba lagi dengan jeda yang makin panjang. */
export async function flushGpsQueue(send: (points: QueuedPoint[]) => Promise<SendResult>, force = false) {
  if (flushing || (typeof navigator !== 'undefined' && navigator.onLine === false)) return
  if (!force && Date.now() < nextAttemptAt) return
  flushing = true
  try {
    for (;;) {
      const batch = read().slice(0, BATCH_SIZE)
      if (!batch.length) break
      let result: SendResult
      try { result = await send(batch) } catch { result = { success: false } }
      if (!result.success) {
        failures += 1
        nextAttemptAt = Date.now() + Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** (failures - 1))
        break
      }
      const sent = new Set(batch.map(pointKey))
      write(read().filter(point => !sent.has(pointKey(point))))
      failures = 0
      nextAttemptAt = 0
    }
  } finally {
    flushing = false
  }
}
