'use client'

import React, { useEffect, useRef, useState, useTransition } from 'react'
import dynamic from 'next/dynamic'
import {
  getActiveDriverLiveLocations,
  getTripFuelAuditLogs,
  getTripLocationHistory,
  getTripPodPhotos,
  type LiveDriverTrip,
  type TripPodPhoto,
} from '@/app/(app)/shipment/actions'
import type { RouteGap, RoutePoint } from './TripRouteMap'
import { smoothRoute } from './route-smoothing'
import { AdminEndTripButton } from './AdminEndTripButton'
import DriverPingPanel from './DriverPingPanel'
import { useAnimatedClose } from '@/components/ui/FormDialog'

const TripRouteMap = dynamic(() => import('./TripRouteMap'), {
  ssr: false,
  loading: () => <div className="grid h-[calc(100dvh-15rem)] min-h-[26rem] place-items-center rounded-xl bg-slate-100 text-sm text-slate-500">Memuat peta...</div>,
})
import {
  Truck,
  MapPin,
  Navigation,
  Fuel,
  RefreshCw,
  Clock,
  Radio,
  CheckCircle2,
  AlertTriangle,
  Receipt,
  Eye,
  Camera,
} from 'lucide-react'

/** Kecepatan dari HP; jika HP tidak melaporkannya, hitung dari dua titik terakhir. */
function estimateSpeedKmh(reported: number | null | undefined, points: RoutePoint[]) {
  if (Number(reported) > 0) return Math.round(Number(reported))
  if (points.length < 2) return 0
  const [from, to] = points.slice(-2)
  const seconds = (new Date(to.recorded_at).getTime() - new Date(from.recorded_at).getTime()) / 1000
  if (!(seconds >= 5 && seconds <= 600)) return 0
  const toRad = (value: number) => (value * Math.PI) / 180
  const dLat = toRad(to.latitude - from.latitude)
  const dLng = toRad(to.longitude - from.longitude)
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(from.latitude)) * Math.cos(toRad(to.latitude)) * Math.sin(dLng / 2) ** 2
  const meters = 6_371_000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
  return Math.round((meters / seconds) * 3.6)
}

const SIGNAL_LOST_MINUTES = 10
// Aplikasi mengirim titik minimal tiap 5 menit selama trip; jeda lebih dari ini berarti HP berhenti melacak.
const GPS_GAP_MINUTES = 10

/** Jeda antar titik GPS asli yang lebih lama dari GPS_GAP_MINUTES. */
function findGaps(points: RoutePoint[]): RouteGap[] {
  const gaps: RouteGap[] = []
  for (let i = 1; i < points.length; i++) {
    const from = new Date(points[i - 1].recorded_at).getTime()
    const to = new Date(points[i].recorded_at).getTime()
    if (to - from > GPS_GAP_MINUTES * 60_000) gaps.push({ from: points[i - 1].recorded_at, to: points[i].recorded_at })
  }
  return gaps
}

function gapLabel(gap: RouteGap) {
  const time = (value: string) => new Date(value).toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit' })
  const minutes = Math.round((new Date(gap.to).getTime() - new Date(gap.from).getTime()) / 60_000)
  const duration = minutes >= 60 ? `${Math.floor(minutes / 60)} jam ${minutes % 60} menit` : `${minutes} menit`
  return `${time(gap.from)}–${time(gap.to)} (${duration})`
}
const STATIONARY_METERS = 60
const STATIONARY_MINUTES = 5

function metersBetween(from: RoutePoint, to: RoutePoint) {
  const toRad = (value: number) => (value * Math.PI) / 180
  const dLat = toRad(to.latitude - from.latitude)
  const dLng = toRad(to.longitude - from.longitude)
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(from.latitude)) * Math.cos(toRad(to.latitude)) * Math.sin(dLng / 2) ** 2
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

/** Bergerak, diam (HP masih mengirim sinyal), atau tidak ada sinyal. */
function movementStatus(points: RoutePoint[], now = Date.now()) {
  if (!points.length) return null
  const last = points[points.length - 1]
  const lastAt = new Date(last.recorded_at).getTime()
  const time = (value: number) => new Date(value).toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit' })
  if (now - lastAt > SIGNAL_LOST_MINUTES * 60_000) {
    return { tone: 'lost' as const, label: `Tidak ada sinyal sejak ${time(lastAt)}` }
  }
  let since = lastAt
  for (let i = points.length - 1; i >= 0 && metersBetween(points[i], last) < STATIONARY_METERS; i--) {
    since = new Date(points[i].recorded_at).getTime()
  }
  if (lastAt - since >= STATIONARY_MINUTES * 60_000 || now - since >= STATIONARY_MINUTES * 60_000) {
    return { tone: 'idle' as const, label: `Diam sejak ${time(since)}` }
  }
  return { tone: 'moving' as const, label: 'Bergerak' }
}

const STATUS_STYLE = {
  moving: 'bg-green-100 text-green-800',
  idle: 'bg-amber-100 text-amber-800',
  lost: 'bg-red-100 text-red-800',
}

export default function DriverLiveTrackingMap() {
  const [trips, setTrips] = useState<LiveDriverTrip[]>([])
  // Simpan ID-nya saja: refresh otomatis tidak boleh mengganti trip yang dipilih admin.
  const [selectedTripId, setSelectedTripId] = useState<string | null>(null)
  const selectedTrip = trips.find(trip => trip.trip_id === selectedTripId) ?? null
  const setSelectedTrip = (trip: LiveDriverTrip | null) => setSelectedTripId(trip?.trip_id ?? null)
  const [fuelModalLogs, setFuelModalLogs] = useState<any[] | null>(null)
  const [fuelLoading, setFuelLoading] = useState(false)
  const [loading, startTransition] = useTransition()
  const [lastRefreshed, setLastRefreshed] = useState<Date>(new Date())
  const [route, setRoute] = useState<{ tripId: string; points: RoutePoint[] } | null>(null)
  const lastRecordedAt = selectedTrip?.last_location?.recorded_at ?? null

  // Jalur dimuat ulang saat trip berganti atau ada titik GPS baru.
  useEffect(() => {
    if (!selectedTripId) return
    let cancelled = false
    void getTripLocationHistory(selectedTripId).then(points => {
      if (!cancelled) setRoute({ tripId: selectedTripId, points: points as RoutePoint[] })
    })
    return () => { cancelled = true }
  }, [selectedTripId, lastRecordedAt])

  const [includeFinished, setIncludeFinished] = useState(false)
  // Ref agar refresh otomatis memakai pilihan terbaru.
  const includeFinishedRef = useRef(includeFinished)
  useEffect(() => {
    includeFinishedRef.current = includeFinished
    reload()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [includeFinished])

  function reload() {
    startTransition(async () => {
      const data = await getActiveDriverLiveLocations(includeFinishedRef.current)
      setTrips(data)
      setLastRefreshed(new Date())
      setSelectedTripId(current => (data.some(trip => trip.trip_id === current) ? current : data[0]?.trip_id ?? null))
    })
  }

  useEffect(() => {
    // Auto refresh every 20 seconds
    const interval = setInterval(() => {
      reload()
    }, 20000)
    return () => clearInterval(interval)
  }, [])

  const [podModal, setPodModal] = useState<TripPodPhoto[] | null>(null)
  // Modal POD dan BBM memudar 150 ms saat ditutup, sama seperti modal lain.
  const podClose = useAnimatedClose()
  const fuelClose = useAnimatedClose()
  const closePod = () => podClose.close(() => setPodModal(null))
  const closeFuel = () => fuelClose.close(() => setFuelModalLogs(null))
  const [podLoading, setPodLoading] = useState(false)
  function viewPods(tripId: string) {
    setPodLoading(true)
    setPodModal([])
    getTripPodPhotos(tripId).then(data => {
      setPodModal(data)
      setPodLoading(false)
    }).catch(() => setPodLoading(false))
  }

  function viewFuelLogs(tripId: string) {
    setFuelLoading(true)
    setFuelModalLogs([])
    getTripFuelAuditLogs(tripId).then(data => {
      setFuelModalLogs(data)
      setFuelLoading(false)
    })
  }

  const trackedCount = trips.filter(t => t.last_location).length
  const routePoints = route && route.tripId === selectedTripId ? route.points : []
  const speedKmh = estimateSpeedKmh(selectedTrip?.last_location?.speed_kmh, routePoints)
  const baseMovement = selectedTrip?.finished ? { tone: 'moving' as const, label: 'Trip selesai' } : movementStatus(routePoints)
  // Semua tujuan selesai tapi trip belum ditutup: driver sedang kembali ke SRU Medan.
  const returning = Boolean(selectedTrip && !selectedTrip.finished && selectedTrip.total_deliveries > 0 && selectedTrip.delivered_count >= selectedTrip.total_deliveries)
  const movement = returning && baseMovement ? { ...baseMovement, label: `Kembali ke gudang · ${baseMovement.label}` } : baseMovement
  const [showRaw, setShowRaw] = useState(false)
  const displayPoints = showRaw ? routePoints : smoothRoute(routePoints)
  const gaps = findGaps(routePoints)

  return (
    <div className="space-y-4">
      {/* Pilih trip dan aksi */}
      <div className="flex flex-wrap items-end gap-3">
        <label className="block min-w-0 flex-1 basis-80">
          <span className="mb-1.5 block text-[13px] font-medium text-slate-700">{includeFinished ? 'Trip aktif dan selesai 7 hari terakhir' : 'Trip aktif'} ({trips.length})</span>
          <select
            className="inp"
            value={selectedTrip?.trip_id ?? ''}
            onChange={event => setSelectedTrip(trips.find(trip => trip.trip_id === event.target.value) ?? null)}
            disabled={trips.length === 0}
          >
            {trips.length === 0 && <option value="">Tidak ada trip yang sedang berjalan</option>}
            {trips.map(trip => (
              <option key={trip.trip_id} value={trip.trip_id}>
                {[
                  trip.trip_id,
                  trip.driver_name ?? 'Driver belum ditugaskan',
                  trip.vehicle_nopol,
                  `${trip.delivered_count}/${trip.total_deliveries} terkirim`,
                  trip.finished ? 'selesai' : trip.last_location ? null : 'menunggu GPS',
                ].filter(Boolean).join(' · ')}
              </option>
            ))}
          </select>
        </label>
        <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm text-slate-600">
          <input type="checkbox" checked={includeFinished} onChange={event => setIncludeFinished(event.target.checked)} className="h-4 w-4 accent-indigo-600" />
          Trip selesai 7 hari
        </label>
        <span className="pb-3 text-xs text-slate-500">
          {trackedCount} dari {trips.length} terlacak · diperbarui {lastRefreshed.toLocaleTimeString('id-ID')}
        </span>
        <button
          type="button"
          onClick={reload}
          disabled={loading}
          className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-gray-300 bg-white px-4 text-sm font-medium text-slate-700 transition-colors hover:bg-gray-100 disabled:opacity-60"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          Refresh
        </button>
      </div>

      {selectedTrip ? (
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
          <div className="min-w-0 space-y-3">
          <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
            <TripRouteMap
              className="h-[calc(100dvh-15rem)] min-h-[26rem]"
              tripId={selectedTrip.trip_id}
              points={displayPoints}
              speedKmh={speedKmh}
              destinations={selectedTrip.destinations}
              gaps={gaps}
            />
          </div>
          {gaps.length > 0 && (
            <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-900">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <div>
                <p className="font-semibold">HP driver tidak mengirim lokasi {gaps.length}× selama trip</p>
                <p className="mt-0.5 text-[13px]">
                  {gaps.slice(0, 4).map(gapLabel).join(' · ')}{gaps.length > 4 ? ` · +${gaps.length - 4} lagi` : ''}.
                  Garis putus-putus abu-abu di peta hanya menyambung dua titik, bukan jalan yang dilalui.
                  Biasanya karena izin lokasi belum &quot;Izinkan sepanjang waktu&quot;, baterai aplikasi dibatasi, atau aplikasi ditutup.
                </p>
              </div>
            </div>
          )}
          <div className="flex flex-wrap items-start justify-between gap-3">
            <p className="text-xs text-slate-500">
              Titik merah: posisi terakhir driver. Garis terakota: jalur yang sudah dilalui{gaps.length ? '; putus-putus abu-abu: tanpa data GPS' : ''}
              {showRaw ? ` (${routePoints.length} titik asli GPS)` : ` (dihaluskan dari ${routePoints.length} titik GPS)`}.
              Titik cokelat: tujuan yang punya koordinat, hijau jika sudah selesai.
            </p>
            <label className="flex shrink-0 cursor-pointer items-center gap-2 text-xs font-medium text-slate-600">
              <input type="checkbox" checked={showRaw} onChange={event => setShowRaw(event.target.checked)} className="h-4 w-4 accent-indigo-600" />
              Tampilkan titik asli GPS
            </label>
          </div>
          </div>

          <div className="grid content-start gap-4 lg:grid-cols-3 xl:grid-cols-1">
            <section className="rounded-2xl border border-slate-200 bg-white p-4">
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-[0.08em] text-gold-700">Informasi trip</h3>
              <dl className="space-y-1.5 text-sm">
                <div className="flex justify-between gap-3"><dt className="text-slate-500">Driver</dt><dd className="text-right font-semibold text-slate-900">{selectedTrip.driver_name ?? '-'}</dd></div>
                <div className="flex justify-between gap-3"><dt className="text-slate-500">Kendaraan</dt><dd className="text-right font-semibold text-slate-900">{selectedTrip.vehicle_nopol ?? '-'}</dd></div>
                <div className="flex justify-between gap-3"><dt className="text-slate-500">Mulai</dt><dd className="font-semibold text-slate-900">{selectedTrip.started_at ? new Date(selectedTrip.started_at).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '-'}</dd></div>
                <div className="flex justify-between gap-3"><dt className="text-slate-500">KM awal</dt><dd className="font-mono font-semibold text-slate-900">{selectedTrip.odometer_start != null ? selectedTrip.odometer_start.toLocaleString('id-ID') : '-'}</dd></div>
                {selectedTrip.odometer_end != null && (
                  <div className="flex justify-between gap-3"><dt className="text-slate-500">KM akhir</dt><dd className="font-mono font-semibold text-slate-900">{selectedTrip.odometer_end.toLocaleString('id-ID')}{selectedTrip.odometer_start != null ? ` (${(selectedTrip.odometer_end - selectedTrip.odometer_start).toLocaleString('id-ID')} km)` : ''}</dd></div>
                )}
              </dl>
              {selectedTrip.started_at && !selectedTrip.completed_at && (
                <AdminEndTripButton tripNo={selectedTrip.trip_id} odometerStart={selectedTrip.odometer_start} onDone={reload} />
              )}
              {selectedTrip.started_at && !selectedTrip.completed_at && (
                <DriverPingPanel tripNo={selectedTrip.trip_id} onAnswered={reload} />
              )}
            </section>

            <section className="rounded-2xl border border-slate-200 bg-white p-4">
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-[0.08em] text-gold-700">Posisi terakhir</h3>
              {selectedTrip.last_location ? (
                <dl className="space-y-1.5 text-sm">
                  {movement && (
                    <div className="flex justify-between gap-3">
                      <dt className="text-slate-500">Status</dt>
                      <dd><span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${STATUS_STYLE[movement.tone]}`}>{movement.label}</span></dd>
                    </div>
                  )}
                  <div className="flex justify-between gap-3"><dt className="text-slate-500">Waktu</dt><dd className="font-semibold text-slate-900">{new Date(selectedTrip.last_location.recorded_at).toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta' })}</dd></div>
                  <div className="flex justify-between gap-3"><dt className="text-slate-500">Kecepatan</dt><dd className="font-semibold text-slate-900">{speedKmh} km/jam</dd></div>
                  <div className="flex justify-between gap-3"><dt className="text-slate-500">Koordinat</dt><dd className="font-mono text-xs text-slate-700">{selectedTrip.last_location.latitude.toFixed(6)}, {selectedTrip.last_location.longitude.toFixed(6)}</dd></div>
                </dl>
              ) : (
                <p className="flex items-start gap-2 text-sm text-amber-800">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  Driver belum memulai trip atau HP belum mengirim lokasi.
                </p>
              )}
            </section>

            <section className="rounded-2xl border border-slate-200 bg-white p-4">
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-[0.08em] text-gold-700">
                Tujuan ({selectedTrip.delivered_count}/{selectedTrip.total_deliveries} terkirim)
              </h3>
              <ol className="space-y-1 text-sm text-slate-700">
                {selectedTrip.customers.map((customer, index) => (
                  <li key={customer} className="flex gap-2"><span className="w-5 shrink-0 text-slate-400">{index + 1}.</span><span className="[overflow-wrap:anywhere]">{customer}</span></li>
                ))}
              </ol>
              {selectedTrip.delivered_count > 0 && (
                <button
                  type="button"
                  onClick={() => viewPods(selectedTrip.trip_id)}
                  className="mt-3 inline-flex min-h-11 items-center gap-2 rounded-xl border border-gray-300 bg-white px-4 text-sm font-medium text-slate-700 transition-colors hover:bg-gray-100"
                >
                  <Camera className="h-4 w-4" aria-hidden="true" />
                  Lihat foto POD
                </button>
              )}
            </section>

            <section className="rounded-2xl border border-slate-200 bg-white p-4">
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-[0.08em] text-gold-700">BBM trip ini</h3>
              <p className="text-sm font-semibold text-slate-900">{selectedTrip.total_fuel_liters.toFixed(1)} liter · Rp {selectedTrip.total_fuel_rupiah.toLocaleString('id-ID')}</p>
              <p className="mt-0.5 text-xs text-slate-500">{selectedTrip.fuel_logs_count}x pengisian</p>
              {selectedTrip.fuel_logs_count > 0 && (
                <button
                  type="button"
                  onClick={() => viewFuelLogs(selectedTrip.trip_id)}
                  className="mt-3 inline-flex min-h-11 items-center gap-2 rounded-xl border border-gray-300 bg-white px-4 text-sm font-medium text-slate-700 transition-colors hover:bg-gray-100"
                >
                  <Eye className="h-4 w-4" aria-hidden="true" />
                  Lihat foto struk
                </button>
              )}
            </section>
          </div>
        </div>
      ) : (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-12 text-center text-sm text-slate-500">
          {loading ? 'Memuat trip...' : 'Tidak ada trip driver internal yang sedang berjalan.'}
        </div>
      )}

      {/* MODAL FOTO POD PER TUJUAN */}
      {podModal && (
        <div data-closing={podClose.closing || undefined} className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs" onClick={closePod}>
          <div className="w-full max-w-3xl max-h-[90vh] overflow-y-auto rounded-2xl bg-white p-6 shadow-2xl space-y-4" onClick={event => event.stopPropagation()}>
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div className="flex items-center gap-2">
                <Camera className="h-5 w-5 text-emerald-600" />
                <h3 className="text-base font-bold text-slate-900">Bukti terima (POD) · {selectedTrip?.trip_id}</h3>
              </div>
              <button onClick={closePod} className="text-xl font-bold text-slate-400 hover:text-slate-600" aria-label="Tutup">×</button>
            </div>
            {podLoading ? (
              <p className="py-8 text-center text-sm text-slate-500">Memuat foto POD...</p>
            ) : podModal.length === 0 ? (
              <p className="py-8 text-center text-sm text-slate-500">Belum ada data pengiriman.</p>
            ) : (
              <div className="space-y-3">
                {podModal.map((pod, index) => (
                  <div key={pod.shipment_id} className="rounded-xl border border-slate-200 bg-slate-50/50 p-4">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <p className="text-sm font-bold text-slate-900">{index + 1}. {pod.customer_name ?? '-'}</p>
                        <p className="text-xs text-slate-500">{pod.reference_no}</p>
                      </div>
                      <div className="text-right text-xs">
                        <span className={`rounded-full px-2 py-0.5 font-semibold ${pod.status === 'Delivered' ? 'bg-green-100 text-green-800' : pod.status === 'Failed Delivery' ? 'bg-red-100 text-red-800' : 'bg-slate-100 text-slate-700'}`}>{pod.status}</span>
                        {pod.received_at && <p className="mt-1 text-slate-500">{new Date(pod.received_at).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</p>}
                      </div>
                    </div>
                    {pod.receiver_name && <p className="mt-2 text-sm text-slate-700">Penerima: <strong>{pod.receiver_name}</strong></p>}
                    {pod.failure_reason && <p className="mt-2 text-sm text-red-700">Alasan gagal: {pod.failure_reason}</p>}
                    {(pod.photo_url || pod.signature_url) ? (
                      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
                        {[['Foto bukti terima', pod.photo_url], ['Tanda tangan', pod.signature_url]].map(([label, url]) => url && (
                          <a key={label} href={url} target="_blank" rel="noopener noreferrer" className="block space-y-1">
                            <img src={url} alt={label ?? ''} className="h-40 w-full rounded-lg border border-slate-200 object-cover" />
                            <span className="block text-center text-[11px] font-semibold text-slate-500">{label} · klik untuk perbesar</span>
                          </a>
                        ))}
                      </div>
                    ) : pod.status === 'Delivered' ? (
                      <p className="mt-2 text-xs text-slate-500">Tidak ada foto.</p>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* MODAL AUDIT FOTO BBM (ODOMETER & STRUK SPBU) */}
      {fuelModalLogs && (
        <div data-closing={fuelClose.closing || undefined} className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
          <div className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl bg-white p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div className="flex items-center gap-2">
                <Fuel className="h-5 w-5 text-amber-600" />
                <h3 className="text-base font-bold text-slate-900 uppercase">
                  Audit Bukti Pengisian BBM En-Route
                </h3>
              </div>
              <button
                onClick={closeFuel}
                className="text-slate-400 hover:text-slate-600 text-xl font-bold"
              >
                ×
              </button>
            </div>

            {fuelLoading ? (
              <p className="py-8 text-center text-sm text-slate-500">Memuat log bukti BBM...</p>
            ) : fuelModalLogs.length === 0 ? (
              <p className="py-8 text-center text-sm text-slate-500">
                Belum ada pengisian BBM yang dicatat oleh driver pada trip ini.
              </p>
            ) : (
              <div className="space-y-4">
                {fuelModalLogs.map((log, idx) => (
                  <div key={log.id || idx} className="rounded-xl border border-slate-200 bg-slate-50/50 p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-sm text-slate-900">
                        {log.spbu_name_location || 'SPBU Pertamina'}
                      </span>
                      <span className="text-xs font-semibold text-slate-500">
                        {new Date(log.logged_at).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-3 text-xs font-mono">
                      <div className="bg-white p-2.5 rounded-lg border border-slate-200">
                        <span className="text-slate-400 block text-[10px]">VOLUME BBM</span>
                        <span className="font-bold text-slate-800 text-sm">{log.liters} L ({log.fuel_type})</span>
                      </div>
                      <div className="bg-white p-2.5 rounded-lg border border-slate-200">
                        <span className="text-slate-400 block text-[10px]">NOMINAL RUPIAH</span>
                        <span className="font-bold text-amber-700 text-sm">Rp {Number(log.amount_rupiah).toLocaleString('id-ID')}</span>
                      </div>
                    </div>

                    {/* 3 Photos Display */}
                    <div className="space-y-2 pt-2 border-t border-slate-200">
                      <span className="text-xs font-bold uppercase tracking-wider text-slate-600 block">
                        📸 3 Foto Bukti Verifikasi Driver:
                      </span>
                      <div className="grid grid-cols-3 gap-2">
                        {/* 1. Odo Sebelum */}
                        <div className="space-y-1 text-center">
                          <span className="text-[10px] font-semibold text-slate-500 block">1. Odo Sebelum</span>
                          {log.photo_odometer_before_url ? (
                            <img
                              src={log.photo_odometer_before_url}
                              alt="Odo Sebelum"
                              className="h-28 w-full object-cover rounded-lg border border-slate-200 shadow-xs"
                            />
                          ) : (
                            <div className="h-28 w-full bg-slate-200 rounded-lg flex items-center justify-center text-xs text-slate-400">
                              Tidak ada foto
                            </div>
                          )}
                        </div>

                        {/* 2. Odo Sesudah */}
                        <div className="space-y-1 text-center">
                          <span className="text-[10px] font-semibold text-slate-500 block">2. Odo Sesudah</span>
                          {log.photo_odometer_after_url ? (
                            <img
                              src={log.photo_odometer_after_url}
                              alt="Odo Sesudah"
                              className="h-28 w-full object-cover rounded-lg border border-slate-200 shadow-xs"
                            />
                          ) : (
                            <div className="h-28 w-full bg-slate-200 rounded-lg flex items-center justify-center text-xs text-slate-400">
                              Tidak ada foto
                            </div>
                          )}
                        </div>

                        {/* 3. Struk SPBU */}
                        <div className="space-y-1 text-center">
                          <span className="text-[10px] font-semibold text-slate-500 block">3. Struk Resmi</span>
                          {log.photo_receipt_url ? (
                            <img
                              src={log.photo_receipt_url}
                              alt="Struk SPBU"
                              className="h-28 w-full object-cover rounded-lg border border-slate-200 shadow-xs"
                            />
                          ) : (
                            <div className="h-28 w-full bg-slate-200 rounded-lg flex items-center justify-center text-xs text-slate-400">
                              Tidak ada foto
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="flex justify-end border-t border-slate-200 pt-3">
              <button
                onClick={closeFuel}
                className="rounded-xl bg-slate-800 px-5 py-2 text-xs font-bold text-white hover:bg-slate-700 transition-colors"
              >
                Tutup Audit
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
