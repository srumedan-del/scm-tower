'use client'

import { useCallback, useEffect, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Flag, Loader2, PackageCheck } from 'lucide-react'
import { DialogShell, DialogHeader } from '@/components/ui/FormDialog'
import { notify, showSuccess } from '@/lib/feedback'
import { adminFinishTrip, getTripPendingShipments } from '@/app/(app)/trips/actions'
import type { ShipmentTrackingRow } from '@/app/(app)/shipment/actions'
import PodPanel from '@/components/shipment/PodPanel'

type Props = {
  tripNo: string
  odometerStart?: number | null
  onDone?: () => void
  compact?: boolean
}

/** Tombol End Trip untuk admin bila driver lupa menutup trip. */
export function AdminEndTripButton({ tripNo, odometerStart, onDone, compact }: Props) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [km, setKm] = useState('')
  const [reason, setReason] = useState('Driver lupa end trip')
  const [error, setError] = useState<string | null>(null)
  const [busy, startTransition] = useTransition()
  // PSS yang belum selesai; admin mengisi POD manual dari sini sebelum End Trip.
  const [pending, setPending] = useState<ShipmentTrackingRow[] | null>(null)
  const [podShipment, setPodShipment] = useState<ShipmentTrackingRow | null>(null)

  const loadPending = useCallback(async () => {
    const result = await getTripPendingShipments(tripNo)
    if (result.error) { setError(result.error); return }
    setPending(result.rows ?? [])
  }, [tripNo])

  useEffect(() => {
    if (open) { setPending(null); void loadPending() }
  }, [open, loadPending])

  function submit() {
    const digits = km.replace(/\D/g, '')
    const odometerEnd = digits ? Number(digits) : null
    // KM akhir wajib: dipakai untuk jarak tempuh dan FCR (Surat Tugas, Shipment Cost).
    if (odometerEnd == null) {
      setError('KM akhir wajib diisi (lihat odometer kendaraan saat tiba di gudang)')
      return
    }
    if (pending && pending.length > 0) {
      setError(`Isi POD ${pending.length} PSS yang belum Delivered dulu (tombol Isi POD di atas).`)
      return
    }
    if (odometerStart != null && odometerEnd < odometerStart) {
      setError(`KM akhir lebih kecil dari KM awal (${odometerStart.toLocaleString('id-ID')})`)
      return
    }
    setError(null)
    startTransition(async () => {
      try {
        const result = await adminFinishTrip(tripNo, odometerEnd, reason)
        if (result.error) throw new Error(result.error)
        setOpen(false)
        void showSuccess({ title: 'Trip ditutup', message: tripNo })
        onDone?.()
        router.refresh()
      } catch (err: any) {
        setError(err?.message ?? 'Gagal menutup trip')
        notify.error('Gagal menutup trip', err?.message)
      }
    })
  }

  return (
    <>
      <button
        type="button"
        onClick={() => { setOpen(true); setError(null) }}
        className={compact
          ? 'inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-white px-2.5 py-1 text-xs font-semibold text-red-700 hover:bg-red-50'
          : 'mt-3 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-red-200 bg-white px-4 text-sm font-semibold text-red-700 transition-colors hover:bg-red-50'}
      >
        <Flag className={compact ? 'h-3.5 w-3.5' : 'h-4 w-4'} aria-hidden="true" />
        End Trip
      </button>

      {open && podShipment && (
        <PodPanel
          shipment={podShipment}
          onClose={() => setPodShipment(null)}
          onSaved={() => { setError(null); void loadPending() }}
        />
      )}

      {open && !podShipment && (
        <DialogShell onClose={() => !busy && setOpen(false)} size="md">
          <DialogHeader title={`End trip ${tripNo}`} icon={Flag} subtitle="Untuk driver yang lupa menutup trip. Semua pengiriman harus sudah selesai." />
          <div className="space-y-4 p-5">
            <div className="rounded-xl border border-slate-200">
              <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50 px-3 py-2 text-sm font-semibold text-slate-700">
                <span>PSS belum Delivered</span>
                {pending === null
                  ? <Loader2 className="h-4 w-4 animate-spin text-slate-400" aria-label="Memuat" />
                  : <span className={pending.length ? 'text-red-700' : 'text-green-700'}>{pending.length ? `${pending.length} PSS` : 'Semua selesai'}</span>}
              </div>
              {pending && pending.length > 0 && (
                <ul className="max-h-56 divide-y divide-slate-100 overflow-auto">
                  {pending.map(row => (
                    <li key={row.id} className="flex items-center justify-between gap-3 px-3 py-2">
                      <div className="min-w-0">
                        <div className="font-mono text-[13px] font-semibold text-slate-800">{row.pss_no ?? `#${row.id}`}</div>
                        <div className="truncate text-xs text-slate-500" title={row.customer_name ?? ''}>{row.customer_name ?? '-'} · {row.status}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setPodShipment(row)}
                        className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-emerald-200 bg-white px-2.5 py-1 text-xs font-semibold text-emerald-700 hover:bg-emerald-50"
                      >
                        <PackageCheck className="h-3.5 w-3.5" aria-hidden="true" /> Isi POD
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <label className="block">
              <span className="mb-1 block text-sm font-semibold text-slate-700">KM akhir <span className="text-red-600">*</span></span>
              <input
                value={km}
                inputMode="numeric"
                onChange={e => { const d = e.target.value.replace(/\D/g, ''); setKm(d ? Number(d).toLocaleString('id-ID') : '') }}
                className="inp font-mono"
                placeholder={odometerStart != null ? `Minimal ${odometerStart.toLocaleString('id-ID')} (KM awal)` : 'KM odometer saat tiba di gudang'}
                required
                aria-required="true"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-sm font-semibold text-slate-700">Alasan</span>
              <input value={reason} onChange={e => setReason(e.target.value)} className="inp" />
            </label>
            {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setOpen(false)} disabled={busy} className="rounded-xl border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">Batal</button>
              <button type="button" onClick={submit} disabled={busy} className="inline-flex items-center gap-2 rounded-xl bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-60">
                {busy && <Loader2 className="h-4 w-4 animate-spin" />}
                End Trip
              </button>
            </div>
          </div>
        </DialogShell>
      )}
    </>
  )
}
