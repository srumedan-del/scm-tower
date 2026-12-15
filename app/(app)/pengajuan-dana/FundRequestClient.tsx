'use client'

import { useEffect, useMemo, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Pencil, Plus, Printer, Trash2, Wallet } from 'lucide-react'
import { DialogShell, DialogHeader, DialogCancelButton, dialogBodyClass, dialogFooterClass, dialogPrimaryClass, FormField as Field } from '@/components/ui/FormDialog'
import { confirmAction, showSuccess } from '@/lib/feedback'
import {
  createFundRequest, deleteFundRequest, getFundEstimate, getLastBankForDriver, setFundRequestStatus, updateFundRequest,
  type FundAmounts, type FundRequestRow, type FundRequestStatus, type RequestableTrip,
} from './actions'

const rupiah = (value: number) => `Rp ${Math.round(value).toLocaleString('id-ID')}`
const dateText = (value: string) => new Date(`${value}T00:00:00+07:00`).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Jakarta' })

const COMPONENTS: { key: keyof FundAmounts; label: string }[] = [
  { key: 'bbm_amount', label: 'BBM' },
  { key: 'toll_amount', label: 'Tol' },
  { key: 'meal_driver_amount', label: 'Uang makan driver' },
  { key: 'meal_helper_amount', label: 'Uang makan helper' },
  { key: 'hotel_amount', label: 'Hotel' },
  { key: 'parking_amount', label: 'Parkir' },
  { key: 'tkbm_amount', label: 'TKBM / bongkar muat' },
  { key: 'other_amount', label: 'Lain-lain' },
]
const EMPTY: FundAmounts = { bbm_amount: 0, toll_amount: 0, meal_driver_amount: 0, meal_helper_amount: 0, hotel_amount: 0, parking_amount: 0, tkbm_amount: 0, other_amount: 0 }
const STATUS_STYLE: Record<FundRequestStatus, string> = {
  Diajukan: 'bg-amber-50 text-amber-700 border-amber-200',
  Disetujui: 'bg-indigo-50 text-indigo-700 border-indigo-200',
  Dicairkan: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  Ditolak: 'bg-red-50 text-red-700 border-red-200',
}
const inputClass = 'mt-1 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-800 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100'

export default function FundRequestClient({ requests, trips }: { requests: FundRequestRow[]; trips: RequestableTrip[] }) {
  const router = useRouter()
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<FundRequestRow | null>(null)
  const [busy, startBusy] = useTransition()

  function changeStatus(row: FundRequestRow, status: FundRequestStatus) {
    startBusy(async () => {
      const result = await setFundRequestStatus(row.id, status)
      if (!result.ok) { await showSuccess({ title: 'Gagal mengubah status', message: result.error }); return }
      router.refresh()
    })
  }

  async function remove(row: FundRequestRow) {
    if (!(await confirmAction({ title: 'Hapus pengajuan?', message: `${row.request_no} (${row.trip_no}) akan dihapus.` }))) return
    startBusy(async () => {
      const result = await deleteFundRequest(row.id)
      if (!result.ok) { await showSuccess({ title: 'Gagal menghapus', message: result.error }); return }
      router.refresh()
    })
  }

  return (
    <>
      <div className="flex justify-end">
        <button onClick={() => setCreating(true)} className={dialogPrimaryClass}><Plus className="h-4 w-4" /> Buat pengajuan</button>
      </div>

      <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-4 py-3">No. Pengajuan</th><th className="px-4 py-3">Tanggal</th><th className="px-4 py-3">Trip</th>
              <th className="px-4 py-3">Kru / Kendaraan</th><th className="px-4 py-3">Tujuan</th>
              <th className="px-4 py-3 text-right">Total</th><th className="px-4 py-3">Status</th><th className="px-4 py-3" />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {requests.length === 0 && (
              <tr><td colSpan={8} className="px-4 py-10 text-center text-slate-500">Belum ada pengajuan. Klik “Buat pengajuan” untuk memulai.</td></tr>
            )}
            {requests.map(row => (
              <tr key={row.id} className="align-top">
                <td className="px-4 py-3 font-mono text-xs font-bold text-slate-800">{row.request_no}</td>
                <td className="px-4 py-3 whitespace-nowrap">{dateText(row.request_date)}</td>
                <td className="px-4 py-3 whitespace-nowrap">{row.trip_no}{row.dk_lk && <span className="ml-1.5 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-600">{row.dk_lk}</span>}</td>
                <td className="px-4 py-3">
                  <div className="font-medium text-slate-800">{row.driver_name ?? '-'}{row.helper_name && <span className="font-normal text-slate-500"> + {row.helper_name}</span>}</div>
                  <div className="text-xs text-slate-500">{row.vehicle_no ?? '-'}</div>
                </td>
                <td className="px-4 py-3 text-slate-600">{row.destinations || '-'}</td>
                <td className="px-4 py-3 text-right font-semibold tabular-nums">{rupiah(row.total_amount)}</td>
                <td className="px-4 py-3">
                  <select
                    value={row.status}
                    disabled={busy}
                    onChange={e => changeStatus(row, e.target.value as FundRequestStatus)}
                    className={`rounded-lg border px-2 py-1 text-xs font-semibold ${STATUS_STYLE[row.status]}`}
                  >
                    {(['Diajukan', 'Disetujui', 'Dicairkan', 'Ditolak'] as const).map(s => <option key={s} value={s}>{s}</option>)}
                  </select>
                </td>
                <td className="px-4 py-3">
                  <div className="flex justify-end gap-1">
                    {row.status === 'Diajukan' && (
                      <button onClick={() => setEditing(row)} title="Edit pengajuan" className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-800"><Pencil className="h-4 w-4" /></button>
                    )}
                    <button onClick={() => window.open(`/print/pengajuan-dana/${row.id}`, '_blank', 'noopener')} title="Cetak form dan tanda terima" className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-800"><Printer className="h-4 w-4" /></button>
                    <button onClick={() => remove(row)} disabled={busy} title="Hapus" className="rounded-lg p-2 text-slate-400 hover:bg-red-50 hover:text-red-600"><Trash2 className="h-4 w-4" /></button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {editing && (
        <CreateDialog
          trips={trips}
          editing={editing}
          onClose={() => setEditing(null)}
          onCreated={() => { setEditing(null); router.refresh() }}
        />
      )}

      {creating && (
        <CreateDialog
          trips={trips}
          onClose={() => setCreating(false)}
          onCreated={id => { setCreating(false); router.refresh(); window.open(`/print/pengajuan-dana/${id}`, '_blank', 'noopener') }}
        />
      )}
    </>
  )
}

function CreateDialog({ trips, editing, onClose, onCreated }: { trips: RequestableTrip[]; editing?: FundRequestRow; onClose: () => void; onCreated: (id: number) => void }) {
  const available = useMemo(() => trips.filter(t => !t.existing_request_no), [trips])
  const [tripNo, setTripNo] = useState(editing?.trip_no ?? '')
  const [amounts, setAmounts] = useState<FundAmounts>(editing ? Object.fromEntries(COMPONENTS.map(c => [c.key, Number(editing[c.key]) || 0])) as FundAmounts : EMPTY)
  const [basis, setBasis] = useState<string | null>(editing?.estimate_basis ?? null)
  const [otherNotes, setOtherNotes] = useState(editing?.other_notes ?? '')
  const [method, setMethod] = useState<'Tunai' | 'Transfer'>(editing?.payment_method ?? 'Tunai')
  const [bank, setBank] = useState({ name: editing?.bank_name ?? '', holder: editing?.bank_account_holder ?? '', no: editing?.bank_account_no ?? '' })
  const [notes, setNotes] = useState(editing?.notes ?? '')
  const [err, setErr] = useState<string | null>(null)
  const [loadingEstimate, setLoadingEstimate] = useState(false)
  const [saving, startSaving] = useTransition()

  const trip: RequestableTrip | null = editing
    ? {
        trip_no: editing.trip_no, status: null, driver_id: editing.driver_id, helper_id: editing.helper_id,
        driver_name: editing.driver_name, helper_name: editing.helper_name, vehicle_no: editing.vehicle_no,
        dk_lk: editing.dk_lk, destinations: editing.destinations ?? '', pss_count: 0, existing_request_no: editing.request_no,
      }
    : trips.find(t => t.trip_no === tripNo) ?? null
  const total = COMPONENTS.reduce((sum, c) => sum + (amounts[c.key] || 0), 0)

  useEffect(() => {
    if (!trip || editing) return
    let cancelled = false
    setLoadingEstimate(true)
    setErr(null)
    getFundEstimate(trip.trip_no, trip.helper_id != null)
      .then(({ basis, sample_size: _sampleSize, ...values }) => { if (!cancelled) { setAmounts(values); setBasis(basis) } })
      .catch(() => { if (!cancelled) { setAmounts(EMPTY); setBasis('Perkiraan gagal dimuat, isi manual.') } })
      .finally(() => { if (!cancelled) setLoadingEstimate(false) })
    return () => { cancelled = true }
  }, [trip?.trip_no, trip?.helper_id])

  // Rekening driver yang pernah dipakai diisi otomatis; tetap bisa diubah (mis. driver berbeda).
  useEffect(() => {
    if (!trip || editing) return
    let cancelled = false
    getLastBankForDriver(trip.driver_id).then(saved => {
      if (cancelled) return
      if (saved) {
        setMethod('Transfer')
        setBank({ name: saved.bank_name, holder: saved.bank_account_holder, no: saved.bank_account_no })
      } else {
        setBank({ name: '', holder: '', no: '' })
      }
    }).catch(() => {})
    return () => { cancelled = true }
  }, [trip?.trip_no, trip?.driver_id])

  function save() {
    if (!trip) { setErr('Pilih trip terlebih dahulu'); return }
    startSaving(async () => {
      setErr(null)
      if (editing) {
        const updated = await updateFundRequest(editing.id, {
          ...amounts,
          other_notes: otherNotes,
          payment_method: method,
          bank_name: bank.name,
          bank_account_holder: bank.holder,
          bank_account_no: bank.no,
          notes,
        })
        if (!updated.ok) { setErr(updated.error); return }
        onCreated(editing.id)
        return
      }
      const result = await createFundRequest({
        trip_no: trip.trip_no,
        driver_id: trip.driver_id,
        helper_id: trip.helper_id,
        vehicle_no: trip.vehicle_no,
        dk_lk: trip.dk_lk,
        destinations: trip.destinations || null,
        ...amounts,
        other_notes: otherNotes,
        payment_method: method,
        bank_name: bank.name,
        bank_account_holder: bank.holder,
        bank_account_no: bank.no,
        estimate_basis: basis,
        notes,
      })
      if (!result.ok) { setErr(result.error); return }
      onCreated(result.id)
    })
  }

  return (
    <DialogShell onClose={onClose} size="2xl">
      <DialogHeader
        title={editing ? `Edit pengajuan ${editing.request_no}` : 'Buat pengajuan dana driver'}
        subtitle={editing ? 'Ubah nominal, pembayaran, atau catatan. Trip dan kru tidak bisa diganti.' : 'Pilih trip, periksa perkiraan biaya, lalu cetak form pengajuan dan tanda terima uang'}
        icon={Wallet}
      />
      <div className={dialogBodyClass}>
        {!editing && <Field label="Trip *">
          <select value={tripNo} onChange={e => setTripNo(e.target.value)} className={inputClass}>
            <option value="">Pilih trip…</option>
            {available.map(t => (
              <option key={t.trip_no} value={t.trip_no}>
                {t.trip_no} · {t.dk_lk ?? '-'} · {t.driver_name ?? 'tanpa driver'} · {t.destinations || 'belum ada PSS'}
              </option>
            ))}
          </select>
        </Field>}

        {trip && (
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
            <div><strong>Driver:</strong> {trip.driver_name ?? '-'} · <strong>Helper:</strong> {trip.helper_name ?? '-'} · <strong>Kendaraan:</strong> {trip.vehicle_no ?? '-'}</div>
            <div className="mt-0.5"><strong>Tujuan:</strong> {trip.destinations || '-'} ({trip.pss_count} PSS)</div>
          </div>
        )}

        {trip && (
          <>
            <div className="grid grid-cols-2 gap-4">
              {COMPONENTS.map(c => (
                <Field key={c.key} label={c.label}>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={amounts[c.key] ? amounts[c.key].toLocaleString('id-ID') : ''}
                    placeholder="0"
                    disabled={loadingEstimate}
                    onChange={e => setAmounts(a => ({ ...a, [c.key]: Number(e.target.value.replace(/\D/g, '')) || 0 }))}
                    className={`${inputClass} text-right tabular-nums`}
                  />
                </Field>
              ))}
            </div>
            {amounts.other_amount > 0 && (
              <Field label="Keterangan lain-lain">
                <input type="text" value={otherNotes} onChange={e => setOtherNotes(e.target.value)} className={inputClass} placeholder="Contoh: uang tilang, ban serep" />
              </Field>
            )}
            <p className="text-xs text-slate-500">{loadingEstimate ? 'Menghitung perkiraan dari realisasi trip serupa…' : basis}</p>
            <div className="flex items-center justify-between rounded-xl bg-indigo-50 px-4 py-3">
              <span className="text-sm font-semibold text-indigo-900">Total pengajuan</span>
              <span className="text-lg font-bold tabular-nums text-indigo-900">{rupiah(total)}</span>
            </div>

            <Field label="Pembayaran">
              <div className="mt-1 flex gap-3">
                {(['Tunai', 'Transfer'] as const).map(m => (
                  <label key={m} className={`flex flex-1 cursor-pointer items-center justify-center rounded-xl border-2 py-2 text-sm ${method === m ? 'border-indigo-600 bg-indigo-50/70 font-bold text-indigo-700' : 'border-slate-200 text-slate-600'}`}>
                    <input type="radio" name="method" className="sr-only" checked={method === m} onChange={() => setMethod(m)} />{m}
                  </label>
                ))}
              </div>
            </Field>
            {method === 'Transfer' && (
              <div className="grid grid-cols-3 gap-3">
                <Field label="Bank"><input type="text" value={bank.name} onChange={e => setBank(b => ({ ...b, name: e.target.value }))} className={inputClass} /></Field>
                <Field label="Nama pemilik"><input type="text" value={bank.holder} onChange={e => setBank(b => ({ ...b, holder: e.target.value }))} className={inputClass} /></Field>
                <Field label="No. rekening"><input type="text" value={bank.no} onChange={e => setBank(b => ({ ...b, no: e.target.value }))} className={inputClass} /></Field>
              </div>
            )}
            <Field label="Catatan">
              <input type="text" value={notes} onChange={e => setNotes(e.target.value)} className={inputClass} placeholder="Opsional" />
            </Field>
          </>
        )}

        {err && <p className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm font-medium text-red-600">{err}</p>}
      </div>
      <div className={dialogFooterClass}>
        <span />
        <div className="flex gap-2.5">
          <DialogCancelButton onClose={onClose} />
          <button onClick={save} disabled={saving || !trip || loadingEstimate} className={dialogPrimaryClass}>{saving ? 'Menyimpan…' : editing ? 'Simpan perubahan' : 'Simpan & cetak'}</button>
        </div>
      </div>
    </DialogShell>
  )
}
