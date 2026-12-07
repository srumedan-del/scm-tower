'use server'

import { supabaseAdmin } from '@/lib/supabaseAdmin'
import { requireAuthenticatedUser } from '@/lib/requireUser'
import { DATA_START_DATE } from '@/lib/data-period'
import { wibToday } from '@/lib/wib-time'
import { FREIGHT_VENDORS, goodsSummary, matchPoToTrips, normalizeVehicle, vehicleFromLines, type FreightPoLine } from '@/lib/freight-po'
import type { FreightRecap, RecapRow, RecapShipment, SaveFreightPoInput } from './types'

/**
 * Rekapan PQ Ekspedisi: satu baris per POGA trucking (dari NAV, tabel freight_po) dengan trip pasangannya,
 * ditambah trip trucking yang belum punya POGA. Biaya, invoice, dan POD dibaca dari Shipment Cost.
 */

const PAGE_SIZE = 1000
const CHUNK = 50

type Query = PromiseLike<{ data: any[] | null; error: { message: string } | null }>

async function fetchAll(build: (from: number, to: number) => Query): Promise<any[]> {
  const rows: any[] = []
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await build(from, from + PAGE_SIZE - 1)
    if (error) throw new Error(error.message)
    rows.push(...(data ?? []))
    if ((data ?? []).length < PAGE_SIZE) return rows
  }
}

async function fetchByKeys(keys: any[], build: (keys: any[], from: number, to: number) => Query): Promise<any[]> {
  const unique = [...new Set(keys)]
  const rows: any[] = []
  for (let i = 0; i < unique.length; i += CHUNK) {
    const chunk = unique.slice(i, i + CHUNK)
    rows.push(...await fetchAll((from, to) => build(chunk, from, to)))
  }
  return rows
}

const wibDate = (value: string | null | undefined) => (value ? wibToday(new Date(value)) : null)
const rupiah = (value: number) => `Rp${Math.round(value).toLocaleString('id-ID')}`
const vendorOf = (name: string | null | undefined) => FREIGHT_VENDORS.find((vendor) => String(name ?? '').toUpperCase().includes(vendor.keyword))
const noteValue = (notes: string | null, label: string) => notes?.match(new RegExp(`(?:^|\\|\\s*)${label}:\\s*([^|]+)`, 'i'))?.[1]?.trim() ?? null

type Goods = { item_no: string; quantity: number }

/** Qty bersih per PSS, positif = keluar gudang; pembatalan di NAV mengurangi qty sampai nol. */
async function outboundGoods(pssNos: string[]): Promise<Map<string, Goods[]>> {
  const rows = await fetchByKeys(pssNos, (keys, from, to) =>
    supabaseAdmin.from('outbound_detail').select('id, document_no, item_no, quantity').in('document_no', keys).order('id').range(from, to))
  const map = new Map<string, Map<string, number>>()
  for (const row of rows) {
    const items = map.get(row.document_no) ?? new Map<string, number>()
    items.set(row.item_no, (items.get(row.item_no) ?? 0) - Number(row.quantity ?? 0))
    map.set(row.document_no, items)
  }
  return new Map([...map].map(([pss, items]) => [pss, [...items].map(([item_no, quantity]) => ({ item_no, quantity }))]))
}

/** PSS yang dibatalkan seluruhnya di NAV → PSS sesudahnya dari SO yang sama. */
async function findReplacements(cancelled: string[]) {
  const result = new Map<string, string[]>()
  if (!cancelled.length) return result
  const headers = await fetchByKeys(cancelled, (keys, from, to) =>
    supabaseAdmin.from('outbound_header').select('id, pss_no, order_no').in('pss_no', keys).not('order_no', 'is', null).order('id').range(from, to))
  const siblings = await fetchByKeys(headers.map((row) => row.order_no), (keys, from, to) =>
    supabaseAdmin.from('outbound_header').select('id, pss_no, order_no').in('order_no', keys).not('pss_no', 'is', null).order('id').range(from, to))
  for (const header of headers) {
    // Nomor PSS berurutan (PSS-YYMM-NNNN), jadi penggantinya selalu bernomor lebih besar.
    result.set(header.pss_no, siblings.filter((row) => row.order_no === header.order_no && row.pss_no > header.pss_no).map((row) => row.pss_no))
  }
  return result
}

type Trip = {
  trip_no: string
  vendor: (typeof FREIGHT_VENDORS)[number]
  date: string
  vehicle: string | null
  cost: number
  tkbm: number
  invoice_no: string | null
  invoice_date: string | null
  shipments: RecapShipment[]
  issues: string[]
}

async function loadTrips(): Promise<Map<string, Trip>> {
  const vendorFilter = FREIGHT_VENDORS.flatMap((vendor) => [`transporter_name.ilike.%${vendor.keyword}%`, `notes.ilike.%${vendor.keyword}%`]).join(',')
  const viewRows = await fetchAll((from, to) => supabaseAdmin.from('vw_shipment_tms')
    .select('id, pss_no, crossdocking_id, trip_id, customer_name, destination_city, document_date, dispatch_time, delivery_time, cost_model, transporter_name, transporter_service_model, vehicle_type, notes, biaya_trucking, biaya_tkbm, invoice_no_eksternal')
    .not('trip_id', 'is', null).gte('document_date', DATA_START_DATE).or(vendorFilter).order('id').range(from, to))
  // Kiriman paket (Retail) ditagih per resi, tidak memakai POGA.
  const shipments = viewRows.filter((row) => (row.transporter_service_model ?? row.cost_model) !== 'Retail')

  const [extras, spabs, goodsByPss, crossdock] = await Promise.all([
    fetchByKeys(shipments.map((row) => row.id), (keys, from, to) =>
      supabaseAdmin.from('shipment_tracking').select('id, invoice_date, pod_returned_date').in('id', keys).order('id').range(from, to)),
    fetchByKeys(shipments.map((row) => row.pss_no).filter(Boolean), (keys, from, to) =>
      supabaseAdmin.from('spab_document').select('id, pss_no, spab_no').in('pss_no', keys).order('id').range(from, to)),
    outboundGoods(shipments.filter((row) => !row.crossdocking_id && row.pss_no).map((row) => row.pss_no)),
    fetchByKeys(shipments.map((row) => row.crossdocking_id).filter(Boolean), (keys, from, to) =>
      supabaseAdmin.from('crossdocking_detail').select('id, crossdocking_id, item_no, quantity').in('crossdocking_id', keys).order('id').range(from, to)),
  ])
  const extraById = new Map(extras.map((row) => [Number(row.id), row]))
  const spabByPss = new Map<string, string>(spabs.map((row) => [row.pss_no, row.spab_no]))
  const cancelled = new Set([...goodsByPss].filter(([, items]) => items.every((item) => item.quantity === 0)).map(([pss]) => pss))
  const replacements = await findReplacements([...cancelled])
  const replacementGoods = await outboundGoods([...replacements.values()].flat())

  const trips = new Map<string, Trip>()
  for (const row of shipments) {
    const vendor = vendorOf(row.transporter_name) ?? vendorOf(noteValue(row.notes, 'Vendor'))
    if (!vendor) continue
    const trip: Trip = trips.get(row.trip_id) ?? {
      trip_no: row.trip_id, vendor, date: wibDate(row.dispatch_time) ?? row.document_date,
      vehicle: noteValue(row.notes, 'Tipe') ?? row.vehicle_type ?? null,
      cost: 0, tkbm: 0, invoice_no: null, invoice_date: null, shipments: [], issues: [],
    }
    trips.set(row.trip_id, trip)
    const extra = extraById.get(Number(row.id))
    trip.cost += Number(row.biaya_trucking ?? 0)
    trip.tkbm += Number(row.biaya_tkbm ?? 0)
    if (row.invoice_no_eksternal && !trip.invoice_no) {
      trip.invoice_no = String(row.invoice_no_eksternal).trim()
      trip.invoice_date = extra?.invoice_date ?? null
    }

    let pss: string | null = row.pss_no
    let goods: Goods[] = row.crossdocking_id
      ? crossdock.filter((item) => item.crossdocking_id === row.crossdocking_id).map((item) => ({ item_no: item.item_no, quantity: Number(item.quantity ?? 0) }))
      : goodsByPss.get(row.pss_no) ?? []
    if (!row.crossdocking_id && cancelled.has(row.pss_no)) {
      // PSS dibatalkan lalu terbit ulang: laporan memakai nomor barunya bila penggantinya hanya satu.
      const next = (replacements.get(row.pss_no) ?? []).filter((no) => replacementGoods.get(no)?.some((item) => item.quantity > 0))
      if (next.length === 1) {
        pss = next[0]
        goods = replacementGoods.get(next[0]) ?? []
        trip.issues.push(`${row.pss_no} dibatalkan di NAV, diganti ${next[0]}`)
      } else {
        trip.issues.push(`${row.pss_no} dibatalkan di NAV`)
      }
    }
    const spab = spabByPss.get(row.pss_no) ?? null
    trip.shipments.push({
      pss_no: pss, portal_pss_no: row.pss_no, customer_name: row.customer_name, city: row.destination_city,
      goods: goodsSummary(goods), spab_no: spab, spab_from_portal: Boolean(spab),
      delivered_date: wibDate(row.delivery_time), pod_returned_date: extra?.pod_returned_date ?? null,
    })
  }
  return trips
}

async function loadRecap(): Promise<FreightRecap> {
  const [pos, trips] = await Promise.all([
    fetchAll((from, to) => supabaseAdmin.from('freight_po').select('*').gte('document_date', DATA_START_DATE).order('poga_no').range(from, to)),
    loadTrips(),
  ])
  const matches = matchPoToTrips(
    pos.map((po) => ({ poga_no: po.poga_no, vendor_no: po.vendor_no, document_date: po.document_date, amount: Number(po.amount), lines: po.lines ?? [], trip_no_manual: po.trip_no_manual })),
    [...trips.values()].map((trip) => ({ trip_no: trip.trip_no, vendor_code: trip.vendor.code, date: trip.date, cities: trip.shipments.map((item) => item.city ?? ''), cost: trip.cost })),
  )

  const rows: RecapRow[] = pos.map((po) => {
    const vendor = FREIGHT_VENDORS.find((item) => item.code === po.vendor_no)
    const lines = (po.lines ?? []) as FreightPoLine[]
    const manualSpab = (po.spab_manual ?? {}) as Record<string, string>
    const tripNo = matches.get(po.poga_no)
    const trip = tripNo ? trips.get(tripNo) : undefined
    const amount = Number(po.amount)
    const vehicle = vehicleFromLines(lines)
    const issues: string[] = []
    if (!trip && po.trip_no_manual !== '-') issues.push(tripNo ? `${tripNo} tidak ditemukan` : 'Belum ada trip yang cocok')
    if (trip) {
      const portalTotal = trip.cost + trip.tkbm
      if (!trip.cost) issues.push('Biaya belum diinput di Shipment Cost')
      // POGA bisa dibuat dengan atau tanpa TKBM.
      else if (trip.cost !== amount && portalTotal !== amount) issues.push(`Nilai beda: POGA ${rupiah(amount)}, Shipment Cost ${rupiah(portalTotal)}`)
      if (vehicle && trip.vehicle && normalizeVehicle(vehicle) !== normalizeVehicle(trip.vehicle)) issues.push(`Armada beda: POGA ${vehicle}, portal ${trip.vehicle}`)
      issues.push(...trip.issues)
    }
    if (!po.ppr_no) issues.push('Belum ada PPR')
    const cost = trip?.cost || amount
    const tkbm = trip?.cost ? trip.tkbm : 0
    const inclVat = Number(po.amount_incl_vat)
    const vat = amount > 0 && inclVat > 0 ? Math.round((inclVat / amount - 1) * 10_000) / 10_000 : vendor?.vat ?? 0
    const invoiceNo = trip?.invoice_no ?? null
    const invoiceDate = trip?.invoice_date ?? null
    return {
      key: po.poga_no, poga_no: po.poga_no, date: po.document_date, vendor: vendor?.short ?? po.vendor_name ?? po.vendor_no,
      vehicle: vehicle ?? trip?.vehicle ?? null, description: lines.map((line) => line.description).join(' + '),
      pq_no: po.pq_no, ppr_no: po.ppr_no, trip_no: trip?.trip_no ?? null, trip_no_manual: po.trip_no_manual,
      cost, tkbm, vat, total: Math.round((cost + tkbm) * (1 + vat)), cost_from_po: !trip?.cost,
      invoice_no: invoiceNo, invoice_date: invoiceDate, pa_no: po.pa_no, pa_date: po.pa_date, remarks: po.remarks,
      auto_remarks: invoiceNo ? ['Pengajuan Dana Biaya Kirim Barang', invoiceNo, invoiceDate?.split('-').reverse().join('/')].filter(Boolean).join(' ') : null,
      shipments: (trip?.shipments ?? []).map((item) => ({ ...item, spab_no: item.spab_no ?? (item.portal_pss_no ? manualSpab[item.portal_pss_no] : null) ?? null })),
      issues,
    }
  })

  const matched = new Set(matches.values())
  for (const trip of trips.values()) {
    if (matched.has(trip.trip_no)) continue
    rows.push({
      key: trip.trip_no, poga_no: null, date: trip.date, vendor: trip.vendor.short, vehicle: trip.vehicle, description: '',
      pq_no: null, ppr_no: null, trip_no: trip.trip_no, trip_no_manual: null,
      cost: trip.cost, tkbm: trip.tkbm, vat: trip.vendor.vat, total: Math.round((trip.cost + trip.tkbm) * (1 + trip.vendor.vat)), cost_from_po: false,
      invoice_no: trip.invoice_no, invoice_date: trip.invoice_date, pa_no: null, pa_date: null, remarks: null, auto_remarks: null,
      shipments: trip.shipments, issues: ['Belum ada POGA di NAV', ...trip.issues],
    })
  }
  rows.sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key))

  return {
    rows,
    trips: [...trips.values()].sort((a, b) => b.trip_no.localeCompare(a.trip_no)).map((trip) => ({
      trip_no: trip.trip_no, vendor: trip.vendor.short, date: trip.date,
      label: [...new Set(trip.shipments.map((item) => `${item.customer_name ?? '-'}${item.city ? ` (${item.city})` : ''}`))].join(', '),
    })),
    syncedAt: pos.reduce<string | null>((latest, po) => (!latest || po.synced_at > latest ? po.synced_at : latest), null),
    error: null,
  }
}

export async function getFreightRecap(): Promise<FreightRecap> {
  await requireAuthenticatedUser()
  try {
    return await loadRecap()
  } catch (error: any) {
    return { rows: [], trips: [], syncedAt: null, error: error?.message ?? 'Gagal memuat rekapan' }
  }
}

const clean = (value: unknown, max: number) => String(value ?? '').trim().slice(0, max) || null

/** Simpan isian user untuk satu POGA; kolom dari NAV tidak disentuh. */
export async function saveFreightPo(input: SaveFreightPoInput): Promise<{ error?: string }> {
  const user = await requireAuthenticatedUser()
  try {
    const poga = clean(input.poga_no, 40)
    if (!poga) throw new Error('Nomor POGA kosong.')
    const paDate = clean(input.pa_date, 10)
    if (paDate && !/^\d{4}-\d{2}-\d{2}$/.test(paDate)) throw new Error('Tanggal PA tidak valid.')
    const { data: current, error: currentError } = await supabaseAdmin.from('freight_po').select('spab_manual').eq('poga_no', poga).maybeSingle()
    if (currentError) throw new Error(currentError.message)
    if (!current) throw new Error(`${poga} tidak ditemukan.`)

    const trip = clean(input.trip_no_manual, 40)
    if (trip && trip !== '-') {
      const { data: found, error: tripError } = await supabaseAdmin.from('shipment_tracking').select('id').eq('trip_id', trip).limit(1)
      if (tripError) throw new Error(tripError.message)
      if (!found?.length) throw new Error(`${trip} tidak ditemukan.`)
      const { data: other, error: otherError } = await supabaseAdmin.from('freight_po').select('poga_no').eq('trip_no_manual', trip).neq('poga_no', poga).limit(1)
      if (otherError) throw new Error(otherError.message)
      if (other?.length) throw new Error(`${trip} sudah dipasangkan dengan ${other[0].poga_no}.`)
    }

    // Digabung dengan isian lama, agar mengganti trip tidak menghapus SPAB milik PSS lain.
    const spab: Record<string, string> = { ...(current.spab_manual ?? {}) }
    for (const [pss, value] of Object.entries(input.spab ?? {})) {
      const no = clean(value, 80)
      if (no) spab[pss.slice(0, 40)] = no
      else delete spab[pss]
    }
    const { error } = await supabaseAdmin.from('freight_po').update({
      trip_no_manual: trip, pa_no: clean(input.pa_no, 80), pa_date: paDate, remarks: clean(input.remarks, 500), spab_manual: spab,
      updated_by: user.email ?? null, updated_at: new Date().toISOString(),
    }).eq('poga_no', poga)
    if (error) throw new Error(error.message)
    return {}
  } catch (error: any) {
    return { error: error?.message ?? 'Gagal menyimpan' }
  }
}
