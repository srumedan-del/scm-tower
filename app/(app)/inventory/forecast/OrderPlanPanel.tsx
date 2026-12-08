'use client'

import { useEffect, useMemo, useState, useTransition } from 'react'
import { Download, Plus, RefreshCw } from 'lucide-react'
import { SkeletonRows } from '@/components/ui/LoadingStates'
import { notify } from '@/lib/feedback'
import { monthStart, planItem, workingDaysBetween } from '@/lib/order-plan'
import { wibToday } from '@/lib/wib-time'
import { getEarlyWarning, type EarlyWarning } from './actions'

export type PlanOrderLine = { sku_code: string; item_name: string; uom: string; qty: string; intransit: string; keterangan: string }

const MONTH_NAMES = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember']
const monthLabel = (date: string) => `${MONTH_NAMES[Number(date.slice(5, 7)) - 1]} ${date.slice(0, 4)}`
const fmtDmy = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`
const num = (n: number) => n.toLocaleString('id-ID', { maximumFractionDigits: 1 })

export default function OrderPlanPanel({ onOrder }: { onOrder: (lines: PlanOrderLine[], periode: string) => void }) {
  const today = wibToday()
  const months = [1, 2, 3].map((n) => monthStart(today, n))
  const [month, setMonth] = useState(months[0])
  const [leadTime, setLeadTime] = useState('14')
  const [safetyDays, setSafetyDays] = useState('5')
  const [showAll, setShowAll] = useState(false)
  const [query, setQuery] = useState('')
  const [data, setData] = useState<EarlyWarning | null>(null)
  /** Qty yang diubah manual dan item yang tidak diikutkan. */
  const [edited, setEdited] = useState<Record<string, string>>({})
  const [skipped, setSkipped] = useState<Set<string>>(new Set())
  const [loading, startLoading] = useTransition()

  function load() {
    startLoading(async () => {
      const result = await getEarlyWarning()
      if (result.error) return notify.error('Gagal menghitung rencana pesan', result.error)
      setData(result.data ?? null)
    })
  }

  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const plan = useMemo(() => {
    if (!data) return []
    const ctx = { today: wibToday(), month, salesWorkingDays: data.working_days, leadTime: Number(leadTime) || 0, safetyDays: Number(safetyDays) || 0 }
    return data.rows
      .map((row) => ({ ...row, ...planItem(row, ctx) }))
      .sort((a, b) => Number(b.qty > 0) - Number(a.qty > 0) || Number(b.urgent) - Number(a.urgent) || a.order_by.localeCompare(b.order_by) || a.sku_code.localeCompare(b.sku_code))
  }, [data, month, leadTime, safetyDays])

  type Row = (typeof plan)[number]
  const qtyOf = (row: Row) => (edited[row.sku_code] == null ? row.qty : Number(edited[row.sku_code]) || 0)
  const chosen = plan.filter((row) => !skipped.has(row.sku_code) && qtyOf(row) > 0)
  const q = query.trim().toUpperCase()
  const rows = plan.filter((row) => (showAll || row.qty > 0) && (!q || row.sku_code.includes(q) || row.item_name.toUpperCase().includes(q)))
  const label = monthLabel(month)

  const toggle = (sku: string) => setSkipped((current) => {
    const next = new Set(current)
    if (next.has(sku)) next.delete(sku); else next.add(sku)
    return next
  })

  function order() {
    if (!chosen.length) return notify.error('Belum ada item dipilih', 'Centang item dengan qty di atas 0.')
    onOrder(chosen.map((row) => ({
      sku_code: row.sku_code, item_name: row.item_name, uom: (row.uom ?? '').toUpperCase(), qty: String(qtyOf(row)),
      intransit: String(row.intransit), keterangan: row.urgent ? 'MENDESAK' : '',
    })), label.toUpperCase())
  }

  async function download() {
    if (!chosen.length) return notify.error('Tidak ada item untuk diunduh')
    const XLSX = await import('xlsx')
    const sheet = XLSX.utils.json_to_sheet(chosen.map((row, index) => ({
      No: index + 1, 'Kode item': row.sku_code, 'Nama item': row.item_name, Satuan: row.uom ?? '', 'AVG/bln': row.avg3,
      Stok: row.stock, 'Akan datang': row.incoming, 'Perkiraan stok awal bulan': row.opening, [`Kebutuhan ${label}`]: row.need,
      Buffer: row.buffer, 'Qty pesan': qtyOf(row), 'Pesan paling lambat': row.urgent ? 'Segera' : fmtDmy(row.order_by),
    })))
    sheet['!cols'] = [5, 22, 48, 8, 10, 10, 12, 24, 22, 10, 11, 20].map((wch) => ({ wch }))
    const book = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(book, sheet, 'Rencana pesan')
    XLSX.writeFile(book, `Rencana-pesan-${month.slice(0, 7)}.xlsx`)
  }

  const field = 'min-h-10 rounded-xl border border-slate-300 bg-white px-3 text-sm tabular-nums'
  const button = 'inline-flex min-h-10 items-center gap-2 rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60'
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
        <div className="flex flex-wrap items-end gap-3 text-sm">
          <label className="grid gap-1 font-medium text-slate-700">Periode
            <select value={month} onChange={(e) => { setMonth(e.target.value); setEdited({}) }} className={field}>
              {months.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
            </select>
          </label>
          <label className="grid gap-1 font-medium text-slate-700">Lead time (hari kerja)<input inputMode="numeric" value={leadTime} onChange={(e) => setLeadTime(e.target.value.replace(/\D/g, ''))} className={`${field} w-24 text-right`} /></label>
          <label className="grid gap-1 font-medium text-slate-700">Safety (hari kerja)<input inputMode="numeric" value={safetyDays} onChange={(e) => setSafetyDays(e.target.value.replace(/\D/g, ''))} className={`${field} w-24 text-right`} /></label>
          <button type="button" onClick={load} disabled={loading} className={button}><RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" /> Muat ulang</button>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => void download()} className={button}><Download className="h-4 w-4" aria-hidden="true" /> Excel</button>
          <button type="button" onClick={order} className="inline-flex min-h-10 items-center gap-2 rounded-xl bg-indigo-600 px-4 text-[14px] font-semibold text-white hover:bg-indigo-500">
            <Plus className="h-4 w-4" aria-hidden="true" /> Buat permintaan dari {chosen.length} item
          </button>
        </div>
      </div>

      {data && (
        <p className="text-xs text-slate-500">
          {label}: {workingDaysBetween(month, monthStart(month, 1))} hari kerja. Qty pesan = kebutuhan bulan + buffer (lead time + safety) − perkiraan stok tanggal 1, dibulatkan per karton.
          Stok SIRUP {data.snapshot_date ? fmtDmy(data.snapshot_date) : '—'}; rata-rata pemakaian 3 bulan penuh terakhir. Qty bisa diubah sebelum dibuat permintaan.
        </p>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Cari kode / nama" aria-label="Cari item" className="min-h-9 w-56 rounded-xl border border-slate-300 bg-white px-3 text-sm" />
        <label className="inline-flex items-center gap-2 text-sm font-medium text-slate-700">
          <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} className="h-4 w-4 rounded border-slate-300" /> Tampilkan yang tidak perlu dipesan
        </label>
      </div>

      <div className="data-list-scroll max-h-[calc(100vh-24rem)] overflow-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
        <table className="w-full min-w-[1180px] text-[14px]">
          <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-50 text-left text-[12px] font-bold uppercase tracking-wider text-slate-800">
            <tr>
              <th className="w-8 px-3 py-3"><span className="sr-only">Pilih</span></th>
              <th className="px-3 py-3">Item</th>
              <th className="px-3 py-3 text-right">AVG/bln</th>
              <th className="px-3 py-3 text-right">Stok</th>
              <th className="px-3 py-3 text-right">Akan datang</th>
              <th className="px-3 py-3 text-right">Stok tgl 1</th>
              <th className="px-3 py-3 text-right">Kebutuhan</th>
              <th className="px-3 py-3 text-right">Qty pesan</th>
              <th className="px-3 py-3 text-right">Karton</th>
              <th className="px-3 py-3">Pesan paling lambat</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 font-medium">
            {loading && <SkeletonRows cols={10} />}
            {!loading && rows.length === 0 && <tr><td colSpan={10} className="px-4 py-10 text-center text-slate-400">Tidak ada item yang perlu dipesan.</td></tr>}
            {!loading && rows.map((row) => {
              const included = !skipped.has(row.sku_code) && qtyOf(row) > 0
              return (
                <tr key={row.sku_code} className={included ? 'bg-indigo-50/40' : undefined}>
                  <td className="px-3 py-2.5"><input type="checkbox" checked={included} disabled={qtyOf(row) <= 0} onChange={() => toggle(row.sku_code)} aria-label={`Pilih ${row.sku_code}`} className="h-4 w-4 rounded border-slate-300" /></td>
                  <td className="px-3 py-2.5">
                    <div className="font-mono font-semibold text-slate-800">{row.sku_code}</div>
                    <div className="max-w-[320px] truncate text-xs text-slate-500" title={row.item_name}>{row.item_name || '—'}</div>
                    {row.runsOutBefore && <div className="text-xs font-semibold text-rose-700">Terancam habis sebelum tanggal 1</div>}
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{num(row.avg3)}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{num(row.stock)}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-sky-700">{row.incoming ? num(row.incoming) : '—'}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{num(row.opening)}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{num(row.need)}</td>
                  <td className="px-3 py-2.5 text-right">
                    <input inputMode="numeric" value={edited[row.sku_code] ?? String(row.qty)} onChange={(e) => setEdited((current) => ({ ...current, [row.sku_code]: e.target.value.replace(/\D/g, '') }))} aria-label={`Qty pesan ${row.sku_code}`} className="min-h-9 w-28 rounded-lg border border-slate-300 bg-white px-2 text-right font-bold tabular-nums text-indigo-700" />
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-slate-600">
                    {edited[row.sku_code] == null && row.cartons != null ? num(row.cartons) : row.boxUnchecked ? <span className="text-xs text-amber-700" title={`Isi karton di master: ${row.box}`}>cek isi karton</span> : '—'}
                  </td>
                  <td className={`whitespace-nowrap px-3 py-2.5 ${row.urgent ? 'font-bold text-rose-700' : 'text-slate-600'}`}>{row.qty <= 0 ? '—' : row.urgent ? 'Segera' : fmtDmy(row.order_by)}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}
