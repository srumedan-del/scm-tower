'use server'

import { supabaseAdmin } from '@/lib/supabaseAdmin'
import { requireAuthenticatedUser } from '@/lib/requireUser'
import { wibToday } from '@/lib/wib-time'

export type FundAmounts = {
  bbm_amount: number
  toll_amount: number
  meal_driver_amount: number
  meal_helper_amount: number
  hotel_amount: number
  parking_amount: number
  tkbm_amount: number
  other_amount: number
}

export type FundRequestStatus = 'Diajukan' | 'Disetujui' | 'Dicairkan' | 'Ditolak'

export type FundRequestRow = FundAmounts & {
  id: number
  request_no: string
  request_date: string
  trip_no: string
  driver_id: number | null
  helper_id: number | null
  driver_name: string | null
  helper_name: string | null
  vehicle_no: string | null
  dk_lk: string | null
  destinations: string | null
  other_notes: string | null
  total_amount: number
  payment_method: 'Tunai' | 'Transfer'
  bank_name: string | null
  bank_account_holder: string | null
  bank_account_no: string | null
  estimate_basis: string | null
  status: FundRequestStatus
  notes: string | null
  created_by: string | null
  created_at: string
}

export type RequestableTrip = {
  trip_no: string
  status: string | null
  driver_id: number | null
  helper_id: number | null
  driver_name: string | null
  helper_name: string | null
  vehicle_no: string | null
  dk_lk: string | null
  destinations: string
  pss_count: number
  existing_request_no: string | null
}

export type FundEstimate = FundAmounts & { basis: string; sample_size: number }

const AMOUNT_KEYS = ['bbm_amount', 'toll_amount', 'meal_driver_amount', 'meal_helper_amount', 'hotel_amount', 'parking_amount', 'tkbm_amount', 'other_amount'] as const
const money = (value: unknown) => Math.max(0, Math.round(Number(value ?? 0)) || 0)
const ceil1000 = (value: number) => Math.ceil(value / 1000) * 1000

async function crewNames(ids: (number | null | undefined)[]) {
  const unique = [...new Set(ids.filter((id): id is number => id != null))]
  const names = new Map<number, string>()
  if (!unique.length) return names
  const { data, error } = await supabaseAdmin.from('master_driver').select('id, driver_name').in('id', unique)
  if (error) throw error
  for (const row of data ?? []) names.set(Number(row.id), String(row.driver_name))
  return names
}

function mapRequest(row: any, names: Map<number, string>): FundRequestRow {
  return {
    ...row,
    id: Number(row.id),
    driver_id: row.driver_id == null ? null : Number(row.driver_id),
    helper_id: row.helper_id == null ? null : Number(row.helper_id),
    driver_name: row.driver_id == null ? null : names.get(Number(row.driver_id)) ?? null,
    helper_name: row.helper_id == null ? null : names.get(Number(row.helper_id)) ?? null,
    total_amount: Number(row.total_amount ?? 0),
    ...Object.fromEntries(AMOUNT_KEYS.map(key => [key, Number(row[key] ?? 0)])),
  } as FundRequestRow
}

export async function getFundRequests(): Promise<FundRequestRow[]> {
  await requireAuthenticatedUser()
  const { data, error } = await supabaseAdmin.from('driver_fund_request').select('*').order('id', { ascending: false }).limit(200)
  if (error) throw error
  const names = await crewNames((data ?? []).flatMap(row => [row.driver_id, row.helper_id]))
  return (data ?? []).map(row => mapRequest(row, names))
}

export async function getFundRequestForPrint(id: number): Promise<FundRequestRow | null> {
  await requireAuthenticatedUser()
  const { data, error } = await supabaseAdmin.from('driver_fund_request').select('*').eq('id', id).maybeSingle()
  if (error) throw error
  if (!data) return null
  const names = await crewNames([data.driver_id, data.helper_id])
  return mapRequest(data, names)
}

/**
 * Trip internal terbaru beserta kru, kendaraan, kota tujuan, dan nomor pengajuan bila sudah dibuat.
 * Sumbernya shipment_tracking: baris di tabel `trip` baru dibuat saat driver menekan Mulai Trip,
 * padahal uang jalan diajukan sebelum berangkat.
 */
export async function getRequestableTrips(): Promise<RequestableTrip[]> {
  await requireAuthenticatedUser()
  const { data: recent, error } = await supabaseAdmin
    .from('shipment_tracking')
    .select('trip_id, status, driver_id, helper_id, vehicle_id, destination_city, dk_lk')
    .eq('cost_model', 'Internal')
    .not('trip_id', 'is', null)
    .order('id', { ascending: false })
    .limit(500)
  if (error) throw error

  const pssByTrip = new Map<string, NonNullable<typeof recent>>()
  for (const row of recent ?? []) {
    const key = String(row.trip_id)
    pssByTrip.set(key, [...(pssByTrip.get(key) ?? []), row])
  }
  // Urutan Map mengikuti PSS terbaru, jadi trip yang baru dibuat ada di atas.
  const entries = [...pssByTrip.entries()].slice(0, 40)
  if (!entries.length) return []

  const tripNos = entries.map(([tripNo]) => tripNo)
  const rowsAll = entries.flatMap(([, rows]) => rows)
  const vehicleIds = [...new Set(rowsAll.map(row => row.vehicle_id).filter(Boolean))]
  const [names, vehicleRes, reqRes] = await Promise.all([
    crewNames(rowsAll.flatMap(row => [row.driver_id, row.helper_id])),
    vehicleIds.length ? supabaseAdmin.from('transport_fleet').select('id, vehicle_no').in('id', vehicleIds) : Promise.resolve({ data: [], error: null }),
    supabaseAdmin.from('driver_fund_request').select('trip_no, request_no').in('trip_no', tripNos).neq('status', 'Ditolak'),
  ])
  for (const res of [vehicleRes, reqRes]) if (res.error) throw res.error

  const vehicles = new Map((vehicleRes.data ?? []).map((v: any) => [Number(v.id), String(v.vehicle_no)]))
  const requests = new Map((reqRes.data ?? []).map((r: any) => [String(r.trip_no), String(r.request_no)]))

  return entries.map(([tripNo, rows]) => {
    const driverId = rows.find(r => r.driver_id != null)?.driver_id
    const helperId = rows.find(r => r.helper_id != null)?.helper_id
    const vehicleId = rows.find(r => r.vehicle_id != null)?.vehicle_id
    const cities = [...new Set(rows.map(r => String(r.destination_city ?? '').trim().toUpperCase()).filter(Boolean))]
    return {
      trip_no: tripNo,
      status: rows[0].status ?? null,
      driver_id: driverId == null ? null : Number(driverId),
      helper_id: helperId == null ? null : Number(helperId),
      driver_name: driverId == null ? null : names.get(Number(driverId)) ?? null,
      helper_name: helperId == null ? null : names.get(Number(helperId)) ?? null,
      vehicle_no: vehicleId == null ? null : vehicles.get(Number(vehicleId)) ?? null,
      dk_lk: rows.some(r => r.dk_lk === 'LK') ? 'LK' : rows.some(r => r.dk_lk === 'DK') ? 'DK' : null,
      destinations: cities.join(', '),
      pss_count: rows.length,
      existing_request_no: requests.get(tripNo) ?? null,
    }
  })
}

/**
 * Perkiraan uang jalan dari realisasi trip Internal sebelumnya yang serupa:
 * kota tujuan sama persis, lalu berbagi minimal satu kota (DK/LK sama), lalu DK/LK saja.
 * Nilai = rata-rata per trip, dibulatkan ke atas per Rp1.000. Admin tetap bisa mengubahnya.
 */
export async function getFundEstimate(tripNo: string, hasHelper: boolean): Promise<FundEstimate> {
  await requireAuthenticatedUser()
  const zero: FundAmounts = Object.fromEntries(AMOUNT_KEYS.map(key => [key, 0])) as FundAmounts

  const { data: current, error: currentError } = await supabaseAdmin.from('shipment_tracking').select('destination_city, dk_lk').eq('trip_id', tripNo)
  if (currentError) throw currentError
  const cities = new Set((current ?? []).map(r => String(r.destination_city ?? '').trim().toUpperCase()).filter(Boolean))
  const dkLk = (current ?? []).some(r => r.dk_lk === 'LK') ? 'LK' : (current ?? []).some(r => r.dk_lk === 'DK') ? 'DK' : null
  if (!dkLk) return { ...zero, basis: 'Belum ada PSS di trip ini, isi manual.', sample_size: 0 }

  const { data: history, error } = await supabaseAdmin
    .from('shipment_tracking')
    .select('trip_id, dk_lk, destination_city, bbm_rupiah, toll_cost, uang_makan_driver, uang_makan_helper, hotel_cost, parkir_cost, bongkar_muat_cost')
    .eq('cost_model', 'Internal')
    .not('trip_id', 'is', null)
    .neq('trip_id', tripNo)
    .order('id', { ascending: false })
    .limit(3000)
  if (error) throw error

  type TripAgg = { dkLk: string | null; cities: Set<string>; sums: FundAmounts }
  const trips = new Map<string, TripAgg>()
  for (const row of history ?? []) {
    const key = String(row.trip_id)
    const agg = trips.get(key) ?? { dkLk: null, cities: new Set<string>(), sums: { ...zero } }
    if (row.dk_lk === 'LK') agg.dkLk = 'LK'
    else if (row.dk_lk === 'DK' && agg.dkLk !== 'LK') agg.dkLk = 'DK'
    const city = String(row.destination_city ?? '').trim().toUpperCase()
    if (city) agg.cities.add(city)
    agg.sums.bbm_amount += money(row.bbm_rupiah)
    agg.sums.toll_amount += money(row.toll_cost)
    agg.sums.meal_driver_amount += money(row.uang_makan_driver)
    agg.sums.meal_helper_amount += money(row.uang_makan_helper)
    agg.sums.hotel_amount += money(row.hotel_cost)
    agg.sums.parking_amount += money(row.parkir_cost)
    agg.sums.tkbm_amount += money(row.bongkar_muat_cost)
    trips.set(key, agg)
  }
  // Hanya trip yang realisasinya sudah diinput.
  const realized = [...trips.values()].filter(t => t.dkLk === dkLk && AMOUNT_KEYS.some(key => t.sums[key] > 0))

  const sameCities = (t: TripAgg) => t.cities.size === cities.size && [...t.cities].every(c => cities.has(c))
  const sharesCity = (t: TripAgg) => [...t.cities].some(c => cities.has(c))
  const cityText = [...cities].join(', ') || '-'
  const tiers: { label: string; list: TripAgg[]; min: number }[] = [
    { label: `tujuan sama (${cityText})`, list: realized.filter(sameCities), min: 2 },
    { label: `tujuan sebagian sama (${cityText})`, list: realized.filter(sharesCity), min: 2 },
    { label: `${dkLk} secara umum`, list: realized, min: 1 },
  ]
  const tier = tiers.find(t => t.list.length >= t.min)
  if (!tier) return { ...zero, basis: 'Belum ada realisasi trip serupa, isi manual.', sample_size: 0 }

  const result: FundAmounts = { ...zero }
  for (const key of AMOUNT_KEYS) {
    const total = tier.list.reduce((sum, t) => sum + t.sums[key], 0)
    result[key] = ceil1000(total / tier.list.length)
  }
  if (!hasHelper) result.meal_helper_amount = 0
  result.other_amount = 0
  return { ...result, basis: `Rata-rata ${tier.list.length} trip ${dkLk} dengan ${tier.label}, dibulatkan ke atas per Rp1.000.`, sample_size: tier.list.length }
}

export type SavedBank = { bank_name: string; bank_account_holder: string; bank_account_no: string }

/** Rekening transfer terakhir yang dipakai driver ini, supaya tidak perlu diketik ulang. */
export async function getLastBankForDriver(driverId: number | null): Promise<SavedBank | null> {
  await requireAuthenticatedUser()
  if (driverId == null) return null
  const { data, error } = await supabaseAdmin
    .from('driver_fund_request')
    .select('bank_name, bank_account_holder, bank_account_no')
    .eq('driver_id', driverId)
    .eq('payment_method', 'Transfer')
    .not('bank_account_no', 'is', null)
    .order('id', { ascending: false })
    .limit(1)
  if (error || !data?.length) return null
  const row = data[0]
  if (!row.bank_name || !row.bank_account_holder || !row.bank_account_no) return null
  return { bank_name: row.bank_name, bank_account_holder: row.bank_account_holder, bank_account_no: row.bank_account_no }
}

export type CreateFundRequestInput = FundAmounts & {
  trip_no: string
  request_date?: string
  driver_id: number | null
  helper_id: number | null
  vehicle_no: string | null
  dk_lk: string | null
  destinations: string | null
  other_notes?: string | null
  payment_method: 'Tunai' | 'Transfer'
  bank_name?: string | null
  bank_account_holder?: string | null
  bank_account_no?: string | null
  estimate_basis?: string | null
  notes?: string | null
}

export type ActionResult<T = {}> = ({ ok: true } & T) | { ok: false; error: string }

/** Hasil dikembalikan sebagai nilai karena pesan error Server Action disamarkan di production. */
export async function createFundRequest(input: CreateFundRequestInput): Promise<ActionResult<{ id: number; request_no: string }>> {
  const user = await requireAuthenticatedUser()
  try {
    const amounts = Object.fromEntries(AMOUNT_KEYS.map(key => [key, money(input[key])])) as FundAmounts
    const total = AMOUNT_KEYS.reduce((sum, key) => sum + amounts[key], 0)
    if (!input.trip_no) return { ok: false, error: 'Pilih trip terlebih dahulu' }
    if (total <= 0) return { ok: false, error: 'Total pengajuan masih Rp0, isi minimal satu komponen biaya' }
    if (input.payment_method === 'Transfer' && (!input.bank_name?.trim() || !input.bank_account_no?.trim() || !input.bank_account_holder?.trim())) {
      return { ok: false, error: 'Pembayaran transfer: bank, nama pemilik, dan nomor rekening wajib diisi' }
    }

    const { data: existing, error: existingError } = await supabaseAdmin.from('driver_fund_request').select('request_no').eq('trip_no', input.trip_no).neq('status', 'Ditolak').limit(1)
    if (existingError) return { ok: false, error: existingError.message }
    if (existing?.length) return { ok: false, error: `Trip ini sudah punya pengajuan ${existing[0].request_no}. Hapus atau tolak dulu bila ingin membuat ulang.` }

    const date = input.request_date || wibToday()
    const prefix = `PD-${date.slice(2, 4)}${date.slice(5, 7)}-`
    for (let attempt = 0; attempt < 5; attempt++) {
      const { data: last, error: lastError } = await supabaseAdmin.from('driver_fund_request').select('request_no').like('request_no', `${prefix}%`).order('request_no', { ascending: false }).limit(1)
      if (lastError) return { ok: false, error: lastError.message }
      const seq = last?.length ? Number(String(last[0].request_no).slice(prefix.length)) + 1 : 1
      const requestNo = `${prefix}${String(seq).padStart(4, '0')}`
      const { data, error } = await supabaseAdmin
        .from('driver_fund_request')
        .insert({
          request_no: requestNo,
          request_date: date,
          trip_no: input.trip_no,
          driver_id: input.driver_id,
          helper_id: input.helper_id,
          vehicle_no: input.vehicle_no,
          dk_lk: input.dk_lk,
          destinations: input.destinations,
          ...amounts,
          other_notes: input.other_notes?.trim() || null,
          payment_method: input.payment_method,
          bank_name: input.payment_method === 'Transfer' ? input.bank_name?.trim() || null : null,
          bank_account_holder: input.payment_method === 'Transfer' ? input.bank_account_holder?.trim() || null : null,
          bank_account_no: input.payment_method === 'Transfer' ? input.bank_account_no?.trim() || null : null,
          estimate_basis: input.estimate_basis ?? null,
          notes: input.notes?.trim() || null,
          created_by: user.email ?? null,
        })
        .select('id, request_no')
        .single()
      if (!error && data) return { ok: true, id: Number(data.id), request_no: String(data.request_no) }
      if (error?.code !== '23505') return { ok: false, error: error?.message ?? 'Gagal menyimpan pengajuan' }
    }
    return { ok: false, error: 'Nomor pengajuan bentrok, silakan coba lagi' }
  } catch (e: any) {
    return { ok: false, error: e?.message ?? 'Gagal menyimpan pengajuan' }
  }
}

export type UpdateFundRequestInput = FundAmounts & {
  other_notes?: string | null
  payment_method: 'Tunai' | 'Transfer'
  bank_name?: string | null
  bank_account_holder?: string | null
  bank_account_no?: string | null
  notes?: string | null
}

/** Ubah nominal, pembayaran, dan catatan. Trip dan kru tetap; hanya boleh selama status masih Diajukan. */
export async function updateFundRequest(id: number, input: UpdateFundRequestInput): Promise<ActionResult> {
  await requireAuthenticatedUser()
  try {
    const amounts = Object.fromEntries(AMOUNT_KEYS.map(key => [key, money(input[key])])) as FundAmounts
    const total = AMOUNT_KEYS.reduce((sum, key) => sum + amounts[key], 0)
    if (total <= 0) return { ok: false, error: 'Total pengajuan masih Rp0, isi minimal satu komponen biaya' }
    if (input.payment_method === 'Transfer' && (!input.bank_name?.trim() || !input.bank_account_no?.trim() || !input.bank_account_holder?.trim())) {
      return { ok: false, error: 'Pembayaran transfer: bank, nama pemilik, dan nomor rekening wajib diisi' }
    }
    const transfer = input.payment_method === 'Transfer'
    const { data, error } = await supabaseAdmin
      .from('driver_fund_request')
      .update({
        ...amounts,
        other_notes: amounts.other_amount > 0 ? input.other_notes?.trim() || null : null,
        payment_method: input.payment_method,
        bank_name: transfer ? input.bank_name?.trim() || null : null,
        bank_account_holder: transfer ? input.bank_account_holder?.trim() || null : null,
        bank_account_no: transfer ? input.bank_account_no?.trim() || null : null,
        notes: input.notes?.trim() || null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', id)
      .eq('status', 'Diajukan')
      .select('id')
    if (error) return { ok: false, error: error.message }
    if (!data?.length) return { ok: false, error: 'Pengajuan hanya bisa diedit selama statusnya Diajukan' }
    return { ok: true }
  } catch (e: any) {
    return { ok: false, error: e?.message ?? 'Gagal menyimpan perubahan' }
  }
}

export async function setFundRequestStatus(id: number, status: FundRequestStatus): Promise<ActionResult> {
  await requireAuthenticatedUser()
  const { error } = await supabaseAdmin.from('driver_fund_request').update({ status, updated_at: new Date().toISOString() }).eq('id', id)
  return error ? { ok: false, error: error.message } : { ok: true }
}

export async function deleteFundRequest(id: number): Promise<ActionResult> {
  await requireAuthenticatedUser()
  const { error } = await supabaseAdmin.from('driver_fund_request').delete().eq('id', id)
  return error ? { ok: false, error: error.message } : { ok: true }
}
