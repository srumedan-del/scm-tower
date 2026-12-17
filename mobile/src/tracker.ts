import * as Location from 'expo-location'
import * as TaskManager from 'expo-task-manager'
import { ApiError, apiPost } from './api'
import { db, deleteKv, getKv, setKv } from './db'
import { pollPing } from './ping'

// Dimuat aman: bila modul native tidak ada di build, aplikasi tetap terbuka tanpa penjaga.
let BackgroundTask: typeof import('expo-background-task') | null = null
try { BackgroundTask = require('expo-background-task') } catch { BackgroundTask = null }

const TASK_NAME = 'driver-trip-location'
const WATCHDOG_TASK = 'driver-tracking-watchdog'
const TRIP_KEY = 'tracking_trip'
const LAST_POINT_KEY = 'tracking_last_point'
const BATCH_SIZE = 100
// Titik disimpan saat kendaraan bergerak, dan tetap tiap 5 menit saat diam,
// agar admin bisa membedakan kendaraan parkir dari HP yang berhenti melacak.
const MOVE_METERS = 40
const HEARTBEAT_MS = 5 * 60_000
// Bacaan GPS yang perkiraan melesetnya lebih dari ini tidak dipakai sebagai posisi.
// 25 m terlalu ketat untuk HP kelas menengah di dalam kabin truk: banyak titik terbuang.
const MAX_ACCURACY_METERS = 50
// Kecepatan hitungan di atas ini dianggap loncatan GPS, bukan gerak kendaraan.
const MAX_SPEED_KMH = 150

type LastPoint = { lat: number; lng: number; at: number }

type TaskData = { locations: Location.LocationObject[] }

TaskManager.defineTask<TaskData>(TASK_NAME, async ({ data, error }) => {
  if (error || !data) return
  const tripNo = getKv<string>(TRIP_KEY)
  if (!tripNo) return
  let last = getKv<LastPoint>(LAST_POINT_KEY)
  for (const point of data.locations) {
    const heartbeatDue = !last || point.timestamp - last.at >= HEARTBEAT_MS
    const accurate = (point.coords.accuracy ?? 0) <= MAX_ACCURACY_METERS
    // Sinyal rutin tetap dikirim walau GPS kurang akurat, memakai posisi akurat terakhir.
    const here = accurate || !last ? { lat: point.coords.latitude, lng: point.coords.longitude } : { lat: last.lat, lng: last.lng }
    if (!accurate && !heartbeatDue) continue
    if (last && !heartbeatDue && distanceMeters(last, here) < MOVE_METERS) continue
    const speedKmh = pointSpeedKmh(point, last, here)
    last = { ...here, at: point.timestamp }
    setKv(LAST_POINT_KEY, last)
    db.runSync(
      'INSERT INTO locations (trip_id, latitude, longitude, speed_kmh, recorded_at) VALUES (?, ?, ?, ?, ?)',
      tripNo,
      here.lat,
      here.lng,
      speedKmh,
      new Date(point.timestamp).toISOString(),
    )
  }
  await flushLocations()
  // Cek permintaan ping admin; pakai bacaan GPS terbaru sebagai jawaban.
  const newest = data.locations[data.locations.length - 1]
  await pollPing(newest ? { latitude: newest.coords.latitude, longitude: newest.coords.longitude, accuracy: newest.coords.accuracy ?? null, at: newest.timestamp } : null)
})

/**
 * Penjaga berkala (WorkManager, sekitar tiap 15 menit): bila Android mematikan pelacakan trip yang masih berjalan,
 * hidupkan lagi, kirim titik yang tertunda, dan cek ping. Tidak bisa membangunkan aplikasi yang dihentikan paksa dari pengaturan.
 */
TaskManager.defineTask(WATCHDOG_TASK, async () => {
  try {
    const tripNo = getKv<string>(TRIP_KEY)
    if (tripNo) await resumeTracking(tripNo)
    await flushAllLocations()
    await pollPing(null, true)
    return BackgroundTask?.BackgroundTaskResult.Success
  } catch {
    return BackgroundTask?.BackgroundTaskResult.Failed
  }
})

/**
 * Kecepatan dari GPS; banyak HP melaporkan null/0 walau bergerak,
 * jadi dihitung dari jarak dan waktu sejak titik sebelumnya.
 */
function pointSpeedKmh(point: Location.LocationObject, last: LastPoint | null, here: { lat: number; lng: number }) {
  const reported = point.coords.speed
  if (reported != null && reported > 0) return reported * 3.6
  if (!last) return 0
  const hours = (point.timestamp - last.at) / 3_600_000
  if (hours <= 0) return 0
  const computed = distanceMeters(last, here) / 1000 / hours
  return computed > MAX_SPEED_KMH ? 0 : Math.round(computed * 10) / 10
}

/** Kirim semua titik yang menumpuk (maksimal 10 batch per panggilan). */
export async function flushAllLocations() {
  for (let i = 0; i < 10; i++) {
    const before = db.getFirstSync<{ n: number }>('SELECT COUNT(*) AS n FROM locations')?.n ?? 0
    if (!before) return
    await flushLocations()
    const after = db.getFirstSync<{ n: number }>('SELECT COUNT(*) AS n FROM locations')?.n ?? 0
    if (after >= before) return
  }
}

export async function flushLocations() {
  const points = db.getAllSync<{ id: number; trip_id: string; latitude: number; longitude: number; speed_kmh: number; recorded_at: string }>(
    'SELECT * FROM locations ORDER BY id LIMIT ?', BATCH_SIZE,
  )
  if (!points.length) return
  try {
    await apiPost('locations', { points: points.map(({ id: _id, ...point }) => point) })
    db.runSync('DELETE FROM locations WHERE id <= ?', points[points.length - 1].id)
  } catch (error) {
    // Titik yang ditolak server tidak akan pernah diterima, jadi jangan menumpuk.
    if (error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 401) {
      db.runSync('DELETE FROM locations WHERE id <= ?', points[points.length - 1].id)
    }
  }
}

/** Mengembalikan false jika izin ditolak; pengiriman tetap bisa berjalan tanpa pelacakan. */
export async function startTracking(tripNo: string) {
  const foreground = await Location.requestForegroundPermissionsAsync()
  if (!foreground.granted) return false
  const background = await Location.requestBackgroundPermissionsAsync()
  if (!background.granted) return false

  setKv(TRIP_KEY, tripNo)
  deleteKv(LAST_POINT_KEY)
  await Location.startLocationUpdatesAsync(TASK_NAME, {
    // GPS penuh tiap 15 detik; penyaringan jarak dan sinyal rutin dilakukan di atas.
    accuracy: Location.Accuracy.High,
    distanceInterval: 0,
    timeInterval: 15_000,
    deferredUpdatesInterval: 15_000,
    foregroundService: {
      notificationTitle: 'Trip sedang berjalan',
      notificationBody: 'Lokasi dicatat selama pengiriman',
      notificationColor: '#16302A',
    },
  })
  try { await BackgroundTask?.registerTaskAsync(WATCHDOG_TASK, { minimumInterval: 15 }) } catch { /* penjaga opsional */ }
  return true
}

/**
 * Lanjutkan pelacakan trip yang sedang berjalan bila Android sempat menghentikannya
 * (aplikasi ditutup paksa, HP restart). Tanpa dialog izin: hanya jika izin sudah diberikan.
 */
export async function resumeTracking(tripNo: string) {
  try {
    const background = await Location.getBackgroundPermissionsAsync()
    if (!background.granted) return
    const running = await Location.hasStartedLocationUpdatesAsync(TASK_NAME)
    if (running && getKv<string>(TRIP_KEY) === tripNo) return
    await startTracking(tripNo)
  } catch {
    // Pelacakan opsional; pengiriman tetap bisa berjalan.
  }
}

export async function stopTracking() {
  deleteKv(TRIP_KEY)
  deleteKv(LAST_POINT_KEY)
  if (await Location.hasStartedLocationUpdatesAsync(TASK_NAME)) {
    await Location.stopLocationUpdatesAsync(TASK_NAME)
  }
  try { await BackgroundTask?.unregisterTaskAsync(WATCHDOG_TASK) } catch { /* belum terdaftar */ }
}

export async function currentPosition() {
  try {
    const { granted } = await Location.requestForegroundPermissionsAsync()
    if (!granted) return null
    const position = await Location.getLastKnownPositionAsync() ?? await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced })
    return { lat: position.coords.latitude, lng: position.coords.longitude }
  } catch {
    return null
  }
}

/** Posisi terkini yang baru dibaca (bukan posisi tersimpan), untuk cek radius end trip. */
export async function freshPosition() {
  try {
    const { granted } = await Location.requestForegroundPermissionsAsync()
    if (!granted) return null
    const position = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High })
    return { lat: position.coords.latitude, lng: position.coords.longitude }
  } catch {
    return currentPosition()
  }
}

export function distanceMeters(from: { lat: number; lng: number }, to: { lat: number; lng: number }) {
  const toRad = (value: number) => (value * Math.PI) / 180
  const dLat = toRad(to.lat - from.lat)
  const dLng = toRad(to.lng - from.lng)
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(from.lat)) * Math.cos(toRad(to.lat)) * Math.sin(dLng / 2) ** 2
  return Math.round(6_371_000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)))
}
