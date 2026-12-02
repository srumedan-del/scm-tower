'use client'

import { useEffect, useMemo, useState, useTransition } from 'react'
import Link from 'next/link'
import { FileStack, Plus, Trash2 } from 'lucide-react'
import {
  DialogShell, DialogHeader, DialogCancelButton, FormField, FormSection,
  dialogBodyClass, dialogDangerClass, dialogFooterClass, dialogPrimaryClass, formControlClass,
} from '@/components/ui/FormDialog'
import { SkeletonRows } from '@/components/ui/LoadingStates'
import { confirmAction, notify } from '@/lib/feedback'
import { wibToday } from '@/lib/wib-time'
import {
  deleteToaDocument, getToaCustomerOptions, getToaDocuments, saveToaDocument,
  type ToaCustomerOption, type ToaDocument, type ToaLine, type ToaStatus,
} from './actions'

const STATUS_CLASS: Record<ToaStatus, string> = {
  'Belum dikirim': 'bg-amber-50 text-amber-800 border-amber-200',
  'Dalam trip': 'bg-sky-50 text-sky-700 border-sky-200',
  'Terkirim': 'bg-emerald-50 text-emerald-700 border-emerald-200',
  'Gagal kirim': 'bg-rose-50 text-rose-700 border-rose-200',
}
const fmtDmy = (d: string | null) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : '—')
const norm = (v: string | null | undefined) => (v ?? '').trim().toUpperCase()

type DraftLine = { item_no: string; description: string; quantity: string; uom: string; serial_no: string }
type Draft = {
  id?: number
  shipped: boolean
  toa_no: string
  document_date: string
  target_date: string
  customer_code: string | null
  customer_name: string
  destination_city: string
  destination_address: string
  notes: string
  lines: DraftLine[]
}

const emptyLine = (): DraftLine => ({ item_no: '', description: '', quantity: '1', uom: 'UNIT', serial_no: '' })
const emptyDraft = (): Draft => ({
  shipped: false, toa_no: 'TOA-MDN-', document_date: wibToday(), target_date: wibToday(),
  customer_code: null, customer_name: '', destination_city: '', destination_address: '', notes: '', lines: [emptyLine()],
})
const draftFrom = (doc: ToaDocument): Draft => ({
  id: doc.id,
  shipped: doc.status !== 'Belum dikirim',
  toa_no: doc.toa_no,
  document_date: doc.document_date,
  target_date: doc.target_date,
  customer_code: doc.customer_code,
  customer_name: doc.customer_name,
  destination_city: doc.destination_city ?? '',
  destination_address: doc.destination_address ?? '',
  notes: doc.notes ?? '',
  lines: doc.lines.length
    ? doc.lines.map((line) => ({ item_no: line.item_no ?? '', description: line.description, quantity: String(line.quantity), uom: line.uom ?? '', serial_no: line.serial_no ?? '' }))
    : [emptyLine()],
})

export default function ToaPage() {
  const [month, setMonth] = useState(wibToday().slice(0, 7))
  const [rows, setRows] = useState<ToaDocument[]>([])
  const [customers, setCustomers] = useState<ToaCustomerOption[]>([])
  const [draft, setDraft] = useState<Draft | null>(null)
  const [loading, startLoading] = useTransition()

  function load(target = month) {
    startLoading(async () => {
      try {
        setRows(await getToaDocuments(target))
      } catch (error: any) {
        notify.error('Gagal memuat dokumen TOA', error.message)
      }
    })
  }

  useEffect(() => {
    load(month)
    getToaCustomerOptions().then(setCustomers).catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold">Dokumen TOA</h1>
          <p className="mt-0.5 text-[14px] text-muted">
            Transfer mesin ke customer, input manual. TOA yang tersimpan muncul di{' '}
            <Link href="/shipment" className="font-semibold text-indigo-700 hover:underline">Shipment › Buat Shipment</Link>{' '}
            untuk dimasukkan ke trip.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <label className="flex items-center gap-2 text-sm text-slate-600">
            <span className="sr-only">Bulan dokumen</span>
            <input
              type="month"
              value={month === 'all' ? '' : month}
              onChange={(event) => { const next = event.target.value || 'all'; setMonth(next); load(next) }}
              className="min-h-10 rounded-xl border border-slate-300 bg-white px-3 text-sm"
            />
          </label>
          <button
            type="button"
            onClick={() => { setMonth('all'); load('all') }}
            className={`min-h-10 rounded-xl border px-3 text-sm font-medium ${month === 'all' ? 'border-indigo-600 bg-indigo-50 text-indigo-700' : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'}`}
          >
            Semua
          </button>
          <button
            type="button"
            onClick={() => setDraft(emptyDraft())}
            className="inline-flex min-h-10 items-center gap-2 rounded-xl bg-indigo-600 px-4 text-[14px] font-semibold text-white shadow-xs transition-colors hover:bg-indigo-500"
          >
            <Plus className="h-4 w-4" aria-hidden="true" /> Tambah TOA
          </button>
        </div>
      </header>

      <div className="data-list-scroll max-h-[calc(100vh-12rem)] overflow-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
        <table className="w-full min-w-[900px] text-[14px]">
          <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-50 text-left text-[13px] font-bold uppercase tracking-wider text-slate-800">
            <tr>
              <th className="whitespace-nowrap px-4 py-3">No. TOA</th>
              <th className="whitespace-nowrap px-4 py-3">Tgl Dokumen</th>
              <th className="px-4 py-3">Customer</th>
              <th className="whitespace-nowrap px-4 py-3">Kota Tujuan</th>
              <th className="px-4 py-3">Barang</th>
              <th className="whitespace-nowrap px-4 py-3">Target Kirim</th>
              <th className="whitespace-nowrap px-4 py-3">Trip</th>
              <th className="whitespace-nowrap px-4 py-3 text-center">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 font-medium">
            {loading && <SkeletonRows cols={8} />}
            {!loading && rows.length === 0 && (
              <tr>
                <td colSpan={8} className="px-4 py-10 text-center text-slate-400">
                  Belum ada dokumen TOA pada periode ini. Klik <strong>Tambah TOA</strong> untuk mulai.
                </td>
              </tr>
            )}
            {!loading && rows.map((row) => (
              <tr key={row.id} onClick={() => setDraft(draftFrom(row))} className="cursor-pointer transition-colors hover:bg-blue-50/60">
                <td className="whitespace-nowrap px-4 py-3 font-mono font-semibold text-indigo-700">{row.toa_no}</td>
                <td className="whitespace-nowrap px-4 py-3 text-slate-600">{fmtDmy(row.document_date)}</td>
                <td className="max-w-[240px] truncate px-4 py-3 text-slate-800" title={row.customer_name}>{row.customer_name}</td>
                <td className="whitespace-nowrap px-4 py-3 font-semibold text-slate-700">{row.destination_city ?? '—'}</td>
                <td className="max-w-[280px] px-4 py-3 text-slate-700">
                  {row.lines.map((line, index) => (
                    <div key={index} className="truncate" title={`${line.description}${line.serial_no ? ` · SN ${line.serial_no}` : ''}`}>
                      {line.quantity.toLocaleString('id-ID')} {line.uom ?? ''} {line.description}
                      {line.serial_no && <span className="text-xs text-slate-500"> · SN {line.serial_no}</span>}
                    </div>
                  ))}
                </td>
                <td className="whitespace-nowrap px-4 py-3 text-slate-600">{fmtDmy(row.target_date)}</td>
                <td className="whitespace-nowrap px-4 py-3 font-mono text-xs text-slate-700">{row.trip_id ?? '—'}</td>
                <td className="whitespace-nowrap px-4 py-3 text-center">
                  <span className={`inline-flex rounded-lg border px-2.5 py-1 text-xs font-semibold ${STATUS_CLASS[row.status]}`}>{row.status}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {draft && (
        <ToaDialog
          draft={draft}
          customers={customers}
          onClose={() => setDraft(null)}
          onSaved={(savedMonth) => {
            setDraft(null)
            const target = month !== 'all' && savedMonth !== month ? savedMonth : month
            if (target !== month) setMonth(target)
            load(target)
          }}
        />
      )}
    </div>
  )
}

function ToaDialog({ draft: initial, customers, onClose, onSaved }: {
  draft: Draft
  customers: ToaCustomerOption[]
  onClose: () => void
  onSaved: (month: string) => void
}) {
  const [draft, setDraft] = useState<Draft>(initial)
  const [saving, startSaving] = useTransition()
  const set = (patch: Partial<Draft>) => setDraft((current) => ({ ...current, ...patch }))
  const setLine = (index: number, patch: Partial<DraftLine>) =>
    setDraft((current) => ({ ...current, lines: current.lines.map((line, i) => (i === index ? { ...line, ...patch } : line)) }))
  const customerByName = useMemo(() => new Map(customers.map((c) => [norm(c.customer_name), c])), [customers])

  function chooseCustomer(name: string) {
    const match = customerByName.get(norm(name))
    setDraft((current) => ({
      ...current,
      customer_name: name,
      customer_code: match?.customer_code ?? null,
      destination_city: match ? (match.city ?? '').toUpperCase() : current.destination_city,
      destination_address: match ? (match.address ?? '') : current.destination_address,
    }))
  }

  function save() {
    if (!/^TOA-.{3,}/i.test(draft.toa_no.trim())) return notify.error('No. TOA belum lengkap', 'Contoh: TOA-MDN-2611-0008.')
    if (!draft.customer_name.trim()) return notify.error('Customer wajib diisi')
    if (!draft.destination_city.trim()) return notify.error('Kota tujuan wajib diisi')
    const lines: ToaLine[] = draft.lines
      .filter((line) => line.item_no.trim() || line.description.trim() || line.serial_no.trim())
      .map((line) => ({
        item_no: line.item_no.trim() || null,
        description: line.description.trim(),
        quantity: Number(line.quantity.replace(',', '.')) || 0,
        uom: line.uom.trim() || null,
        serial_no: line.serial_no.trim() || null,
      }))
    if (!lines.length) return notify.error('Isi minimal satu barang', 'Mis. 1 UNIT mesin HD beserta nomor serinya.')
    startSaving(async () => {
      const result = await saveToaDocument({
        id: draft.id,
        toa_no: draft.toa_no,
        document_date: draft.document_date,
        target_date: draft.target_date,
        customer_code: draft.customer_code,
        customer_name: draft.customer_name,
        destination_city: draft.destination_city,
        destination_address: draft.destination_address,
        notes: draft.notes,
        lines,
      })
      if (result.error) return notify.error('Gagal menyimpan', result.error)
      notify.success(draft.id ? 'Dokumen TOA diperbarui' : 'Dokumen TOA disimpan', draft.id ? undefined : 'Buat shipment-nya di Shipment › Buat Shipment.')
      onSaved(draft.document_date.slice(0, 7))
    })
  }

  async function remove() {
    if (!draft.id) return
    const ok = await confirmAction({ title: `Hapus ${draft.toa_no}?`, message: 'Dokumen TOA dan daftar barangnya dihapus.', confirmLabel: 'Hapus', tone: 'danger' })
    if (!ok) return
    startSaving(async () => {
      const result = await deleteToaDocument(draft.id!)
      if (result.error) return notify.error('Gagal menghapus', result.error)
      notify.success('Dokumen TOA dihapus')
      onSaved(draft.document_date.slice(0, 7))
    })
  }

  return (
    <DialogShell onClose={onClose} size="4xl">
      <DialogHeader
        icon={FileStack}
        title={draft.id ? `Ubah ${initial.toa_no}` : 'Tambah dokumen TOA'}
        subtitle="Transfer mesin ke customer. Setelah disimpan, buat shipment & trip-nya di halaman Shipment."
      />
      <div className={dialogBodyClass}>
        {draft.shipped && (
          <p className="rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900">
            TOA ini sudah dibuatkan shipment. No. TOA dan customer tidak bisa diubah; barang dan catatan masih bisa diperbarui.
          </p>
        )}
        <FormSection title="Dokumen">
          <div className="grid gap-3 sm:grid-cols-3">
            <FormField label="No. TOA" required>
              <input value={draft.toa_no} onChange={(e) => set({ toa_no: e.target.value.toUpperCase() })} disabled={draft.shipped} maxLength={40} placeholder="TOA-MDN-2611-0008" className={`${formControlClass} font-mono`} />
            </FormField>
            <FormField label="Tanggal dokumen" required>
              <input type="date" value={draft.document_date} max={wibToday()} onChange={(e) => set({ document_date: e.target.value })} className={formControlClass} />
            </FormField>
            <FormField label="Target tanggal kirim" required>
              <input type="date" value={draft.target_date} min={draft.document_date} onChange={(e) => set({ target_date: e.target.value })} className={formControlClass} />
            </FormField>
          </div>
        </FormSection>

        <FormSection title="Tujuan">
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <FormField label="Customer" required hint="Pilih dari Master Customer agar kota dan alamat terisi otomatis.">
                <input list="toa-customers" value={draft.customer_name} onChange={(e) => chooseCustomer(e.target.value)} disabled={draft.shipped} placeholder="Ketik nama customer" className={formControlClass} />
              </FormField>
              <datalist id="toa-customers">
                {customers.map((c) => <option key={`${c.customer_code ?? ''}|${c.customer_name}`} value={c.customer_name}>{c.city ?? c.customer_code ?? ''}</option>)}
              </datalist>
            </div>
            <FormField label="Kota tujuan" required>
              <input value={draft.destination_city} onChange={(e) => set({ destination_city: e.target.value.toUpperCase() })} maxLength={60} placeholder="Mis. BALIGE" className={formControlClass} />
            </FormField>
          </div>
          <FormField label="Alamat tujuan">
            <input value={draft.destination_address} onChange={(e) => set({ destination_address: e.target.value })} maxLength={300} placeholder="Opsional" className={formControlClass} />
          </FormField>
        </FormSection>

        <FormSection title="Barang">
          <div className="space-y-2">
            <div className="hidden grid-cols-[1.1fr_2fr_0.6fr_0.7fr_1.3fr_auto] gap-2 px-1 text-xs font-semibold uppercase tracking-wide text-slate-500 sm:grid">
              <span>Kode item</span><span>Nama barang</span><span className="text-right">Jumlah</span><span>Satuan</span><span>No. seri</span><span className="w-9" />
            </div>
            {draft.lines.map((line, index) => (
              <div key={index} className="grid grid-cols-2 gap-2 rounded-xl border border-slate-200 p-2 sm:grid-cols-[1.1fr_2fr_0.6fr_0.7fr_1.3fr_auto] sm:border-0 sm:p-0">
                <input value={line.item_no} onChange={(e) => setLine(index, { item_no: e.target.value.toUpperCase() })} aria-label={`Kode item baris ${index + 1}`} placeholder="Kode (opsional)" maxLength={40} className={`${formControlClass} font-mono`} />
                <input value={line.description} onChange={(e) => setLine(index, { description: e.target.value })} aria-label={`Nama barang baris ${index + 1}`} placeholder="Mis. Mesin Hemodialisa" maxLength={200} className={`${formControlClass} col-span-2 sm:col-span-1`} />
                <input inputMode="decimal" value={line.quantity} onChange={(e) => setLine(index, { quantity: e.target.value.replace(/[^\d.,]/g, '') })} aria-label={`Jumlah baris ${index + 1}`} className={`${formControlClass} text-right tabular-nums`} />
                <input value={line.uom} onChange={(e) => setLine(index, { uom: e.target.value.toUpperCase() })} aria-label={`Satuan baris ${index + 1}`} placeholder="UNIT" maxLength={12} className={formControlClass} />
                <input value={line.serial_no} onChange={(e) => setLine(index, { serial_no: e.target.value })} aria-label={`Nomor seri baris ${index + 1}`} placeholder="Opsional" maxLength={80} className={`${formControlClass} font-mono`} />
                <button
                  type="button"
                  onClick={() => setDraft((current) => ({ ...current, lines: current.lines.length > 1 ? current.lines.filter((_, i) => i !== index) : [emptyLine()] }))}
                  aria-label={`Hapus baris ${index + 1}`}
                  className="grid h-11 w-9 place-items-center rounded-lg text-slate-400 hover:bg-rose-50 hover:text-rose-700"
                >
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            ))}
            <button type="button" onClick={() => setDraft((current) => ({ ...current, lines: [...current.lines, emptyLine()] }))} className="inline-flex items-center gap-1.5 rounded-xl border border-dashed border-indigo-300 bg-white px-3 py-2 text-sm font-semibold text-indigo-700 hover:bg-indigo-50">
              <Plus className="h-4 w-4" aria-hidden="true" /> Tambah barang
            </button>
          </div>
          <FormField label="Catatan">
            <textarea value={draft.notes} onChange={(e) => set({ notes: e.target.value })} rows={2} maxLength={500} placeholder="Opsional, mis. instalasi oleh teknisi" className={formControlClass} />
          </FormField>
        </FormSection>
      </div>
      <div className={dialogFooterClass}>
        <div>
          {draft.id && !draft.shipped && (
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
