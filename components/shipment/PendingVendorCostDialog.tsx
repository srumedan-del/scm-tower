'use client'

import { useEffect, useMemo, useState } from 'react'
import { ReceiptText, Search } from 'lucide-react'
import { DialogShell, DialogHeader, DialogCancelButton, dialogBodyClass, dialogFooterClass, formControlClass } from '@/components/ui/FormDialog'
import { getPendingExternalCosts, type ShipmentCostRow } from '@/app/(app)/shipment-cost/actions'
import { isCrossdocking } from '@/app/(app)/shipment-cost/utils'
import { displayVendorName } from '@/lib/vendor-display'
import { jakartaToday, workingDaysSince } from '@/lib/sla'

const docNo = (r: ShipmentCostRow) => r.pss_no ?? (r.crossdocking_id ? `CD-${r.crossdocking_id}` : String(r.id))
const vendorOf = (r: ShipmentCostRow) =>
  displayVendorName(r.transporter_name?.trim() || r.notes?.match(/(?:^|\|\s*)Vendor:\s*([^|]+)/i)?.[1]?.trim() || '') || 'Vendor belum ditentukan'
const dateOf = (iso: string | null) => (iso ? jakartaToday(new Date(iso)) : null)
const fmtDmy = (d: string | null) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : '-')

/** Tanggal acuan tertunda: tanggal Delivered, cadangan tanggal kirim lalu tanggal dokumen. */
const pendingSince = (r: ShipmentCostRow) => dateOf(r.delivery_time) ?? dateOf(r.dispatch_time) ?? r.document_date?.slice(0, 10) ?? null

export type PendingScope = 'month' | 'all'

/**
 * Shipment Delivered vendor eksternal (Trucking & Retail) yang biayanya belum diinput,
 * mis. invoice vendor terlambat atau lupa diisi. Klik baris untuk membuka form Input Biaya.
 */
export default function PendingVendorCostDialog({
  monthRows, monthLabel, initialScope, allRows, onAllRowsLoaded, onClose, onOpenRow,
}: {
  /** Baris tanpa biaya pada bulan aktif. */
  monthRows: ShipmentCostRow[]
  monthLabel: string
  initialScope: PendingScope
  /** Cache semua bulan (null = belum dimuat). */
  allRows: ShipmentCostRow[] | null
  onAllRowsLoaded: (rows: ShipmentCostRow[]) => void
  onClose: () => void
  onOpenRow: (row: ShipmentCostRow, scope: PendingScope) => void
}) {
  const [scope, setScope] = useState<PendingScope>(initialScope)
  const [model, setModel] = useState<'all' | 'Trucking' | 'Retail'>('all')
  const [vendor, setVendor] = useState('all')
  const [query, setQuery] = useState('')
  const [loadError, setLoadError] = useState<string | null>(null)

  useEffect(() => {
    if (scope !== 'all' || allRows) return
    let cancelled = false
    setLoadError(null)
    getPendingExternalCosts()
      .then((rows) => { if (!cancelled) onAllRowsLoaded(rows) })
      .catch((error: any) => { if (!cancelled) setLoadError(error?.message ?? 'Gagal memuat data') })
    return () => { cancelled = true }
  }, [scope, allRows, onAllRowsLoaded])

  const source = scope === 'month' ? monthRows : allRows
  const today = jakartaToday()

  const items = useMemo(() => (source ?? []).map((row) => {
    const since = pendingSince(row)
    return { row, vendor: vendorOf(row), since, days: since ? workingDaysSince(since, today) : null }
  }), [source, today])

  const vendors = useMemo(() => [...new Set(items.map((i) => i.vendor))].sort(), [items])

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    return items
      .filter((i) => model === 'all' || (i.row.cost_model === 'Retail' ? 'Retail' : 'Trucking') === model)
      .filter((i) => vendor === 'all' || i.vendor === vendor)
      .filter((i) => !q || [i.row.trip_id, docNo(i.row), i.row.customer_name, i.row.destination_city, i.vendor]
        .some((v) => (v ?? '').toLowerCase().includes(q)))
      .sort((a, b) => (b.days ?? -1) - (a.days ?? -1) || (a.row.trip_id ?? '').localeCompare(b.row.trip_id ?? '') || docNo(a.row).localeCompare(docNo(b.row)))
  }, [items, model, vendor, query])

  const truckingCount = items.filter((i) => i.row.cost_model !== 'Retail').length
  const th = 'px-3 py-2 whitespace-nowrap'
  const segBtn = (active: boolean) =>
    `rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${active ? 'bg-white text-indigo-700 shadow-2xs' : 'text-slate-500 hover:text-slate-800'}`

  return (
    <DialogShell onClose={onClose} size="6xl" guardDirty={false}>
      <DialogHeader
        icon={ReceiptText}
        title="Biaya vendor belum diinput"
        subtitle="Shipment vendor eksternal (Trucking & Retail), Delivered atau masih In Transit, tanpa biaya. Klik baris untuk mengisi biaya di form Input Biaya."
      />
      <div className={dialogBodyClass}>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-xl bg-slate-100 p-1" role="group" aria-label="Periode">
            <button type="button" onClick={() => setScope('month')} className={segBtn(scope === 'month')} aria-pressed={scope === 'month'}>
              {monthLabel} ({monthRows.length})
            </button>
            <button type="button" onClick={() => setScope('all')} className={segBtn(scope === 'all')} aria-pressed={scope === 'all'}>
              Semua bulan{allRows ? ` (${allRows.length})` : ''}
            </button>
          </div>
          <select value={model} onChange={(e) => setModel(e.target.value as typeof model)} aria-label="Model biaya" className={`${formControlClass} w-auto min-h-0 py-1.5 text-xs`}>
            <option value="all">Trucking & Retail</option>
            <option value="Trucking">Trucking ({truckingCount})</option>
            <option value="Retail">Retail ({items.length - truckingCount})</option>
          </select>
          <select value={vendor} onChange={(e) => setVendor(e.target.value)} aria-label="Vendor" className={`${formControlClass} w-auto min-h-0 py-1.5 text-xs`}>
            <option value="all">Semua vendor</option>
            {vendors.map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
          <div className="relative ml-auto">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" aria-hidden="true" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Cari Trip, PSS, customer, vendor..."
              aria-label="Cari shipment"
              className={`${formControlClass} min-h-0 w-64 py-1.5 pl-9 text-xs`}
            />
          </div>
        </div>

        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full min-w-[1040px] text-sm">
            <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
              <tr>
                <th className={th}>Trip</th>
                <th className={th}>PSS / CD</th>
                <th className={th}>Customer</th>
                <th className={th}>Kota Tujuan</th>
                <th className={`${th} text-center`}>DK/LK</th>
                <th className={th}>Vendor</th>
                <th className={th}>Model</th>
                <th className={th}>Tgl Kirim</th>
                <th className={th}>Tgl Delivered</th>
                <th className={`${th} text-right`} title="Hari kerja sejak Delivered, atau sejak kirim bila masih In Transit (Sabtu & Minggu tidak dihitung)">Tertunda</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {visible.map(({ row, vendor: v, days }) => (
                <tr
                  key={row.id}
                  onClick={() => onOpenRow(row, scope)}
                  onKeyDown={(e) => { if (e.key === 'Enter') onOpenRow(row, scope) }}
                  tabIndex={0}
                  className="cursor-pointer align-middle hover:bg-indigo-50/50 focus:bg-indigo-50/50 focus:outline-none"
                  title="Buka form Input Biaya"
                >
                  <td className="px-3 py-2 font-mono text-xs font-semibold text-indigo-600 whitespace-nowrap">{row.trip_id ?? '-'}</td>
                  <td className="px-3 py-2 font-mono text-xs font-semibold text-slate-800 whitespace-nowrap">
                    {docNo(row)}
                    {isCrossdocking(row) && <span className="ml-1.5 rounded bg-sky-50 px-1.5 py-0.5 font-sans text-[10px] font-semibold text-sky-700">CD</span>}
                  </td>
                  <td className="max-w-[220px] truncate px-3 py-2 text-slate-800" title={row.customer_name ?? ''}>{row.customer_name ?? '-'}</td>
                  <td className="px-3 py-2 text-slate-600 whitespace-nowrap">{row.destination_city ?? '-'}</td>
                  <td className="px-3 py-2 text-center font-semibold text-slate-700">{row.dk_lk ?? '-'}</td>
                  <td className="max-w-[160px] truncate px-3 py-2 text-slate-700" title={v}>{v}</td>
                  <td className="px-3 py-2 text-xs text-slate-600">{row.cost_model === 'Retail' ? 'Retail' : 'Trucking'}</td>
                  <td className="px-3 py-2 text-slate-600 whitespace-nowrap">{fmtDmy(dateOf(row.dispatch_time))}</td>
                  <td className="px-3 py-2 text-slate-600 whitespace-nowrap">{fmtDmy(dateOf(row.delivery_time))}</td>
                  <td className="px-3 py-2 text-right whitespace-nowrap">
                    {days == null ? <span className="text-slate-400">-</span> : (
                      <span className={`rounded-full px-2 py-0.5 text-xs font-bold tabular-nums ${days > 10 ? 'bg-rose-50 text-rose-700' : days > 5 ? 'bg-amber-50 text-amber-800' : 'bg-slate-100 text-slate-700'}`}>
                        {days} hari kerja
                      </span>
                    )}
                  </td>
                </tr>
              ))}
              {!visible.length && (
                <tr>
                  <td colSpan={10} className="px-4 py-8 text-center text-slate-400">
                    {scope === 'all' && !allRows
                      ? (loadError ? `Gagal memuat: ${loadError}` : 'Memuat shipment dari semua bulan…')
                      : items.length ? 'Tidak ada shipment yang cocok dengan filter.' : 'Semua shipment vendor eksternal sudah punya biaya.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-slate-500">
          Tertunda = hari kerja sejak tanggal Delivered, atau tanggal kirim bila masih In Transit (Sabtu &amp; Minggu tidak dihitung). Trip multi-drop yang biayanya sudah diisi di PSS lain tidak ditampilkan.
        </p>
      </div>
      <div className={dialogFooterClass}>
        <p className="text-sm text-slate-600">{visible.length} shipment ditampilkan</p>
        <DialogCancelButton onClose={onClose} label="Tutup" />
      </div>
    </DialogShell>
  )
}
