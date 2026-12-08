'use client'

import { Fragment, useEffect, useMemo, useState, useTransition } from 'react'
import { AlertTriangle, ChevronDown, ChevronRight, ClipboardList, Lock, Pencil, Plus, Printer, RefreshCw, Trash2, Unlock } from 'lucide-react'
import {
  DialogShell, DialogHeader, DialogCancelButton, FormField, FormSection,
  dialogBodyClass, dialogDangerClass, dialogFooterClass, dialogPrimaryClass, formControlClass,
} from '@/components/ui/FormDialog'
import { SkeletonRows } from '@/components/ui/LoadingStates'
import { confirmAction, notify } from '@/lib/feedback'
import { wibToday } from '@/lib/wib-time'
import {
  deleteStockRequest, getEarlyWarning, getSkuMetrics, getSkuOptions, getStockRequests, saveStockRequest, setLineClosed, suggestOrderNo,
  type EarlyWarning, type EarlyWarningRow, type LineStatus, type SkuMetrics, type WarningLevel, type SkuOption, type StockRequest, type StockRequestLine,
} from './actions'
import OrderPlanPanel from './OrderPlanPanel'

const STATUS_CLASS: Record<LineStatus, string> = {
  Terbuka: 'bg-rose-50 text-rose-700 border-rose-200',
  Sebagian: 'bg-amber-50 text-amber-800 border-amber-200',
  Terpenuhi: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  Ditutup: 'bg-slate-100 text-slate-600 border-slate-200',
}
const fmtDmy = (d: string | null) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : '—')
const num = (n: number | null | undefined) => (n == null ? '—' : n.toLocaleString('id-ID', { maximumFractionDigits: 1 }))
const pct = (received: number, need: number) => (need > 0 ? Math.min(100, Math.round((received / need) * 100)) : 100)
const level = (stock: number | null, avg: number | null) => (avg && avg > 0 && stock != null ? (stock / avg).toFixed(1) : '—')

type View = 'plan' | 'request' | 'item' | 'warning'
type DraftLine = { sku_code: string; item_name: string; uom: string; qty: string; intransit: string; keterangan: string }
type Draft = {
  id?: number
  order_no: string
  order_date: string
  periode: string
  requested_by: string
  checked_by: string
  approved_by: string
  notes: string
  lines: DraftLine[]
}

const MONTHS = ['JANUARI', 'FEBRUARI', 'MARET', 'APRIL', 'MEI', 'JUNI', 'JULI', 'AGUSTUS', 'SEPTEMBER', 'OKTOBER', 'NOVEMBER', 'DESEMBER']
const periodeOf = (date: string) => `${MONTHS[Number(date.slice(5, 7)) - 1]} ${date.slice(0, 4)}`
const emptyLine = (): DraftLine => ({ sku_code: '', item_name: '', uom: '', qty: '', intransit: '', keterangan: '' })
const draftFrom = (row: StockRequest): Draft => ({
  id: row.id,
  order_no: row.order_no,
  order_date: row.order_date,
  periode: row.periode ?? '',
  requested_by: row.requested_by ?? '',
  checked_by: row.checked_by ?? '',
  approved_by: row.approved_by ?? '',
  notes: row.notes ?? '',
  lines: row.lines.map((line) => ({
    sku_code: line.sku_code, item_name: line.item_name ?? '', uom: line.uom ?? '', qty: String(line.qty_requested),
    intransit: line.intransit_snapshot == null ? '' : String(line.intransit_snapshot), keterangan: line.keterangan ?? '',
  })),
})

export default function StockRequestPage() {
  const [rows, setRows] = useState<StockRequest[]>([])
  const [skus, setSkus] = useState<SkuOption[]>([])
  const [view, setView] = useState<View>('request')
  const [openOnly, setOpenOnly] = useState(true)
  const [expanded, setExpanded] = useState<Set<number>>(new Set())
  const [draft, setDraft] = useState<Draft | null>(null)
  const [closing, setClosing] = useState<{ request: StockRequest; line: StockRequestLine } | null>(null)
  const [loading, startLoading] = useTransition()

  function load() {
    startLoading(async () => {
      try {
        setRows(await getStockRequests())
      } catch (error: any) {
        notify.error('Gagal memuat permintaan', error.message)
      }
    })
  }

  useEffect(() => {
    load()
    getSkuOptions().then(setSkus).catch(() => {})
  }, [])

  async function startNew(lines: DraftLine[] = [emptyLine()], periode?: string) {
    const today = wibToday()
    let orderNo = ''
    try { orderNo = await suggestOrderNo(today) } catch { /* diisi manual */ }
    setDraft({ order_no: orderNo, order_date: today, periode: periode ?? periodeOf(today), requested_by: '', checked_by: '', approved_by: '', notes: '', lines })
  }

  const totals = useMemo(() => {
    const open = rows.filter((row) => row.gap > 0)
    const need = rows.reduce((sum, row) => sum + row.lines.reduce((s, line) => s + line.qty_requested - line.closed_qty, 0), 0)
    const received = rows.reduce((sum, row) => sum + row.received, 0)
    return {
      openCount: open.length,
      gap: open.reduce((sum, row) => sum + row.gap, 0),
      gapSku: new Set(open.flatMap((row) => row.lines.filter((line) => line.gap > 0).map((line) => line.sku_code))).size,
      oldest: open.reduce((max, row) => Math.max(max, row.aging_days), 0),
      fill: pct(received, need),
    }
  }, [rows])

  const byItem = useMemo(() => {
    const map = new Map<string, { sku_code: string; item_name: string; requested: number; received: number; gap: number; oldest: number; orders: string[] }>()
    for (const row of rows) {
      for (const line of row.lines) {
        const item = map.get(line.sku_code) ?? { sku_code: line.sku_code, item_name: line.item_name ?? '', requested: 0, received: 0, gap: 0, oldest: 0, orders: [] }
        item.requested += line.qty_requested - line.closed_qty
        item.received += line.received
        item.gap += line.gap
        if (line.gap > 0) {
          item.oldest = Math.max(item.oldest, row.aging_days)
          item.orders.push(row.order_no)
        }
        map.set(line.sku_code, item)
      }
    }
    return [...map.values()].filter((item) => !openOnly || item.gap > 0).sort((a, b) => b.oldest - a.oldest || b.gap - a.gap)
  }, [rows, openOnly])

  const visible = rows.filter((row) => !openOnly || row.gap > 0)
  const toggle = (id: number) => setExpanded((current) => {
    const next = new Set(current)
    if (next.has(id)) next.delete(id); else next.add(id)
    return next
  })

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold">Forecast</h1>
          <p className="mt-0.5 text-[14px] text-muted">
            Permintaan stok cabang (form F-SRU-SCMP-18) dibandingkan dengan penerimaan PTR. Kode item harus sama persis; -N dan -N-E dihitung terpisah.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void startNew()}
          className="inline-flex min-h-10 items-center gap-2 rounded-xl bg-indigo-600 px-4 text-[14px] font-semibold text-white shadow-xs transition-colors hover:bg-indigo-500"
        >
          <Plus className="h-4 w-4" aria-hidden="true" /> Buat Permintaan
        </button>
      </header>

      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" aria-label="Ringkasan">
        <Kpi label="Permintaan belum terpenuhi" value={num(totals.openCount)} note={`${num(totals.gapSku)} item masih ada gap`} />
        <Kpi label="Gap belum dikirim pusat" value={num(totals.gap)} note="qty, semua satuan" tone={totals.gap > 0 ? 'bad' : 'good'} />
        <Kpi label="Fill rate" value={`${totals.fill}%`} note="diterima ÷ diminta (tanpa qty ditutup)" />
        <Kpi label="Permintaan tertua terbuka" value={`${totals.oldest} hari`} note="sejak tanggal permintaan" tone={totals.oldest > 30 ? 'bad' : undefined} />
      </section>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-xl border border-slate-300 bg-white p-1" role="tablist" aria-label="Tampilan">
          {([['plan', 'Rencana pesan'], ['request', 'Per permintaan'], ['item', 'Per item'], ['warning', 'Early warning']] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={view === key}
              onClick={() => setView(key)}
              className={`min-h-9 rounded-lg px-3 text-sm font-semibold ${view === key ? 'bg-indigo-600 text-white' : 'text-slate-700 hover:bg-slate-50'}`}
            >
              {label}
            </button>
          ))}
        </div>
        {(view === 'request' || view === 'item') && <label className="inline-flex items-center gap-2 text-sm font-medium text-slate-700">
          <input type="checkbox" checked={openOnly} onChange={(e) => setOpenOnly(e.target.checked)} className="h-4 w-4 rounded border-slate-300" />
          Hanya yang masih ada gap
        </label>}
      </div>

      {view === 'plan' ? (
        <OrderPlanPanel onOrder={(lines, periode) => void startNew(lines, periode)} />
      ) : view === 'warning' ? (
        <WarningPanel onOrder={(lines) => void startNew(lines)} />
      ) : view === 'request' ? (
        <div className="data-list-scroll max-h-[calc(100vh-20rem)] overflow-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
          <table className="w-full min-w-[980px] text-[14px]">
            <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-50 text-left text-[13px] font-bold uppercase tracking-wider text-slate-800">
              <tr>
                <th className="w-8 px-2 py-3" />
                <th className="whitespace-nowrap px-4 py-3">No. Permintaan</th>
                <th className="whitespace-nowrap px-4 py-3">Tanggal</th>
                <th className="whitespace-nowrap px-4 py-3 text-right">Item</th>
                <th className="whitespace-nowrap px-4 py-3 text-right">Diminta</th>
                <th className="whitespace-nowrap px-4 py-3 text-right">Diterima</th>
                <th className="whitespace-nowrap px-4 py-3 text-right">Gap</th>
                <th className="whitespace-nowrap px-4 py-3 text-right">Umur</th>
                <th className="whitespace-nowrap px-4 py-3 text-center">Status</th>
                <th className="whitespace-nowrap px-4 py-3 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-medium">
              {loading && <SkeletonRows cols={10} />}
              {!loading && visible.length === 0 && (
                <tr>
                  <td colSpan={10} className="px-4 py-10 text-center text-slate-400">
                    {rows.length ? 'Semua permintaan sudah terpenuhi.' : <>Belum ada permintaan. Klik <strong>Buat Permintaan</strong> untuk mulai.</>}
                  </td>
                </tr>
              )}
              {!loading && visible.map((row) => (
                <Fragment key={row.id}>
                  <tr className="cursor-pointer transition-colors hover:bg-blue-50/60" onClick={() => toggle(row.id)}>
                    <td className="px-2 py-3 text-slate-400">
                      {expanded.has(row.id) ? <ChevronDown className="h-4 w-4" aria-hidden="true" /> : <ChevronRight className="h-4 w-4" aria-hidden="true" />}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 font-mono font-semibold text-indigo-700">{row.order_no}</td>
                    <td className="whitespace-nowrap px-4 py-3 text-slate-600">{fmtDmy(row.order_date)}</td>
                    <td className="px-4 py-3 text-right tabular-nums">{row.lines.length}</td>
                    <td className="px-4 py-3 text-right tabular-nums">{num(row.requested)}</td>
                    <td className="px-4 py-3 text-right tabular-nums text-emerald-700">{num(row.received)}</td>
                    <td className={`px-4 py-3 text-right font-bold tabular-nums ${row.gap > 0 ? 'text-rose-700' : 'text-slate-400'}`}>{num(row.gap)}</td>
                    <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums text-slate-600">{row.gap > 0 ? `${row.aging_days} hr` : '—'}</td>
                    <td className="whitespace-nowrap px-4 py-3 text-center">
                      <span className={`inline-flex rounded-lg border px-2.5 py-1 text-xs font-semibold ${STATUS_CLASS[row.status]}`}>{row.status}</span>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-right" onClick={(e) => e.stopPropagation()}>
                      <a href={`/print/permintaan-pusat?id=${row.id}`} target="_blank" rel="noreferrer" title="Cetak form (A4 landscape)" className="inline-grid h-9 w-9 place-items-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-800">
                        <Printer className="h-4 w-4" aria-hidden="true" /><span className="sr-only">Cetak {row.order_no}</span>
                      </a>
                      <button type="button" onClick={() => setDraft(draftFrom(row))} title="Ubah" className="inline-grid h-9 w-9 place-items-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-800">
                        <Pencil className="h-4 w-4" aria-hidden="true" /><span className="sr-only">Ubah {row.order_no}</span>
                      </button>
                    </td>
                  </tr>
                  {expanded.has(row.id) && (
                    <tr className="bg-slate-50/70">
                      <td colSpan={10} className="px-4 py-3">
                        <LineTable request={row} onClose={(line) => setClosing({ request: row, line })} onReopen={(line) => reopen(line)} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="data-list-scroll max-h-[calc(100vh-20rem)] overflow-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
          <table className="w-full min-w-[900px] text-[14px]">
            <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-50 text-left text-[13px] font-bold uppercase tracking-wider text-slate-800">
              <tr>
                <th className="whitespace-nowrap px-4 py-3">Kode item</th>
                <th className="px-4 py-3">Nama item</th>
                <th className="whitespace-nowrap px-4 py-3 text-right">Diminta</th>
                <th className="whitespace-nowrap px-4 py-3 text-right">Diterima</th>
                <th className="whitespace-nowrap px-4 py-3 text-right">Gap</th>
                <th className="whitespace-nowrap px-4 py-3 text-right">% terpenuhi</th>
                <th className="whitespace-nowrap px-4 py-3 text-right">Umur tertua</th>
                <th className="px-4 py-3">Permintaan terbuka</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-medium">
              {loading && <SkeletonRows cols={8} />}
              {!loading && byItem.length === 0 && (
                <tr><td colSpan={8} className="px-4 py-10 text-center text-slate-400">Tidak ada item dengan gap.</td></tr>
              )}
              {!loading && byItem.map((item) => (
                <tr key={item.sku_code}>
                  <td className="whitespace-nowrap px-4 py-3 font-mono font-semibold text-slate-800">{item.sku_code}</td>
                  <td className="max-w-[320px] truncate px-4 py-3 text-slate-700" title={item.item_name}>{item.item_name || '—'}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{num(item.requested)}</td>
                  <td className="px-4 py-3 text-right tabular-nums text-emerald-700">{num(item.received)}</td>
                  <td className={`px-4 py-3 text-right font-bold tabular-nums ${item.gap > 0 ? 'text-rose-700' : 'text-slate-400'}`}>{num(item.gap)}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{pct(item.received, item.requested)}%</td>
                  <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums text-slate-600">{item.gap > 0 ? `${item.oldest} hr` : '—'}</td>
                  <td className="px-4 py-3 font-mono text-xs text-slate-600">{item.orders.join(', ') || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {draft && (
        <RequestDialog
          draft={draft}
          skus={skus}
          onClose={() => setDraft(null)}
          onSaved={() => { setDraft(null); load() }}
        />
      )}
      {closing && (
        <CloseLineDialog
          request={closing.request}
          line={closing.line}
          onClose={() => setClosing(null)}
          onSaved={() => { setClosing(null); load() }}
        />
      )}
    </div>
  )

  async function reopen(line: StockRequestLine) {
    const ok = await confirmAction({ title: `Buka kembali ${line.sku_code}?`, message: 'Qty yang ditutup dihitung lagi sebagai gap.', confirmLabel: 'Buka kembali' })
    if (!ok) return
    const result = await setLineClosed(line.id, 0, '')
    if (result.error) return notify.error('Gagal membuka baris', result.error)
    notify.success('Baris dibuka kembali')
    load()
  }
}

function Kpi({ label, value, note, tone }: { label: string; value: string; note: string; tone?: 'good' | 'bad' }) {
  return (
    <div className="rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
      <p className="text-[13px] font-semibold text-slate-600">{label}</p>
      <p className={`mt-1 text-2xl font-bold tabular-nums ${tone === 'bad' ? 'text-rose-700' : tone === 'good' ? 'text-emerald-700' : 'text-slate-900'}`}>{value}</p>
      <p className="text-xs text-slate-500">{note}</p>
    </div>
  )
}

function LineTable({ request, onClose, onReopen }: { request: StockRequest; onClose: (line: StockRequestLine) => void; onReopen: (line: StockRequestLine) => void }) {
  return (
    <table className="w-full text-[13px]">
      <thead className="text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
        <tr>
          <th className="px-2 py-1.5">Kode item</th>
          <th className="px-2 py-1.5">Nama item</th>
          <th className="px-2 py-1.5 text-right">Diminta</th>
          <th className="px-2 py-1.5 text-right">Diterima</th>
          <th className="px-2 py-1.5 text-right">Gap</th>
          <th className="px-2 py-1.5 text-right">%</th>
          <th className="px-2 py-1.5">Realisasi (PTR · TO · tgl · qty)</th>
          <th className="px-2 py-1.5 text-center">Status</th>
          <th className="px-2 py-1.5" />
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-200/70">
        {request.lines.map((line) => (
          <tr key={line.id} className="align-top">
            <td className="whitespace-nowrap px-2 py-2 font-mono font-semibold text-slate-800">{line.sku_code}</td>
            <td className="max-w-[260px] px-2 py-2 text-slate-700">
              {line.item_name || '—'}
              {line.keterangan && <div className="text-xs text-slate-500">{line.keterangan}</div>}
              {line.closed_qty > 0 && <div className="text-xs text-slate-500">Ditutup {num(line.closed_qty)}: {line.closed_reason}</div>}
            </td>
            <td className="px-2 py-2 text-right tabular-nums">{num(line.qty_requested)} <span className="text-xs text-slate-500">{line.uom ?? ''}</span></td>
            <td className="px-2 py-2 text-right tabular-nums text-emerald-700">{num(line.received)}</td>
            <td className={`px-2 py-2 text-right font-bold tabular-nums ${line.gap > 0 ? 'text-rose-700' : 'text-slate-400'}`}>{num(line.gap)}</td>
            <td className="px-2 py-2 text-right tabular-nums">{pct(line.received, line.qty_requested - line.closed_qty)}%</td>
            <td className="px-2 py-2 font-mono text-xs text-slate-600">
              {line.realisations.length ? line.realisations.map((r, i) => (
                <div key={i}>{r.ptr_no} · {r.transfer_order_no ?? '—'} · {fmtDmy(r.posting_date)} · <strong className="text-slate-800">{num(r.quantity)}</strong></div>
              )) : '—'}
            </td>
            <td className="whitespace-nowrap px-2 py-2 text-center">
              <span className={`inline-flex rounded-lg border px-2 py-0.5 text-xs font-semibold ${STATUS_CLASS[line.status]}`}>{line.status}</span>
            </td>
            <td className="whitespace-nowrap px-2 py-2 text-right">
              {line.gap > 0 && (
                <button type="button" onClick={() => onClose(line)} className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-slate-600 hover:bg-slate-100">
                  <Lock className="h-3.5 w-3.5" aria-hidden="true" /> Tutup sisa
                </button>
              )}
              {line.closed_qty > 0 && (
                <button type="button" onClick={() => onReopen(line)} className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-slate-600 hover:bg-slate-100">
                  <Unlock className="h-3.5 w-3.5" aria-hidden="true" /> Buka
                </button>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function CloseLineDialog({ request, line, onClose, onSaved }: { request: StockRequest; line: StockRequestLine; onClose: () => void; onSaved: () => void }) {
  const [qty, setQty] = useState(String(line.gap))
  const [reason, setReason] = useState('')
  const [saving, startSaving] = useTransition()

  function save() {
    const extra = Number(qty.replace(',', '.'))
    if (!Number.isFinite(extra) || extra <= 0 || extra > line.gap) return notify.error('Qty tidak valid', `Isi 1 sampai ${num(line.gap)}.`)
    if (!reason.trim()) return notify.error('Alasan wajib diisi')
    startSaving(async () => {
      const result = await setLineClosed(line.id, line.closed_qty + extra, reason)
      if (result.error) return notify.error('Gagal menutup sisa', result.error)
      notify.success(`Sisa ${line.sku_code} ditutup`)
      onSaved()
    })
  }

  return (
    <DialogShell onClose={onClose} size="lg">
      <DialogHeader icon={Lock} title={`Tutup sisa ${line.sku_code}`} subtitle={`${request.order_no} · gap ${num(line.gap)} ${line.uom ?? ''}`} />
      <div className={dialogBodyClass}>
        <p className="text-sm text-slate-600">Gunakan bila pusat tidak akan mengirim sisa permintaan ini (mis. dibatalkan atau diganti kode lain). Qty yang ditutup tidak dihitung sebagai gap.</p>
        <FormField label="Qty yang ditutup" required>
          <input inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value.replace(/[^\d.,]/g, ''))} className={`${formControlClass} text-right tabular-nums`} />
        </FormField>
        <FormField label="Alasan" required>
          <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="Mis. dibatalkan pusat, diganti varian -N-E" className={formControlClass} />
        </FormField>
      </div>
      <div className={dialogFooterClass}>
        <div />
        <div className="flex gap-2">
          <DialogCancelButton onClose={onClose} />
          <button type="button" onClick={save} disabled={saving} className={dialogPrimaryClass}>{saving ? 'Menyimpan…' : 'Tutup sisa'}</button>
        </div>
      </div>
    </DialogShell>
  )
}

function RequestDialog({ draft: initial, skus, onClose, onSaved }: { draft: Draft; skus: SkuOption[]; onClose: () => void; onSaved: () => void }) {
  const [draft, setDraft] = useState<Draft>(initial)
  const [metrics, setMetrics] = useState<Record<string, SkuMetrics>>({})
  const [saving, startSaving] = useTransition()
  const [counting, startCounting] = useTransition()
  const skuMap = useMemo(() => new Map(skus.map((s) => [s.sku_code, s])), [skus])
  const set = (patch: Partial<Draft>) => setDraft((current) => ({ ...current, ...patch }))
  const setLine = (index: number, patch: Partial<DraftLine>) =>
    setDraft((current) => ({ ...current, lines: current.lines.map((line, i) => (i === index ? { ...line, ...patch } : line)) }))

  function chooseSku(index: number, value: string) {
    const sku = value.trim().toUpperCase()
    const match = skuMap.get(sku)
    setLine(index, match ? { sku_code: sku, item_name: match.item_name, uom: (match.uom ?? '').toUpperCase() } : { sku_code: sku })
  }

  function refreshMetrics() {
    const list = draft.lines.map((line) => line.sku_code.trim()).filter(Boolean)
    if (!list.length) return
    startCounting(async () => {
      const result = await getSkuMetrics(list, draft.order_date)
      if (result.error) return notify.error('Gagal menghitung', result.error)
      const data = result.data ?? {}
      setMetrics(data)
      // Intransit dari StockAvCabang SIRUP terisi otomatis bila kolomnya masih kosong.
      setDraft((current) => ({
        ...current,
        lines: current.lines.map((line) => {
          const m = data[line.sku_code.trim().toUpperCase()]
          return line.intransit.trim() === '' && m?.intransit != null ? { ...line, intransit: String(m.intransit) } : line
        }),
      }))
    })
  }

  useEffect(() => {
    refreshMetrics()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function save() {
    if (!draft.order_no.trim()) return notify.error('No. permintaan wajib diisi')
    const lines = draft.lines.filter((line) => line.sku_code.trim())
    if (!lines.length) return notify.error('Isi minimal satu item')
    startSaving(async () => {
      const result = await saveStockRequest({
        id: draft.id,
        order_no: draft.order_no,
        order_date: draft.order_date,
        periode: draft.periode,
        requested_by: draft.requested_by,
        checked_by: draft.checked_by,
        approved_by: draft.approved_by,
        notes: draft.notes,
        lines: lines.map((line) => ({
          sku_code: line.sku_code,
          item_name: line.item_name,
          uom: line.uom,
          qty_requested: Number(line.qty.replace(',', '.')) || 0,
          intransit: line.intransit.trim() === '' ? null : Number(line.intransit.replace(',', '.')),
          keterangan: line.keterangan,
        })),
      })
      if (result.error) return notify.error('Gagal menyimpan', result.error)
      notify.success(draft.id ? 'Permintaan diperbarui' : 'Permintaan disimpan', 'Realisasi dihitung otomatis dari penerimaan PTR.')
      onSaved()
    })
  }

  async function remove() {
    if (!draft.id) return
    const ok = await confirmAction({ title: `Hapus ${draft.order_no}?`, message: 'Permintaan dan semua itemnya dihapus. Data penerimaan tidak berubah.', confirmLabel: 'Hapus', tone: 'danger' })
    if (!ok) return
    startSaving(async () => {
      const result = await deleteStockRequest(draft.id!)
      if (result.error) return notify.error('Gagal menghapus', result.error)
      notify.success('Permintaan dihapus')
      onSaved()
    })
  }

  const cols = 'sm:grid-cols-[1.3fr_2fr_0.6fr_0.7fr_0.7fr_0.6fr_0.7fr_0.6fr_0.7fr_1.2fr_auto]'

  return (
    <DialogShell onClose={onClose} size="6xl">
      <DialogHeader
        icon={ClipboardList}
        title={draft.id ? `Ubah ${initial.order_no}` : 'Buat permintaan ke pusat'}
        subtitle="Form PO Permintaan Barang (F-SRU-SCMP-18). AVG 3 bulan dan stok SRU Medan dihitung otomatis saat disimpan."
      />
      <div className={dialogBodyClass}>
        <FormSection title="Dokumen">
          <div className="grid gap-3 sm:grid-cols-3">
            <FormField label="No. permintaan" required hint="Format NNN/SRU/MDN/<bulan romawi>/<tahun>">
              <input value={draft.order_no} onChange={(e) => set({ order_no: e.target.value.toUpperCase() })} maxLength={40} className={`${formControlClass} font-mono`} />
            </FormField>
            <FormField label="Tanggal permintaan" required>
              <input type="date" value={draft.order_date} max={wibToday()} onChange={(e) => set({ order_date: e.target.value, periode: periodeOf(e.target.value) })} className={formControlClass} />
            </FormField>
            <FormField label="Periode">
              <input value={draft.periode} onChange={(e) => set({ periode: e.target.value.toUpperCase() })} maxLength={40} className={formControlClass} />
            </FormField>
          </div>
        </FormSection>

        <FormSection title="Item">
          <div className="space-y-2">
            <div className={`hidden gap-2 px-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500 sm:grid ${cols}`}>
              <span>Kode item</span><span>Nama item</span><span>Satuan</span><span className="text-right">AVG 3 bln</span><span className="text-right">Stok MDN</span>
              <span className="text-right">Level</span><span className="text-right">Intransit</span><span className="text-right">Qty PO</span><span className="text-right">Level to-be</span><span>Keterangan</span><span className="w-9" />
            </div>
            {draft.lines.map((line, index) => {
              const m = metrics[line.sku_code.trim().toUpperCase()]
              const qty = Number(line.qty.replace(',', '.')) || 0
              const transit = Number(line.intransit.replace(',', '.')) || 0
              return (
                <div key={index} className={`grid grid-cols-2 items-center gap-2 rounded-xl border border-slate-200 p-2 sm:border-0 sm:p-0 ${cols}`}>
                  <input list="stock-request-skus" value={line.sku_code} onChange={(e) => chooseSku(index, e.target.value)} onBlur={refreshMetrics} aria-label={`Kode item baris ${index + 1}`} placeholder="Kode NAV persis" maxLength={40} className={`${formControlClass} font-mono`} />
                  <input value={line.item_name} onChange={(e) => setLine(index, { item_name: e.target.value })} aria-label={`Nama item baris ${index + 1}`} maxLength={200} className={`${formControlClass} col-span-2 sm:col-span-1`} />
                  <input value={line.uom} onChange={(e) => setLine(index, { uom: e.target.value.toUpperCase() })} aria-label={`Satuan baris ${index + 1}`} maxLength={12} className={formControlClass} />
                  <span className="text-right text-sm tabular-nums text-slate-700">{counting ? '…' : num(m?.avg3)}</span>
                  <span className="text-right text-sm tabular-nums text-slate-700">{counting ? '…' : num(m?.stock)}</span>
                  <span className="text-right text-sm tabular-nums text-slate-700">{level(m?.stock ?? null, m?.avg3 ?? null)}</span>
                  <input inputMode="decimal" value={line.intransit} onChange={(e) => setLine(index, { intransit: e.target.value.replace(/[^\d.,]/g, '') })} aria-label={`Intransit baris ${index + 1}`} placeholder="0" className={`${formControlClass} text-right tabular-nums`} />
                  <input inputMode="decimal" value={line.qty} onChange={(e) => setLine(index, { qty: e.target.value.replace(/[^\d.,]/g, '') })} aria-label={`Qty PO baris ${index + 1}`} className={`${formControlClass} text-right font-semibold tabular-nums`} />
                  <span className="text-right text-sm font-semibold tabular-nums text-slate-800">{m ? level(m.stock + transit + qty, m.avg3) : '—'}</span>
                  <input value={line.keterangan} onChange={(e) => setLine(index, { keterangan: e.target.value })} aria-label={`Keterangan baris ${index + 1}`} maxLength={300} placeholder="Opsional" className={formControlClass} />
                  <button
                    type="button"
                    onClick={() => setDraft((current) => ({ ...current, lines: current.lines.length > 1 ? current.lines.filter((_, i) => i !== index) : [emptyLine()] }))}
                    aria-label={`Hapus baris ${index + 1}`}
                    className="grid h-11 w-9 place-items-center rounded-lg text-slate-400 hover:bg-rose-50 hover:text-rose-700"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              )
            })}
            <datalist id="stock-request-skus">
              {skus.map((s) => <option key={s.sku_code} value={s.sku_code}>{s.item_name}</option>)}
            </datalist>
            <button type="button" onClick={() => setDraft((current) => ({ ...current, lines: [...current.lines, emptyLine()] }))} className="inline-flex items-center gap-1.5 rounded-xl border border-dashed border-indigo-300 bg-white px-3 py-2 text-sm font-semibold text-indigo-700 hover:bg-indigo-50">
              <Plus className="h-4 w-4" aria-hidden="true" /> Tambah item
            </button>
            <p className="text-xs text-slate-500">Level = stok ÷ AVG 3 bulan (dalam bulan). Level to-be = (stok + intransit + qty PO) ÷ AVG. AVG dari penjualan 3 bulan penuh sebelum bulan permintaan; stok dari snapshot SIRUP terakhir.</p>
          </div>
        </FormSection>

        <FormSection title="Penandatangan">
          <div className="grid gap-3 sm:grid-cols-3">
            <FormField label="Dibuat oleh"><input value={draft.requested_by} onChange={(e) => set({ requested_by: e.target.value })} maxLength={80} className={formControlClass} /></FormField>
            <FormField label="Diperiksa oleh"><input value={draft.checked_by} onChange={(e) => set({ checked_by: e.target.value })} maxLength={80} className={formControlClass} /></FormField>
            <FormField label="Disetujui oleh"><input value={draft.approved_by} onChange={(e) => set({ approved_by: e.target.value })} maxLength={80} className={formControlClass} /></FormField>
          </div>
          <FormField label="Catatan">
            <textarea value={draft.notes} onChange={(e) => set({ notes: e.target.value })} rows={2} maxLength={500} className={formControlClass} />
          </FormField>
        </FormSection>
      </div>
      <div className={dialogFooterClass}>
        <div>
          {draft.id && (
            <button type="button" onClick={() => void remove()} disabled={saving} className={dialogDangerClass}>
              <Trash2 className="h-4 w-4" aria-hidden="true" /> Hapus
            </button>
          )}
        </div>
        <div className="flex gap-2">
          <DialogCancelButton onClose={onClose} />
          <button type="button" onClick={save} disabled={saving} className={dialogPrimaryClass}>{saving ? 'Menyimpan…' : 'Simpan'}</button>
        </div>
      </div>
    </DialogShell>
  )
}

const LEVEL_CLASS: Record<WarningLevel, string> = {
  Kritis: 'bg-rose-50 text-rose-700 border-rose-200',
  'Pesan sekarang': 'bg-amber-50 text-amber-800 border-amber-200',
  Segera: 'bg-sky-50 text-sky-700 border-sky-200',
  Aman: 'bg-emerald-50 text-emerald-700 border-emerald-200',
}

function WarningPanel({ onOrder }: { onOrder: (lines: DraftLine[]) => void }) {
  const [leadTime, setLeadTime] = useState('14')
  const [safetyDays, setSafetyDays] = useState('5')
  const [coverDays, setCoverDays] = useState('22')
  const [showSafe, setShowSafe] = useState(false)
  const [query, setQuery] = useState('')
  const [data, setData] = useState<EarlyWarning | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [loading, startLoading] = useTransition()

  function load() {
    startLoading(async () => {
      const result = await getEarlyWarning({ leadTime: Number(leadTime), safetyDays: Number(safetyDays), coverDays: Number(coverDays) })
      if (result.error) return notify.error('Gagal menghitung early warning', result.error)
      setData(result.data ?? null)
      setPicked(new Set((result.data?.rows ?? []).filter((row) => row.level === 'Kritis' || row.level === 'Pesan sekarang').map((row) => row.sku_code)))
    })
  }

  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const counts = useMemo(() => {
    const result: Record<WarningLevel, number> = { Kritis: 0, 'Pesan sekarang': 0, Segera: 0, Aman: 0 }
    for (const row of data?.rows ?? []) result[row.level]++
    return result
  }, [data])
  const q = query.trim().toUpperCase()
  const rows = (data?.rows ?? []).filter((row) => (showSafe || row.level !== 'Aman') && (!q || row.sku_code.includes(q) || row.item_name.toUpperCase().includes(q)))
  const toggle = (sku: string) => setPicked((current) => {
    const next = new Set(current)
    if (next.has(sku)) next.delete(sku); else next.add(sku)
    return next
  })

  function order() {
    const lines = (data?.rows ?? []).filter((row) => picked.has(row.sku_code) && row.suggested > 0).map((row: EarlyWarningRow): DraftLine => ({
      sku_code: row.sku_code, item_name: row.item_name, uom: (row.uom ?? '').toUpperCase(), qty: String(row.suggested), intransit: '',
      keterangan: row.level === 'Kritis' ? `KRITIS: stok cukup ${row.cover_days} hari kerja` : '',
    }))
    if (!lines.length) return notify.error('Belum ada item dipilih', 'Centang item dengan saran qty di atas 0.')
    onOrder(lines)
  }

  const field = 'min-h-10 w-20 rounded-xl border border-slate-300 bg-white px-3 text-right text-sm tabular-nums'
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
        <div className="flex flex-wrap items-end gap-3 text-sm">
          <label className="grid gap-1 font-medium text-slate-700">Lead time pusat → Medan<span className="flex items-center gap-1"><input inputMode="numeric" value={leadTime} onChange={(e) => setLeadTime(e.target.value.replace(/\D/g, ''))} className={field} /> hari kerja</span></label>
          <label className="grid gap-1 font-medium text-slate-700">Safety stock<span className="flex items-center gap-1"><input inputMode="numeric" value={safetyDays} onChange={(e) => setSafetyDays(e.target.value.replace(/\D/g, ''))} className={field} /> hari kerja</span></label>
          <label className="grid gap-1 font-medium text-slate-700">Cakupan pesanan<span className="flex items-center gap-1"><input inputMode="numeric" value={coverDays} onChange={(e) => setCoverDays(e.target.value.replace(/\D/g, ''))} className={field} /> hari kerja</span></label>
          <button type="button" onClick={load} disabled={loading} className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-slate-300 bg-white px-3 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60">
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" /> Hitung ulang
          </button>
        </div>
        <button type="button" onClick={order} className="inline-flex min-h-10 items-center gap-2 rounded-xl bg-indigo-600 px-4 text-[14px] font-semibold text-white hover:bg-indigo-500">
          <Plus className="h-4 w-4" aria-hidden="true" /> Buat permintaan dari {picked.size} item
        </button>
      </div>

      {data && (
        <p className="text-xs text-slate-500">
          Stok: snapshot SIRUP {fmtDmy(data.snapshot_date)}. Intransit: StockAvCabang SIRUP {data.intransit_date ? fmtDmy(data.intransit_date) : 'belum ada'}. Pemakaian: penjualan + konsumsi assembly {fmtDmy(data.sales_from)}–{fmtDmy(addDays(data.sales_to, -1))} ÷ {data.working_days} hari kerja.
          Reorder point = harian × (lead time + safety). Kiriman masuk = yang terbesar dari intransit atau gap permintaan yang belum diterima. Saran qty = harian × (lead time + safety + cakupan) − (stok + kiriman masuk). Cukup (hk) = (stok + intransit) ÷ pemakaian harian.
          Barang hasil assembly Medan (HD SET BLMDN…) tidak ditampilkan. Hari kerja tanpa Sabtu/Minggu dan libur akhir tahun.
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {(['Kritis', 'Pesan sekarang', 'Segera', 'Aman'] as WarningLevel[]).map((level) => (
          <span key={level} className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-semibold ${LEVEL_CLASS[level]}`}>
            {level === 'Kritis' && <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />}{level}: {counts[level]}
          </span>
        ))}
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Cari kode / nama" aria-label="Cari item" className="ml-auto min-h-9 w-56 rounded-xl border border-slate-300 bg-white px-3 text-sm" />
        <label className="inline-flex items-center gap-2 text-sm font-medium text-slate-700">
          <input type="checkbox" checked={showSafe} onChange={(e) => setShowSafe(e.target.checked)} className="h-4 w-4 rounded border-slate-300" /> Tampilkan yang aman
        </label>
      </div>

      <div className="data-list-scroll max-h-[calc(100vh-26rem)] overflow-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
        <table className="w-full min-w-[1280px] text-[14px]">
          <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-50 text-left text-[12px] font-bold uppercase tracking-wider text-slate-800">
            <tr>
              <th className="w-8 px-3 py-3"><span className="sr-only">Pilih</span></th>
              <th className="whitespace-nowrap px-3 py-3">Status</th>
              <th className="whitespace-nowrap px-3 py-3">Kode item</th>
              <th className="px-3 py-3">Nama item</th>
              <th className="whitespace-nowrap px-3 py-3 text-right">AVG/bln</th>
              <th className="whitespace-nowrap px-3 py-3 text-right">Stok</th>
              <th className="whitespace-nowrap px-3 py-3 text-right">Cukup (hk)</th>
              <th className="whitespace-nowrap px-3 py-3 text-right">Intransit</th>
              <th className="whitespace-nowrap px-3 py-3 text-right">Gap minta</th>
              <th className="whitespace-nowrap px-3 py-3 text-right">ROP</th>
              <th className="whitespace-nowrap px-3 py-3">Perkiraan habis</th>
              <th className="whitespace-nowrap px-3 py-3">Pesan paling lambat</th>
              <th className="whitespace-nowrap px-3 py-3 text-right">Saran qty</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 font-medium">
            {loading && <SkeletonRows cols={13} />}
            {!loading && rows.length === 0 && (
              <tr><td colSpan={13} className="px-4 py-10 text-center text-slate-400">Tidak ada item yang perlu dipesan.</td></tr>
            )}
            {!loading && rows.map((row) => {
              const late = row.order_by != null && row.order_by <= wibToday()
              return (
                <tr key={row.sku_code} className={picked.has(row.sku_code) ? 'bg-indigo-50/40' : undefined}>
                  <td className="px-3 py-2.5">
                    <input type="checkbox" checked={picked.has(row.sku_code)} onChange={() => toggle(row.sku_code)} disabled={row.suggested <= 0} aria-label={`Pilih ${row.sku_code}`} className="h-4 w-4 rounded border-slate-300" />
                  </td>
                  <td className="whitespace-nowrap px-3 py-2.5">
                    <span className={`inline-flex rounded-lg border px-2 py-0.5 text-xs font-semibold ${LEVEL_CLASS[row.level]}`}>{row.level}</span>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2.5 font-mono font-semibold text-slate-800">{row.sku_code}</td>
                  <td className="max-w-[280px] truncate px-3 py-2.5 text-slate-700" title={row.item_name}>{row.item_name || '—'}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{num(row.avg3)}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{num(row.stock)}</td>
                  <td className={`px-3 py-2.5 text-right font-bold tabular-nums ${row.level === 'Kritis' ? 'text-rose-700' : 'text-slate-800'}`}>{num(row.cover_days)}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-sky-700">{row.intransit ? num(row.intransit) : '—'}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-slate-600">{row.open_request ? num(row.open_request) : '—'}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-slate-600">{num(row.reorder_point)}</td>
                  <td className="whitespace-nowrap px-3 py-2.5 text-slate-600">{fmtDmy(row.stockout_date)}</td>
                  <td className={`whitespace-nowrap px-3 py-2.5 ${late ? 'font-bold text-rose-700' : 'text-slate-600'}`}>{late ? 'Hari ini / lewat' : fmtDmy(row.order_by)}</td>
                  <td className="px-3 py-2.5 text-right font-bold tabular-nums text-indigo-700">{row.suggested ? num(row.suggested) : '—'}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function addDays(date: string, n: number) {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
