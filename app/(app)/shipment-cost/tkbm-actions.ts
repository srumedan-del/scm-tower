'use server'

import { supabaseAdmin } from '@/lib/supabaseAdmin'
import { requireAuthenticatedUser } from '@/lib/requireUser'

/** Biaya TKBM/SPSI bulanan (customer yang membayar TKBM flat per bulan), input manual. */
export type MonthlyTkbmCost = {
  id: number
  /** YYYY-MM-01 */
  period: string
  customer_code: string | null
  customer_name: string
  amount: number
  shipment_id: number | null
  pss_no: string | null
  invoice_no: string | null
  payment_voucher_no: string | null
  payment_date: string | null
  notes: string | null
}

export type TkbmCustomerOption = {
  customer_code: string | null
  customer_name: string
  /** Tarif per_bulan aktif dari master TKBM, sebagai saran nominal. */
  monthly_rate: number | null
}

const COLUMNS = 'id, period, customer_code, customer_name, amount, shipment_id, pss_no, invoice_no, payment_voucher_no, payment_date, notes'

const toRow = (row: any): MonthlyTkbmCost => ({ ...row, id: Number(row.id), amount: Number(row.amount), shipment_id: row.shipment_id == null ? null : Number(row.shipment_id) })

function monthRange(month: string) {
  const [y, m] = month.split('-').map(Number)
  const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`
  return { from: `${month}-01`, next }
}

/** Biaya TKBM bulanan pada bulan `YYYY-MM`, atau semua bila 'all'. */
export async function getMonthlyTkbmCosts(month: string): Promise<MonthlyTkbmCost[]> {
  await requireAuthenticatedUser()
  let q = supabaseAdmin.from('monthly_tkbm_cost').select(COLUMNS).order('period', { ascending: false }).order('customer_name')
  if (/^\d{4}-\d{2}$/.test(month)) {
    const { from, next } = monthRange(month)
    q = q.gte('period', from).lt('period', next)
  }
  const { data, error } = await q
  // Tabel dari migrasi v68; sebelum diterapkan, anggap kosong.
  if (error) {
    console.error('getMonthlyTkbmCosts error:', error.message)
    return []
  }
  return (data ?? []).map(toRow)
}

/** Daftar customer untuk form, tarif per_bulan master TKBM didahulukan. */
export async function getTkbmCustomerOptions(): Promise<TkbmCustomerOption[]> {
  await requireAuthenticatedUser()
  const [customers, rates] = await Promise.all([
    supabaseAdmin.from('customers').select('customer_code, customer_name').eq('is_active', true).order('customer_name'),
    supabaseAdmin.from('master_tkbm_rate').select('customer_code, customer_name, amount, effective_from').eq('rate_type', 'per_bulan').eq('is_active', true).order('effective_from'),
  ])
  const norm = (v: unknown) => String(v ?? '').trim().toUpperCase()
  const rateByKey = new Map<string, { code: string | null; name: string; amount: number }>()
  for (const r of rates.data ?? []) rateByKey.set(norm(r.customer_code) || norm(r.customer_name), { code: r.customer_code ?? null, name: r.customer_name, amount: Number(r.amount) })

  const options = new Map<string, TkbmCustomerOption>()
  for (const r of rateByKey.values()) options.set(norm(r.name), { customer_code: r.code, customer_name: r.name, monthly_rate: r.amount })
  for (const c of customers.data ?? []) {
    if (!c.customer_name) continue
    const key = norm(c.customer_name)
    const rate = rateByKey.get(norm(c.customer_code)) ?? rateByKey.get(key)
    const existing = options.get(key)
    options.set(key, {
      customer_code: c.customer_code ?? existing?.customer_code ?? null,
      customer_name: c.customer_name,
      monthly_rate: rate?.amount ?? existing?.monthly_rate ?? null,
    })
  }
  return [...options.values()].sort((a, b) => Number(b.monthly_rate != null) - Number(a.monthly_rate != null) || a.customer_name.localeCompare(b.customer_name))
}

export type MonthlyTkbmInput = {
  id?: number
  /** YYYY-MM */
  month: string
  customer_code?: string | null
  customer_name: string
  amount: number
  pss_no?: string | null
  invoice_no?: string | null
  payment_voucher_no?: string | null
  payment_date?: string | null
  notes?: string | null
}

const clean = (v: string | null | undefined) => (v ?? '').trim() || null

export async function saveMonthlyTkbmCost(input: MonthlyTkbmInput): Promise<MonthlyTkbmCost> {
  const user = await requireAuthenticatedUser()
  if (!/^\d{4}-\d{2}$/.test(input.month)) throw new Error('Bulan tidak valid')
  const customerName = clean(input.customer_name)
  if (!customerName) throw new Error('Customer wajib diisi')
  const amount = Number(input.amount)
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('Nominal harus lebih dari 0')

  // PSS opsional: bila diisi harus ada di Shipment Tracking.
  const pssNo = clean(input.pss_no)?.toUpperCase() ?? null
  let shipmentId: number | null = null
  if (pssNo) {
    const { data, error } = await supabaseAdmin.from('shipment_tracking').select('id').eq('pss_no', pssNo).order('id').limit(1)
    if (error) throw new Error(error.message)
    if (!data?.length) throw new Error(`PSS ${pssNo} tidak ditemukan di Shipment Tracking`)
    shipmentId = Number(data[0].id)
  }

  const payload = {
    period: `${input.month}-01`,
    customer_code: clean(input.customer_code),
    customer_name: customerName,
    amount,
    shipment_id: shipmentId,
    pss_no: pssNo,
    invoice_no: clean(input.invoice_no),
    payment_voucher_no: clean(input.payment_voucher_no)?.toUpperCase().slice(0, 60) ?? null,
    payment_date: clean(input.payment_date),
    notes: clean(input.notes),
    updated_at: new Date().toISOString(),
  }
  const query = input.id
    ? supabaseAdmin.from('monthly_tkbm_cost').update(payload).eq('id', input.id)
    : supabaseAdmin.from('monthly_tkbm_cost').insert({ ...payload, created_by: user.id })
  const { data, error } = await query.select(COLUMNS).single()
  if (error) throw new Error(error.message)
  return toRow(data)
}

export async function deleteMonthlyTkbmCost(id: number) {
  await requireAuthenticatedUser()
  const { error } = await supabaseAdmin.from('monthly_tkbm_cost').delete().eq('id', Number(id))
  if (error) throw new Error(error.message)
}
