/**
 * POGA ekspedisi: pembacaan ekspor NAV (scripts/nav-sync) dan pencocokan dengan trip portal.
 * POGA tidak memuat nomor trip/PSS, jadi dicocokkan dari vendor, kota tujuan, tanggal, dan nilai.
 */
import { pickValue, toISODate, toNumber, type RawRow } from './nav-import/parse'

/** Vendor trucking yang direkap. Vendor lain (mis. Indojasa, kontainer mesin) tidak masuk rekapan. */
export const FREIGHT_VENDORS = [
  { code: 'VOTH001801', short: 'RSA', keyword: 'RIANG SARANA', vat: 0.011 },
  { code: 'VOTH002285', short: 'RACE', keyword: 'RAJA CEPAT', vat: 0.011 },
  { code: 'VOTH000095', short: 'ASSA', keyword: 'ADI SARANA', vat: 0.11 },
] as const

/** Item biaya jasa ekspedisi; sewa kendaraan (mis. BIA-264) dari vendor yang sama tidak ikut. */
const FREIGHT_ITEM = /^BIA-EKS-/i

export type FreightPoLine = { item_no: string; description: string; quantity: number; amount: number }
export type FreightPoNav = {
  poga_no: string
  vendor_no: string
  vendor_name: string | null
  location_code: string | null
  document_date: string
  nav_status: string | null
  amount: number
  amount_incl_vat: number
  received_not_invoiced: number | null
  pq_no: string | null
  ppr_no: string | null
  ppr_date: string | null
  lines: FreightPoLine[]
}

const text = (row: RawRow, ...names: string[]) => {
  const value = pickValue(row, names)
  return value == null ? null : String(value).trim() || null
}

/** Tanggal NAV: nomor seri Excel, atau teks bulan/tanggal/tahun. */
function navDateToIso(value: unknown): string | null {
  const us = typeof value === 'string' ? value.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/) : null
  if (us) return `${us[3]}-${us[1].padStart(2, '0')}-${us[2].padStart(2, '0')}`
  const iso = toISODate(value)
  return /^\d{4}-\d{2}-\d{2}$/.test(iso) && iso < '9999' ? iso : null
}

/** Gabungkan tiga daftar NAV (Purchase Orders, Purchase Lines, Posted Purchase Receipts) per POGA. */
export function mapFreightPos(orders: RawRow[], lines: RawRow[], receipts: RawRow[]): FreightPoNav[] {
  const linesByNo = new Map<string, FreightPoLine[]>()
  for (const row of lines) {
    const no = text(row, 'Document No.')
    const item = text(row, 'No.')
    if (!no || !item || !FREIGHT_ITEM.test(item)) continue
    linesByNo.set(no, [...(linesByNo.get(no) ?? []), {
      item_no: item,
      description: text(row, 'Description') ?? '',
      quantity: toNumber(pickValue(row, ['Quantity'])) ?? 0,
      amount: toNumber(pickValue(row, ['Line Amount Excl. VAT', 'Line Amount'])) ?? 0,
    }])
  }
  const receiptsByNo = new Map<string, { no: string; date: string | null }[]>()
  for (const row of receipts) {
    const order = text(row, 'Order No.')
    const no = text(row, 'No.')
    if (!order || !no) continue
    receiptsByNo.set(order, [...(receiptsByNo.get(order) ?? []), { no, date: navDateToIso(pickValue(row, ['Posting Date'])) }])
  }

  const result: FreightPoNav[] = []
  for (const row of orders) {
    const no = text(row, 'No.')
    const vendorNo = text(row, 'Buy-from Vendor No.')
    const date = navDateToIso(pickValue(row, ['Document Date']))
    if (!no?.startsWith('POGA-') || !vendorNo || !date) continue
    if (!FREIGHT_VENDORS.some((vendor) => vendor.code === vendorNo)) continue
    const poLines = linesByNo.get(no)
    if (!poLines?.length) continue
    const ppr = (receiptsByNo.get(no) ?? []).sort((a, b) => a.no.localeCompare(b.no))
    result.push({
      poga_no: no,
      vendor_no: vendorNo,
      vendor_name: text(row, 'Buy-from Vendor Name'),
      location_code: text(row, 'Location Code'),
      document_date: date,
      nav_status: text(row, 'Status'),
      amount: toNumber(pickValue(row, ['Amount'])) ?? 0,
      amount_incl_vat: toNumber(pickValue(row, ['Amount Including VAT'])) ?? 0,
      received_not_invoiced: toNumber(pickValue(row, ['Amount Received Not Invoiced (LCY) Incl. VAT', 'Amount Received Not Invoiced (LCY)'])),
      pq_no: text(row, 'Quote No.'),
      ppr_no: ppr.map((item) => item.no).join(', ') || null,
      ppr_date: ppr[0]?.date ?? null,
      lines: poLines,
    })
  }
  return result
}

/** Jenis armada dari uraian POGA. RSA menulis tonase: 4 ton = CDD, 6 ton = CDD-L, 7 ton = Fuso. */
export function vehicleFromLines(lines: { description: string }[]): string | null {
  const all = lines.map((line) => line.description.toUpperCase()).join(' | ')
  if (/FUSO/.test(all)) return 'FUSO'
  if (/CDD\s*-?\s*L\b/.test(all)) return 'CDD-L'
  if (/\bCDD\b/.test(all)) return 'CDD'
  if (/CDE\s*-?\s*L\b/.test(all)) return 'CDE-L'
  if (/\bCDE\b/.test(all)) return 'CDE'
  if (/L\s*-?\s*300/.test(all)) return 'L300'
  if (/GRAND\s*MAX/.test(all)) return 'GRANDMAX'
  if (/\b7\s*TON/.test(all)) return 'FUSO'
  if (/\b6\s*TON/.test(all)) return 'CDD-L'
  if (/\b4\s*TON/.test(all)) return 'CDD'
  return null
}

export const normalizeVehicle = (value: string | null | undefined) => {
  const v = String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
  return v.startsWith('CDDL') ? 'CDDL' : v.startsWith('CDEL') ? 'CDEL' : v.startsWith('CDD') ? 'CDD' : v.startsWith('CDE') ? 'CDE' : v
}

const letters = (value: string) => value.toUpperCase().replace(/[^A-Z]/g, '')

export type TripForMatch = { trip_no: string; vendor_code: string; date: string; cities: string[]; cost: number }
export type PoForMatch = {
  poga_no: string
  vendor_no: string
  document_date: string
  amount: number
  lines: { description: string }[]
  trip_no_manual: string | null
}

const DAY = 86_400_000
/** Trip berangkat paling cepat 3 hari sebelum dan paling lambat 10 hari setelah tanggal POGA. */
const EARLY_DAYS = 3
const LATE_DAYS = 10

/**
 * Pasangkan satu POGA ke satu trip. Pilihan user didahulukan; sisanya otomatis bila vendor sama,
 * tanggal berdekatan, dan kota tujuan trip tertulis di uraian POGA. Nilai yang sama dan tanggal
 * terdekat menang; nilai berbeda tetap dipasangkan agar selisihnya terlihat di laporan.
 */
export function matchPoToTrips(pos: PoForMatch[], trips: TripForMatch[]): Map<string, string> {
  const result = new Map<string, string>()
  const used = new Set<string>()
  for (const po of pos) {
    if (po.trip_no_manual && po.trip_no_manual !== '-') {
      result.set(po.poga_no, po.trip_no_manual)
      used.add(po.trip_no_manual)
    }
  }
  const candidates: { poga: string; trip: string; score: number }[] = []
  for (const po of pos) {
    if (po.trip_no_manual) continue
    // "MEDAN-PEKANBARU": Medan di sini kota asal, bukan tujuan.
    const description = letters(po.lines.map((line) => line.description.replace(/MEDAN\s*-\s*/gi, '')).join(' '))
    for (const trip of trips) {
      if (used.has(trip.trip_no) || trip.vendor_code !== po.vendor_no) continue
      const gap = Math.round((Date.parse(trip.date) - Date.parse(po.document_date)) / DAY)
      if (gap < -EARLY_DAYS || gap > LATE_DAYS) continue
      if (!trip.cities.some((city) => letters(city).length >= 4 && description.includes(letters(city)))) continue
      candidates.push({ poga: po.poga_no, trip: trip.trip_no, score: Math.abs(gap) + (trip.cost > 0 && trip.cost !== po.amount ? 20 : 0) })
    }
  }
  candidates.sort((a, b) => a.score - b.score || a.poga.localeCompare(b.poga) || a.trip.localeCompare(b.trip))
  for (const { poga, trip } of candidates) {
    if (result.has(poga) || used.has(trip)) continue
    result.set(poga, trip)
    used.add(trip)
  }
  return result
}

/** "300 SET HD" bila dialyzer dan blood tubing sama banyak; selain itu daftar kode dan qty. */
export function goodsSummary(items: { item_no: string; quantity: number }[]): string {
  const shipped = items.filter((item) => item.quantity > 0 && !/^(HD SET|BIA-)/i.test(item.item_no))
  const sum = (pattern: RegExp) => shipped.filter((item) => pattern.test(item.item_no)).reduce((total, item) => total + item.quantity, 0)
  const dialyzer = sum(/^ELISIO/i)
  const tubing = sum(/^A\d{3}-/i)
  if (dialyzer > 0 && dialyzer === tubing) return `${dialyzer.toLocaleString('id-ID')} SET HD`
  const sorted = [...shipped].sort((a, b) => b.quantity - a.quantity)
  const shown = sorted.slice(0, 5).map((item) => `${item.item_no} ${item.quantity.toLocaleString('id-ID')}`).join('; ')
  return sorted.length > 5 ? `${shown}; +${sorted.length - 5} item lain` : shown
}
