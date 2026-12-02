'use server'

import { supabaseAdmin } from '@/lib/supabaseAdmin'
import { requireAuthenticatedUser } from '@/lib/requireUser'
import { normalizeToaNo } from '@/lib/toa'
import { wibToday } from '@/lib/wib-time'

/**
 * Dokumen TOA: transfer mesin (mis. mesin HD) ke customer, diinput manual.
 * Disimpan di crossdocking_header/detail dengan doc_kind = 'TOA' sehingga muncul di Buat Shipment
 * dan ikut alur Trip, aplikasi driver, POD, biaya kirim, dan SPAB seperti Crossdocking.
 */

export type ToaStatus = 'Belum dikirim' | 'Dalam trip' | 'Terkirim' | 'Gagal kirim'

export type ToaLine = {
  item_no: string | null
  description: string
  quantity: number
  uom: string | null
  serial_no: string | null
}

export type ToaDocument = {
  id: number
  toa_no: string
  document_date: string
  target_date: string
  customer_code: string | null
  customer_name: string
  destination_city: string | null
  destination_address: string | null
  notes: string | null
  created_by: string | null
  lines: ToaLine[]
  status: ToaStatus
  trip_id: string | null
}

export type ToaCustomerOption = {
  customer_code: string | null
  customer_name: string
  city: string | null
  address: string | null
}

export type ToaInput = {
  id?: number
  toa_no: string
  document_date: string
  target_date: string
  customer_code: string | null
  customer_name: string
  destination_city: string
  destination_address: string
  notes: string
  lines: ToaLine[]
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const clean = (value: unknown) => String(value ?? '').trim() || null

function nextMonthStart(month: string) {
  const [year, mon] = month.split('-').map(Number)
  return mon === 12 ? `${year + 1}-01-01` : `${year}-${String(mon + 1).padStart(2, '0')}-01`
}

function statusFrom(statuses: string[]): ToaStatus {
  if (statuses.some(status => status === 'Delivered' || status === 'Closed')) return 'Terkirim'
  if (statuses.some(status => status !== 'Failed Delivery')) return 'Dalam trip'
  if (statuses.length) return 'Gagal kirim'
  return 'Belum dikirim'
}

export async function getToaDocuments(month: string): Promise<ToaDocument[]> {
  await requireAuthenticatedUser()
  let query = supabaseAdmin
    .from('crossdocking_header')
    .select('id, crossdocking_no, document_date, promised_delivery_date, customer_code, customer_name, destination_city, destination_address, notes, created_by')
    .eq('doc_kind', 'TOA')
    .order('document_date', { ascending: false })
    .order('id', { ascending: false })
  if (/^\d{4}-\d{2}$/.test(month)) query = query.gte('document_date', `${month}-01`).lt('document_date', nextMonthStart(month))
  const { data: headers, error } = await query.limit(300)
  if (error) throw new Error(error.message)
  if (!headers?.length) return []

  const ids = headers.map(row => Number(row.id))
  const [{ data: details, error: detailError }, { data: shipments, error: shipmentError }] = await Promise.all([
    supabaseAdmin.from('crossdocking_detail').select('crossdocking_id, item_no, description, quantity, uom, lot_no').in('crossdocking_id', ids).order('id'),
    supabaseAdmin.from('shipment_tracking').select('crossdocking_id, status, trip_id, id').eq('source_type', 'Crossdocking').in('crossdocking_id', ids).order('id'),
  ])
  if (detailError) throw new Error(detailError.message)
  if (shipmentError) throw new Error(shipmentError.message)

  const linesById = new Map<number, ToaLine[]>()
  for (const row of details ?? []) {
    const id = Number(row.crossdocking_id)
    linesById.set(id, [...(linesById.get(id) ?? []), {
      item_no: row.item_no, description: row.description ?? '', quantity: Number(row.quantity ?? 0), uom: row.uom, serial_no: row.lot_no,
    }])
  }
  const shipmentsById = new Map<number, { status: string; trip_id: string | null }[]>()
  for (const row of shipments ?? []) {
    const id = Number(row.crossdocking_id)
    shipmentsById.set(id, [...(shipmentsById.get(id) ?? []), { status: String(row.status), trip_id: row.trip_id }])
  }

  return headers.map(row => {
    const linked = shipmentsById.get(Number(row.id)) ?? []
    return {
      id: Number(row.id),
      toa_no: row.crossdocking_no,
      document_date: row.document_date,
      target_date: row.promised_delivery_date,
      customer_code: row.customer_code,
      customer_name: row.customer_name ?? '',
      destination_city: row.destination_city,
      destination_address: row.destination_address,
      notes: row.notes,
      created_by: row.created_by,
      lines: linesById.get(Number(row.id)) ?? [],
      status: statusFrom(linked.map(item => item.status)),
      trip_id: [...linked].reverse().find(item => item.trip_id)?.trip_id ?? null,
    }
  })
}

export async function getToaCustomerOptions(): Promise<ToaCustomerOption[]> {
  await requireAuthenticatedUser()
  const { data, error } = await supabaseAdmin
    .from('customers')
    .select('customer_code, customer_name, city, address')
    .eq('is_active', true)
    .order('customer_name')
    .limit(2000)
  if (error) throw new Error(error.message)
  return (data ?? []).filter(row => row.customer_name).map(row => ({
    customer_code: row.customer_code, customer_name: row.customer_name, city: row.city, address: row.address,
  }))
}

async function hasShipment(id: number) {
  const { count, error } = await supabaseAdmin
    .from('shipment_tracking')
    .select('id', { count: 'exact', head: true })
    .eq('source_type', 'Crossdocking')
    .eq('crossdocking_id', id)
  if (error) throw new Error(error.message)
  return (count ?? 0) > 0
}

/** Error dikembalikan sebagai nilai agar pesannya tampil di production (bukan React error #441). */
export async function saveToaDocument(input: ToaInput): Promise<{ id?: number; error?: string }> {
  try {
    return { id: await saveToaOrThrow(input) }
  } catch (error: any) {
    return { error: error?.message || 'Gagal menyimpan dokumen TOA.' }
  }
}

async function saveToaOrThrow(input: ToaInput) {
  const user = await requireAuthenticatedUser()
  const toaNo = normalizeToaNo(input.toa_no ?? '')
  if (!/^TOA-[A-Z0-9-]{3,}$/.test(toaNo)) throw new Error('No. TOA wajib diawali "TOA-", mis. TOA-MDN-2611-0008.')
  if (!DATE_RE.test(input.document_date)) throw new Error('Tanggal dokumen wajib diisi.')
  if (input.document_date > wibToday()) throw new Error('Tanggal dokumen tidak boleh setelah hari ini.')
  if (!DATE_RE.test(input.target_date)) throw new Error('Target tanggal kirim wajib diisi.')
  if (input.target_date < input.document_date) throw new Error('Target kirim tidak boleh sebelum tanggal dokumen.')
  const customerName = String(input.customer_name ?? '').trim()
  if (!customerName) throw new Error('Customer wajib diisi.')
  const city = String(input.destination_city ?? '').trim().toUpperCase()
  if (!city) throw new Error('Kota tujuan wajib diisi.')

  const lines = (input.lines ?? [])
    .map(line => ({
      item_no: clean(line.item_no)?.toUpperCase() ?? null,
      description: String(line.description ?? '').trim(),
      quantity: Number(line.quantity),
      uom: clean(line.uom)?.toUpperCase() ?? null,
      serial_no: clean(line.serial_no),
    }))
    .filter(line => line.item_no || line.description || line.serial_no)
  if (!lines.length) throw new Error('Isi minimal satu barang (mis. mesin HD beserta nomor serinya).')
  for (const [index, line] of lines.entries()) {
    if (!line.description && !line.item_no) throw new Error(`Barang baris ${index + 1}: isi kode atau nama barang.`)
    if (!Number.isFinite(line.quantity) || line.quantity <= 0) throw new Error(`Barang baris ${index + 1}: jumlah harus lebih dari 0.`)
  }

  const { data: duplicate, error: duplicateError } = await supabaseAdmin
    .from('crossdocking_header').select('id').eq('crossdocking_no', toaNo).maybeSingle()
  if (duplicateError) throw new Error(duplicateError.message)
  if (duplicate && Number(duplicate.id) !== Number(input.id)) throw new Error(`${toaNo} sudah tercatat.`)

  const header = {
    crossdocking_no: toaNo,
    pss_no: toaNo,
    doc_kind: 'TOA',
    customer_code: clean(input.customer_code),
    customer_name: customerName,
    destination_city: city,
    destination_address: clean(input.destination_address),
    document_date: input.document_date,
    document_created_at: `${input.document_date}T08:00:00+07:00`,
    received_from_hq_date: input.document_date,
    promised_delivery_date: input.target_date,
    notes: clean(input.notes)?.slice(0, 500) ?? null,
    updated_at: new Date().toISOString(),
  }

  let id = Number(input.id)
  if (id) {
    const { data: current, error: currentError } = await supabaseAdmin
      .from('crossdocking_header').select('id, doc_kind, crossdocking_no, customer_name').eq('id', id).maybeSingle()
    if (currentError) throw new Error(currentError.message)
    if (!current || current.doc_kind !== 'TOA') throw new Error('Dokumen TOA tidak ditemukan.')
    if (await hasShipment(id) && (current.crossdocking_no !== toaNo || String(current.customer_name ?? '').trim() !== customerName)) {
      throw new Error('TOA ini sudah dibuatkan shipment; No. TOA dan customer tidak bisa diubah. Hapus shipment-nya dulu bila perlu.')
    }
    const { error } = await supabaseAdmin.from('crossdocking_header').update(header).eq('id', id)
    if (error) throw new Error(error.message)
    const { error: deleteError } = await supabaseAdmin.from('crossdocking_detail').delete().eq('crossdocking_id', id)
    if (deleteError) throw new Error(deleteError.message)
  } else {
    const { data, error } = await supabaseAdmin
      .from('crossdocking_header')
      .insert({ ...header, status: 'Ready', created_by: user.email ?? null })
      .select('id')
      .single()
    if (error) throw new Error(error.message)
    id = Number(data.id)
  }

  const { error: detailError } = await supabaseAdmin.from('crossdocking_detail').insert(lines.map(line => ({
    crossdocking_id: id,
    item_no: line.item_no,
    description: line.description || line.item_no,
    quantity: line.quantity,
    uom: line.uom,
    lot_no: line.serial_no,
  })))
  if (detailError) throw new Error(detailError.message)
  return id
}

export async function deleteToaDocument(id: number): Promise<{ error?: string }> {
  try {
    await requireAuthenticatedUser()
    const { data: current, error } = await supabaseAdmin.from('crossdocking_header').select('doc_kind').eq('id', id).maybeSingle()
    if (error) throw new Error(error.message)
    if (!current || current.doc_kind !== 'TOA') throw new Error('Dokumen TOA tidak ditemukan.')
    if (await hasShipment(id)) throw new Error('TOA ini sudah dibuatkan shipment. Hapus shipment-nya dulu di halaman Shipment.')
    const { error: detailError } = await supabaseAdmin.from('crossdocking_detail').delete().eq('crossdocking_id', id)
    if (detailError) throw new Error(detailError.message)
    const { error: headerError } = await supabaseAdmin.from('crossdocking_header').delete().eq('id', id)
    if (headerError) throw new Error(headerError.message)
    return {}
  } catch (error: any) {
    return { error: error?.message || 'Gagal menghapus dokumen TOA.' }
  }
}
