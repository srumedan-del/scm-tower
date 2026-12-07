'use client'

import { useMemo, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { AlertTriangle, Download, Pencil, ReceiptText } from 'lucide-react'
import {
  DialogShell, DialogHeader, DialogCancelButton, FormField,
  dialogBodyClass, dialogFooterClass, dialogPrimaryClass, formControlClass,
} from '@/components/ui/FormDialog'
import { notify } from '@/lib/feedback'
import { monthLabel } from '@/lib/data-period'
import { saveFreightPo } from './actions'
import type { FreightRecap, RecapRow, RecapTripOption } from './types'

const fmtDmy = (d: string | null) => (d ? d.slice(0, 10).split('-').reverse().join('/') : '—')
const rp = (n: number) => `Rp${Math.round(n).toLocaleString('id-ID')}`

export default function RecapClient({ recap, months, month }: { recap: FreightRecap; months: string[]; month: string }) {
  const router = useRouter()
  const [query, setQuery] = useState('')
  const [issuesOnly, setIssuesOnly] = useState(false)
  const [editing, setEditing] = useState<RecapRow | null>(null)
  const [switching, startSwitch] = useTransition()

  const inMonth = useMemo(() => recap.rows.filter((row) => month === 'all' || row.date.startsWith(month)), [recap.rows, month])
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    return inMonth.filter((row) => (!issuesOnly || row.issues.length > 0) && (!q || [
      row.poga_no, row.pq_no, row.ppr_no, row.trip_no, row.vendor, row.invoice_no, row.pa_no,
      ...row.shipments.flatMap((item) => [item.pss_no, item.portal_pss_no, item.customer_name, item.city, item.spab_no]),
    ].some((value) => (value ?? '').toLowerCase().includes(q))))
  }, [inMonth, issuesOnly, query])

  const withPo = inMonth.filter((row) => row.poga_no)
  const waitingPa = withPo.filter((row) => row.invoice_no && !row.pa_no)
  const issueCount = inMonth.filter((row) => row.issues.length > 0).length

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold">Rekapan PQ Ekspedisi</h1>
          <p className="mt-0.5 text-[14px] text-muted">
            PQ, POGA, dan PPR vendor trucking dari NAV, dipasangkan dengan trip dan biaya di Shipment Cost.
            {recap.syncedAt && <> Data NAV: {new Date(recap.syncedAt).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'short' })}.</>}
          </p>
        </div>
        <a
          href={`/api/rekapan-ekspedisi/export?month=${month}`}
          className="inline-flex min-h-10 items-center gap-2 rounded-xl bg-indigo-600 px-4 text-[14px] font-semibold text-white shadow-xs transition-colors hover:bg-indigo-500"
        >
          <Download className="h-4 w-4" aria-hidden="true" /> Unduh Excel
        </a>
      </header>

      {recap.error && (
        <p role="alert" className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-800">Rekapan gagal dimuat: {recap.error}</p>
      )}

      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="Ringkasan">
        <Kpi label="POGA ekspedisi" value={String(withPo.length)} note={month === 'all' ? `sejak ${monthLabel(months[months.length - 1])}` : monthLabel(month)} />
        <Kpi label="Total biaya kirim" value={rp(withPo.reduce((sum, row) => sum + row.total, 0))} note="POGA saja, termasuk PPN" />
        <Kpi label="Belum ada pengajuan dana" value={String(waitingPa.length)} note={`${rp(waitingPa.reduce((sum, row) => sum + row.total, 0))}, invoice sudah ada`} />
        <Kpi label="Perlu dicek" value={String(issueCount)} note="POGA atau trip" bad={issueCount > 0} />
      </section>

      <div className="flex flex-wrap items-center gap-3">
        <select
          aria-label="Bulan"
          value={month}
          disabled={switching}
          onChange={(e) => { const next = e.target.value; startSwitch(() => router.push(`/rekapan-ekspedisi?month=${next}`)) }}
          className={`${formControlClass} !w-auto`}
        >
          {months.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
          <option value="all">Semua bulan</option>
        </select>
        <input type="search" aria-label="Cari" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Cari POGA, PSS, customer, invoice" className={`${formControlClass} !w-72`} />
        <label className="inline-flex items-center gap-2 text-sm font-medium text-slate-700">
          <input type="checkbox" checked={issuesOnly} onChange={(e) => setIssuesOnly(e.target.checked)} className="h-4 w-4 rounded border-slate-300" />
          Hanya yang perlu dicek
        </label>
      </div>

      <div className="data-list-scroll relative max-h-[calc(100vh-20rem)] min-h-72 overflow-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
        <table className="w-full min-w-[1280px] text-[14px]">
          <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-50 text-left text-[13px] font-bold uppercase tracking-wider text-slate-800">
            <tr>
              <th className="px-4 py-3">Tanggal</th>
              <th className="px-4 py-3">POGA / PQ / PPR</th>
              <th className="px-4 py-3">Ekspedisi</th>
              <th className="px-4 py-3">Tujuan dan barang</th>
              <th className="whitespace-nowrap px-4 py-3">Diterima / POD</th>
              <th className="px-4 py-3 text-right">Biaya</th>
              <th className="px-4 py-3">Invoice / PA</th>
              <th className="px-4 py-3">Perlu dicek</th>
              <th className="px-4 py-3"><span className="sr-only">Aksi</span></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 font-medium">
            {visible.length === 0 && (
              <tr><td colSpan={9} className="px-4 py-10 text-center text-slate-500">{inMonth.length ? 'Tidak ada yang sesuai filter.' : 'Belum ada POGA ekspedisi untuk bulan ini.'}</td></tr>
            )}
            {visible.map((row) => (
              <tr key={row.key} className="align-top">
                <td className="whitespace-nowrap px-4 py-3 tabular-nums text-slate-700">{fmtDmy(row.date)}</td>
                <td className="whitespace-nowrap px-4 py-3 font-mono text-[13px]">
                  <div className="font-semibold text-indigo-700">{row.poga_no ?? 'Belum ada POGA'}</div>
                  <div className="text-slate-600">{row.pq_no ?? '—'}</div>
                  <div className="text-slate-600">{row.ppr_no ?? '—'}</div>
                </td>
                <td className="whitespace-nowrap px-4 py-3">
                  <div className="font-semibold text-slate-900">{row.vendor}</div>
                  <div className="text-slate-600">{row.vehicle ?? '—'}</div>
                  <div className="font-mono text-xs text-slate-500">{row.trip_no ?? 'tanpa trip'}</div>
                </td>
                <td className="min-w-[280px] px-4 py-3">
                  {row.shipments.length === 0 && <span className="text-slate-600">{row.description || '—'}</span>}
                  <ul className="space-y-2">
                    {row.shipments.map((item, i) => (
                      <li key={i}>
                        <div className="text-slate-900">{item.customer_name} <span className="text-slate-500">· {item.city ?? '—'}</span></div>
                        <div className="text-[13px] text-slate-600">{item.goods || 'Detail barang belum ada'}</div>
                        <div className="font-mono text-xs text-slate-500">{item.pss_no ?? '—'} · {item.spab_no ?? 'SPAB belum diisi'}</div>
                      </li>
                    ))}
                  </ul>
                </td>
                <td className="whitespace-nowrap px-4 py-3 tabular-nums text-slate-700">
                  {row.shipments.map((item, i) => <div key={i}>{fmtDmy(item.delivered_date)} / {fmtDmy(item.pod_returned_date)}</div>)}
                </td>
                <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums">
                  <div className="font-bold text-slate-900">{rp(row.total)}</div>
                  <div className="text-xs text-slate-500">{rp(row.cost)}{row.tkbm > 0 && ` + TKBM ${rp(row.tkbm)}`}</div>
                  {row.cost_from_po && <div className="text-xs text-slate-500">nilai dari POGA</div>}
                </td>
                <td className="px-4 py-3 text-[13px]">
                  <div className="text-slate-900">{row.invoice_no ?? 'Belum ada invoice'}</div>
                  {row.invoice_date && <div className="text-slate-500">{fmtDmy(row.invoice_date)}</div>}
                  {row.poga_no && <div className="mt-1 text-slate-600">{row.pa_no ? `${row.pa_no} · ${fmtDmy(row.pa_date)}` : 'PA belum diisi'}</div>}
                </td>
                <td className="max-w-[260px] px-4 py-3 text-[13px]">
                  {row.issues.length === 0 ? <span className="text-slate-400">—</span> : (
                    <ul className="space-y-1 text-amber-800">
                      {row.issues.map((issue, i) => (
                        <li key={i} className="flex gap-1.5"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" /><span>{issue}</span></li>
                      ))}
                    </ul>
                  )}
                </td>
                <td className="px-4 py-3 text-right">
                  {row.poga_no && (
                    <button type="button" onClick={() => setEditing(row)} title="Lengkapi" className="inline-grid h-9 w-9 place-items-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-800">
                      <Pencil className="h-4 w-4" aria-hidden="true" /><span className="sr-only">Lengkapi {row.poga_no}</span>
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {editing && (
        <EditDialog
          row={editing}
          trips={recap.trips.filter((trip) => trip.vendor === editing.vendor)}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); router.refresh() }}
        />
      )}
    </div>
  )
}

function Kpi({ label, value, note, bad }: { label: string; value: string; note: string; bad?: boolean }) {
  return (
    <div className="rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
      <p className="text-[13px] font-semibold text-slate-600">{label}</p>
      <p className={`mt-1 text-2xl font-bold tabular-nums ${bad ? 'text-rose-700' : 'text-slate-900'}`}>{value}</p>
      <p className="text-xs text-slate-500">{note}</p>
    </div>
  )
}

function EditDialog({ row, trips, onClose, onSaved }: { row: RecapRow; trips: RecapTripOption[]; onClose: () => void; onSaved: () => void }) {
  const manual = row.shipments.filter((item) => item.portal_pss_no && !item.spab_from_portal)
  const [trip, setTrip] = useState(row.trip_no_manual ?? '')
  const [paNo, setPaNo] = useState(row.pa_no ?? '')
  const [paDate, setPaDate] = useState(row.pa_date ?? '')
  const [remarks, setRemarks] = useState(row.remarks ?? '')
  const [spab, setSpab] = useState<Record<string, string>>(() => Object.fromEntries(manual.map((item) => [item.portal_pss_no!, item.spab_no ?? ''])))
  const [saving, startSaving] = useTransition()

  function save() {
    startSaving(async () => {
      const result = await saveFreightPo({ poga_no: row.poga_no!, trip_no_manual: trip, pa_no: paNo, pa_date: paDate, remarks, spab })
      if (result.error) { notify.error('Gagal menyimpan', result.error); return }
      notify.success(`${row.poga_no} tersimpan`)
      onSaved()
    })
  }

  return (
    <DialogShell onClose={onClose} size="2xl">
      <DialogHeader icon={ReceiptText} title={`Lengkapi ${row.poga_no}`} subtitle={`${row.vendor} · ${row.description}`} />
      <div className={dialogBodyClass}>
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label="Nomor pengajuan dana">
            <input value={paNo} onChange={(e) => setPaNo(e.target.value)} maxLength={80} className={formControlClass} />
          </FormField>
          <FormField label="Tanggal PA">
            <input type="date" value={paDate} onChange={(e) => setPaDate(e.target.value)} className={formControlClass} />
          </FormField>
        </div>
        <FormField label="Keterangan">
          <input value={remarks} onChange={(e) => setRemarks(e.target.value)} maxLength={500} placeholder={row.auto_remarks ?? 'Terisi otomatis setelah invoice diinput'} className={formControlClass} />
        </FormField>
        {manual.map((item) => (
          <FormField key={item.portal_pss_no} label={`Nomor SPAB ${item.pss_no} (${item.customer_name ?? '-'})`}>
            <input
              value={spab[item.portal_pss_no!] ?? ''}
              onChange={(e) => { const value = e.target.value; setSpab((current) => ({ ...current, [item.portal_pss_no!]: value })) }}
              maxLength={80}
              className={formControlClass}
            />
          </FormField>
        ))}
        <FormField label="Trip">
          <select value={trip} onChange={(e) => setTrip(e.target.value)} className={formControlClass}>
            <option value="">Otomatis{!row.trip_no_manual && row.trip_no ? ` (${row.trip_no})` : ''}</option>
            <option value="-">Tanpa trip</option>
            {trips.map((option) => <option key={option.trip_no} value={option.trip_no}>{option.trip_no} · {fmtDmy(option.date)} · {option.label}</option>)}
          </select>
        </FormField>
      </div>
      <div className={dialogFooterClass}>
        <div />
        <div className="flex gap-2">
          <DialogCancelButton onClose={onClose} />
          <button type="button" onClick={save} disabled={saving} className={dialogPrimaryClass}>{saving ? 'Menyimpan…' : 'Simpan'}</button>
        </div>
      </div>
    </DialogShell>
  )
}
