'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { BellRing, Loader2, Smartphone } from 'lucide-react'
import { getDriverPingStatus, requestDriverPing, type DriverPingStatus } from '@/app/(app)/shipment/actions'

const time = (value: string | null | undefined) =>
  value ? new Date(value).toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '-'

/** Tombol Ping: minta HP driver mengirim lokasi terakhir, lalu tampilkan jawabannya dan status HP. */
export default function DriverPingPanel({ tripNo, onAnswered }: { tripNo: string; onAnswered?: () => void }) {
  const [status, setStatus] = useState<DriverPingStatus | null>(null)
  const [waitingId, setWaitingId] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const answered = useRef(onAnswered)
  answered.current = onAnswered

  const refresh = useCallback(async () => {
    try { setStatus(await getDriverPingStatus(tripNo)) } catch { /* abaikan, coba lagi di putaran berikut */ }
  }, [tripNo])

  useEffect(() => { setWaitingId(null); setError(null); void refresh() }, [refresh])

  // Selama menunggu jawaban, cek tiap 5 detik.
  useEffect(() => {
    if (waitingId == null) return
    const timer = setInterval(() => { void refresh() }, 5000)
    return () => clearInterval(timer)
  }, [waitingId, refresh])

  useEffect(() => {
    if (waitingId != null && status?.request?.id === waitingId && status.request.fulfilled_at) {
      setWaitingId(null)
      answered.current?.()
    }
  }, [status, waitingId])

  async function ping() {
    setBusy(true); setError(null)
    const result = await requestDriverPing(tripNo)
    setBusy(false)
    if (!result.ok) { setError(result.error ?? 'Gagal'); return }
    setWaitingId(result.id ?? null)
    void refresh()
  }

  const request = status?.request
  const waiting = waitingId != null
  const device = status?.device.status as Record<string, any> | null | undefined
  const problems: string[] = []
  if (device) {
    if (device.tracking === false) problems.push('pelacakan mati')
    if (device.bg_permission === false) problems.push('izin lokasi bukan "sepanjang waktu"')
    if (device.gps_on === false) problems.push('GPS mati')
    if (device.battery_optimized === true) problems.push('baterai dibatasi')
  }

  return (
    <div className="mt-3 space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm">
      <button
        type="button"
        onClick={ping}
        disabled={busy || waiting}
        className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-3 py-2 font-semibold text-white disabled:opacity-60"
      >
        {busy || waiting ? <Loader2 className="size-4 animate-spin" /> : <BellRing className="size-4" />}
        {waiting ? 'Menunggu HP menjawab…' : 'Ping lokasi HP'}
      </button>
      {error && <p className="text-xs text-red-600">{error}</p>}
      {request && (
        <p className="text-xs text-slate-600">
          Ping {time(request.requested_at)}:{' '}
          {request.fulfilled_at
            ? <span className="font-semibold text-emerald-700">dijawab {time(request.fulfilled_at)}{request.latitude != null ? ` · ${request.latitude.toFixed(5)}, ${request.longitude?.toFixed(5)}` : ''}{request.battery_pct != null ? ` · baterai ${request.battery_pct}%` : ''}</span>
            : <span className="font-semibold text-amber-700">belum dijawab (HP mati, tanpa sinyal, atau aplikasi dihentikan)</span>}
        </p>
      )}
      {status?.device.seen_at && (
        <p className="flex items-start gap-1 text-xs text-slate-500">
          <Smartphone className="mt-0.5 size-3.5 shrink-0" />
          <span>
            Status HP {time(status.device.seen_at)}
            {device?.queued_points ? ` · ${device.queued_points} titik antre` : ''}
            {problems.length ? <span className="font-semibold text-red-600"> · {problems.join(', ')}</span> : <span className="text-emerald-700"> · normal</span>}
          </span>
        </p>
      )}
    </div>
  )
}
