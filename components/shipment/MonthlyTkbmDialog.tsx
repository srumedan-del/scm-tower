'use client'

import { useEffect, useMemo, useState, useTransition } from 'react'
import { HandCoins, Pencil, Plus, Trash2 } from 'lucide-react'
import {
  DialogShell, DialogHeader, DialogCancelButton, dialogBodyClass, dialogCancelClass, dialogFooterClass, dialogPrimaryClass, formControlClass,
} from '@/components/ui/FormDialog'
import { confirmAction, notify } from '@/lib/feedback'
import {
  deleteMonthlyTkbmCost, getTkbmCustomerOptions, saveMonthlyTkbmCost,
  type MonthlyTkbmCost, type TkbmCustomerOption,
} from '@/app/(app)/shipment-cost/tkbm-actions'

const parseRupiah = (value: string) => Number(value.replace(/\D/g, '')) || 0
const fmtRupiah = (value: string | number) => {
  const n = typeof value === 'number' ? value : parseRupiah(value)
  return n ? n.toLocaleString('id-ID') : ''
}
const fmtDmy = (d: string | null) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : '-')
const fmtMonth = (period: string) =>
  new Date(Number(period.slice(0, 4)), Number(period.slice(5, 7)) - 1).toLocaleDateString('id-ID', { month: 'long', year: 'numeric' })
const norm = (v: string | null | undefined) => (v ?? '').trim().toUpperCase()

type Draft = {
  id?: number
  month: string
  customer_name: string
  customer_code: string | null
  amount: string
  pss_no: string
  invoice_no: string
  voucher_no: string
  payment_date: string
  notes: string
}

const emptyDraft = (month: string): Draft => ({ month, customer_name: '', customer_code: null, amount: '', pss_no: '', invoice_no: '', voucher_no: '', payment_date: '', notes: '' })

/**
 * Biaya TKBM/SPSI bulanan: customer yang membayar TKBM flat per bulan. Diinput manual,
 * boleh ditautkan ke satu PSS atau tanpa PSS; tidak menambah total biaya PSS.
 */
export default function MonthlyTkbmDialog({
  month, entries, pssOptions, onChanged, onClose,
}: {
  /** YYYY-MM bulan aktif, atau 'all'. */
  month: string
  entries: MonthlyTkbmCost[]
  /** PSS pada periode aktif untuk saran isian PSS. */
  pssOptions: { pss_no: string; customer_name: string | null }[]
  onChanged: (entries: MonthlyTkbmCost[]) => void
  onClose: () => void
}) {
  const defaultMonth = /^\d{4}-\d{2}$/.test(month)
    ? month
    : new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date()).slice(0, 7)
  const [draft, setDraft] = useState<Draft | null>(entries.length ? null : emptyDraft(defaultMonth))
  const [customers, setCustomers] = useState<TkbmCustomerOption[]>([])
  const [saving, startSaving] = useTransition()

  useEffect(() => {
    getTkbmCustomerOptions().then(setCustomers).catch(() => {})
  }, [])

  const total = entries.reduce((s, e) => s + e.amount, 0)
  const customerPss = useMemo(() => {
    if (!draft) return pssOptions
    const name = norm(draft.customer_name)
    const own = pssOptions.filter((p) => norm(p.customer_name) === name)
    return own.length ? own : pssOptions
  }, [draft, pssOptions])

  const set = (patch: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...patch } : d))

  function chooseCustomer(name: string) {
    const match = customers.find((c) => norm(c.customer_name) === norm(name))
    setDraft((d) => d && ({
      ...d,
      customer_name: name,
      customer_code: match?.customer_code ?? null,
      // Saran nominal dari master tarif TKBM per_bulan bila nominal belum diisi.
      amount: !parseRupiah(d.amount) && match?.monthly_rate ? fmtRupiah(match.monthly_rate) : d.amount,
    }))
  }

  function edit(entry: MonthlyTkbmCost) {
    setDraft({
      id: entry.id,
      month: entry.period.slice(0, 7),
      customer_name: entry.customer_name,
      customer_code: entry.customer_code,
      amount: fmtRupiah(entry.amount),
      pss_no: entry.pss_no ?? '',
      invoice_no: entry.invoice_no ?? '',
      voucher_no: entry.payment_voucher_no ?? '',
      payment_date: entry.payment_date ?? '',
      notes: entry.notes ?? '',
    })
  }

  function save() {
    if (!draft) return
    if (!draft.customer_name.trim()) return notify.error('Customer wajib diisi')
    if (!parseRupiah(draft.amount)) return notify.error('Nominal harus lebih dari 0')
    startSaving(async () => {
      try {
        const saved = await saveMonthlyTkbmCost({
          id: draft.id,
          month: draft.month,
          customer_code: draft.customer_code,
          customer_name: draft.customer_name,
          amount: parseRupiah(draft.amount),
          pss_no: draft.pss_no,
          invoice_no: draft.invoice_no,
          payment_voucher_no: draft.voucher_no,
          payment_date: draft.payment_date,
          notes: draft.notes,
        })
        const inScope = month === 'all' || saved.period.slice(0, 7) === month
        const rest = entries.filter((e) => e.id !== saved.id)
        onChanged(inScope ? [...rest, saved].sort((a, b) => b.period.localeCompare(a.period) || a.customer_name.localeCompare(b.customer_name)) : rest)
        notify.success('Biaya TKBM bulanan disimpan', `${saved.customer_name} · ${fmtMonth(saved.period)} · Rp ${saved.amount.toLocaleString('id-ID')}`)
        setDraft(null)
      } catch (error: any) {
        notify.error('Gagal menyimpan', error.message)
      }
    })
  }

  async function remove(entry: MonthlyTkbmCost) {
    const ok = await confirmAction({
      title: 'Hapus biaya TKBM bulanan?',
      message: `${entry.customer_name} · ${fmtMonth(entry.period)} · Rp ${entry.amount.toLocaleString('id-ID')}`,
      confirmLabel: 'Hapus',
      tone: 'danger',
    })
    if (!ok) return
    startSaving(async () => {
      try {
        await deleteMonthlyTkbmCost(entry.id)
        onChanged(entries.filter((e) => e.id !== entry.id))
        if (draft?.id === entry.id) setDraft(null)
      } catch (error: any) {
        notify.error('Gagal menghapus', error.message)
      }
    })
  }

  const th = 'px-3 py-2 whitespace-nowrap'
  return (
    <DialogShell onClose={onClose} size="6xl" guardDirty={false}>
      <DialogHeader
        icon={HandCoins}
        title="Biaya TKBM Bulanan"
        subtitle="TKBM/SPSI customer yang dibayar flat per bulan. PSS boleh diisi sebagai acuan atau dikosongkan; biaya ini tidak menambah total biaya PSS."
      />
      <div className={dialogBodyClass}>
        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full min-w-[1000px] text-sm">
            <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
              <tr>
                <th className={th}>Bulan</th>
                <th className={th}>Customer</th>
                <th className={th}>PSS</th>
                <th className={th}>No. Invoice / Kwitansi</th>
                <th className={th}>No. Voucher</th>
                <th className={th}>Tgl Bayar</th>
                <th className={th}>Catatan</th>
                <th className={`${th} text-right`}>Nominal</th>
                <th className={`${th} w-20`} />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {entries.map((e) => (
                <tr key={e.id} className={draft?.id === e.id ? 'bg-indigo-50/60' : ''}>
                  <td className="px-3 py-2 whitespace-nowrap text-slate-700">{fmtMonth(e.period)}</td>
                  <td className="px-3 py-2 text-slate-800">{e.customer_name}</td>
                  <td className="px-3 py-2 font-mono text-xs text-slate-700">{e.pss_no ?? <span className="font-sans text-slate-400">tanpa PSS</span>}</td>
                  <td className="px-3 py-2 text-slate-700">{e.invoice_no ?? '-'}</td>
                  <td className="px-3 py-2 whitespace-nowrap font-mono text-xs text-slate-700">{e.payment_voucher_no ?? '-'}</td>
                  <td className="px-3 py-2 whitespace-nowrap text-slate-700">{fmtDmy(e.payment_date)}</td>
                  <td className="max-w-[200px] truncate px-3 py-2 text-slate-600" title={e.notes ?? ''}>{e.notes ?? '-'}</td>
                  <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums text-slate-900">Rp {e.amount.toLocaleString('id-ID')}</td>
                  <td className="px-3 py-2 text-right whitespace-nowrap">
                    <button type="button" onClick={() => edit(e)} disabled={saving} aria-label={`Ubah ${e.customer_name}`} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-indigo-700">
                      <Pencil className="h-4 w-4" aria-hidden="true" />
                    </button>
                    <button type="button" onClick={() => void remove(e)} disabled={saving} aria-label={`Hapus ${e.customer_name}`} className="rounded-lg p-1.5 text-slate-500 hover:bg-rose-50 hover:text-rose-700">
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </td>
                </tr>
              ))}
              {!entries.length && (
                <tr><td colSpan={9} className="px-4 py-6 text-center text-slate-400">Belum ada biaya TKBM bulanan pada periode ini.</td></tr>
              )}
            </tbody>
          </table>
        </div>

        {draft ? (
          <section className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/60 p-4">
            <h3 className="text-xs font-semibold uppercase tracking-[0.08em] text-gold-700">{draft.id ? 'Ubah biaya TKBM' : 'Tambah biaya TKBM'}</h3>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <label className="block lg:col-span-2">
                <span className="mb-1 block text-[13px] font-medium text-slate-700">Customer<span className="ml-0.5 text-red-600" aria-hidden="true">*</span></span>
                <input list="tkbm-customers" value={draft.customer_name} onChange={(e) => chooseCustomer(e.target.value)} placeholder="Ketik nama customer" className={formControlClass} />
                <datalist id="tkbm-customers">
                  {customers.map((c) => (
                    <option key={`${c.customer_code ?? ''}|${c.customer_name}`} value={c.customer_name}>
                      {c.monthly_rate ? `Tarif bulanan Rp ${c.monthly_rate.toLocaleString('id-ID')}` : c.customer_code ?? ''}
                    </option>
                  ))}
                </datalist>
              </label>
              <label className="block">
                <span className="mb-1 block text-[13px] font-medium text-slate-700">Bulan biaya<span className="ml-0.5 text-red-600" aria-hidden="true">*</span></span>
                <input type="month" value={draft.month} onChange={(e) => e.target.value && set({ month: e.target.value })} className={formControlClass} />
              </label>
              <label className="block">
                <span className="mb-1 block text-[13px] font-medium text-slate-700">Nominal (Rp)<span className="ml-0.5 text-red-600" aria-hidden="true">*</span></span>
                <input inputMode="numeric" value={draft.amount} onChange={(e) => set({ amount: fmtRupiah(e.target.value) })} placeholder="0" className={`${formControlClass} text-right tabular-nums`} />
              </label>
              <label className="block">
                <span className="mb-1 block text-[13px] font-medium text-slate-700">PSS (opsional)</span>
                <input list="tkbm-pss" value={draft.pss_no} onChange={(e) => set({ pss_no: e.target.value })} placeholder="Kosongkan bila tanpa PSS" className={`${formControlClass} font-mono`} />
                <datalist id="tkbm-pss">
                  {customerPss.map((p) => <option key={p.pss_no} value={p.pss_no}>{p.customer_name ?? ''}</option>)}
                </datalist>
              </label>
              <label className="block">
                <span className="mb-1 block text-[13px] font-medium text-slate-700">No. invoice / kwitansi</span>
                <input value={draft.invoice_no} onChange={(e) => set({ invoice_no: e.target.value })} maxLength={60} placeholder="Opsional" className={formControlClass} />
              </label>
              <label className="block">
                <span className="mb-1 block text-[13px] font-medium text-slate-700">No. voucher</span>
                <input value={draft.voucher_no} onChange={(e) => set({ voucher_no: e.target.value.toUpperCase() })} maxLength={60} placeholder="Mis. K-MDN-B-2611-003" className={`${formControlClass} font-mono`} />
              </label>
              <label className="block">
                <span className="mb-1 block text-[13px] font-medium text-slate-700">Tanggal bayar</span>
                <input type="date" value={draft.payment_date} onChange={(e) => set({ payment_date: e.target.value })} className={formControlClass} />
              </label>
              <label className="block">
                <span className="mb-1 block text-[13px] font-medium text-slate-700">Catatan</span>
                <input value={draft.notes} onChange={(e) => set({ notes: e.target.value })} maxLength={200} placeholder="Opsional" className={formControlClass} />
              </label>
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" onClick={() => setDraft(null)} disabled={saving} className={dialogCancelClass}>Batal</button>
              <button type="button" onClick={save} disabled={saving} className={dialogPrimaryClass}>{saving ? 'Menyimpan…' : 'Simpan'}</button>
            </div>
          </section>
        ) : (
          <button type="button" onClick={() => setDraft(emptyDraft(defaultMonth))} className="inline-flex items-center gap-1.5 rounded-xl border border-dashed border-indigo-300 bg-white px-4 py-2 text-sm font-semibold text-indigo-700 hover:bg-indigo-50">
            <Plus className="h-4 w-4" aria-hidden="true" /> Tambah biaya TKBM
          </button>
        )}
      </div>
      <div className={dialogFooterClass}>
        <p className="text-sm text-slate-600">
          {entries.length} entri · <span className="font-semibold tabular-nums">Rp {total.toLocaleString('id-ID')}</span>
        </p>
        <DialogCancelButton onClose={onClose} label="Tutup" />
      </div>
    </DialogShell>
  )
}
