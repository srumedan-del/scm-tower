import * as Battery from 'expo-battery'
import * as Location from 'expo-location'
import { ApiError, apiPost } from './api'
import { db, getKv } from './db'

const POLL_EVERY_MS = 30_000
let lastPollAt = 0
let polling = false

type Fix = { latitude: number; longitude: number; accuracy: number | null; at: number }

/** Posisi untuk menjawab ping: pakai bacaan GPS terbaru jika masih segar, selain itu baca langsung. */
async function pingPosition(latest: Fix | null): Promise<Fix | null> {
  if (latest && Date.now() - latest.at < 2 * 60_000) return latest
  try {
    const fresh = await Promise.race([
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
      new Promise<null>(resolve => setTimeout(() => resolve(null), 20_000)),
    ])
    if (fresh) return { latitude: fresh.coords.latitude, longitude: fresh.coords.longitude, accuracy: fresh.coords.accuracy ?? null, at: fresh.timestamp }
  } catch { /* lanjut ke posisi tersimpan */ }
  try {
    const known = await Location.getLastKnownPositionAsync()
    if (known) return { latitude: known.coords.latitude, longitude: known.coords.longitude, accuracy: known.coords.accuracy ?? null, at: known.timestamp }
  } catch { /* tidak ada posisi */ }
  return latest
}

async function collectStatus(tripNo: string | null) {
  const [fg, bg, gpsOn, level, optimized, tracking] = await Promise.all([
    Location.getForegroundPermissionsAsync().then(r => r.granted).catch(() => false),
    Location.getBackgroundPermissionsAsync().then(r => r.granted).catch(() => false),
    Location.hasServicesEnabledAsync().catch(() => true),
    Battery.getBatteryLevelAsync().catch(() => -1),
    Battery.isBatteryOptimizationEnabledAsync().catch(() => false),
    Location.hasStartedLocationUpdatesAsync('driver-trip-location').catch(() => false),
  ])
  const queued = db.getFirstSync<{ n: number }>('SELECT COUNT(*) AS n FROM locations')?.n ?? 0
  return {
    tracking,
    fg_permission: fg,
    bg_permission: bg,
    gps_on: gpsOn,
    battery_pct: level >= 0 ? Math.round(level * 100) : null,
    battery_optimized: optimized,
    queued_points: queued,
    trip_id: tripNo,
    last_point_at: getKv<{ at: number }>('tracking_last_point')?.at ? new Date(getKv<{ at: number }>('tracking_last_point')!.at).toISOString() : null,
  }
}

/**
 * Tanya server apakah admin meminta ping (sambil melaporkan status HP), lalu jawab dengan lokasi terbaru.
 * Dibatasi sekali per 30 detik; `force` dipakai watchdog. Gagal jaringan diabaikan, dicoba lagi nanti.
 */
export async function pollPing(latest: Fix | null = null, force = false) {
  if (polling || (!force && Date.now() - lastPollAt < POLL_EVERY_MS)) return
  polling = true
  lastPollAt = Date.now()
  try {
    const tripNo = getKv<string>('tracking_trip') ?? null
    const reply = await apiPost<{ ping: { id: number; trip_id: string | null } | null }>('ping-poll', { status: await collectStatus(tripNo) })
    if (!reply?.ping) return
    const position = await pingPosition(latest)
    const status = await collectStatus(tripNo)
    const issues = [!status.tracking && 'pelacakan mati', !status.bg_permission && 'izin lokasi bukan sepanjang waktu', !status.gps_on && 'GPS mati', status.battery_optimized && 'baterai dibatasi']
      .filter(Boolean).join(', ')
    await apiPost('ping-reply', {
      id: reply.ping.id,
      trip_id: reply.ping.trip_id ?? tripNo,
      latitude: position?.latitude ?? null,
      longitude: position?.longitude ?? null,
      accuracy: position?.accuracy ?? null,
      position_at: position ? new Date(position.at).toISOString() : null,
      battery_pct: status.battery_pct,
      issues,
    })
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return
  } finally {
    polling = false
  }
}
