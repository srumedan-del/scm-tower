'use server'

import { supabaseAdmin } from '@/lib/supabaseAdmin'
import { requireAuthenticatedUser } from '@/lib/requireUser'
import { wibToday } from '@/lib/wib-time'

/**
 * Permintaan ke Pusat (form F-SRU-SCMP-18). Realisasi dihitung otomatis dari penerimaan cabang:
 * - kode item harus persis sama (varian -N dan -N-E adalah SKU berbeda, keputusan owner Des 2026);
 * - hanya PTR pengiriman (bukan koreksi) dengan posting_date >= tanggal permintaan;
 * - dialokasikan FIFO: permintaan tertua per item terisi lebih dulu.
 * Permintaan lama tidak di-backfill; data mulai dari permintaan baru.
 */

export type LineStatus = 'Terbuka' | 'Sebagian' | 'Terpenuhi' | 'Ditutup'

export type Realisation = {
  ptr_no: string
  transfer_order_no: string | null
  posting_date: string
  quantity: number
}

export type StockRequestLine = {
  id: number
  line_no: number
  sku_code: string
  item_name: string | null
  uom: string | null
  qty_requested: number
  avg3_snapshot: number | null
  stock_snapshot: number | null
  intransit_snapshot: number | null
  keterangan: string | null
  closed_qty: number
  closed_reason: string | null
  received: number
  gap: number
  status: LineStatus
  realisations: Realisation[]
}

export type StockRequest = {
  id: number
  order_no: string
  order_date: string
  periode: string | null
  cabang: string
  divisi: string
  requested_by: string | null
  checked_by: string | null
  approved_by: string | null
  notes: string | null
  created_by: string | null
  lines: StockRequestLine[]
  requested: number
  received: number
  gap: number
  status: LineStatus
  aging_days: number
}

export type SkuOption = { sku_code: string; item_name: string; uom: string | null }

export type SkuMetrics = { avg3: number; stock: number; intransit: number | null; intransit_date: string | null }

export type StockRequestInput = {
  id?: number
  order_no: string
  order_date: string
  periode: string
  requested_by: string
  checked_by: string
  approved_by: string
  notes: string
  lines: {
    sku_code: string
    item_name: string
    uom: string
    qty_requested: number
    intransit: number | null
    keterangan: string
  }[]
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const PAGE = 1000
const clean = (value: unknown) => String(value ?? '').trim() || null
const code = (value: unknown) => String(value ?? '').trim().toUpperCase()

async function fetchAll<T>(build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>) {
  const rows: T[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build(from, from + PAGE - 1)
    if (error) throw new Error(error.message)
    rows.push(...(data ?? []))
    if (!data || data.length < PAGE) return rows
  }
}

function daysBetween(from: string, to: string) {
  return Math.max(0, Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000))
}

function lineStatus(need: number, received: number, closed: number): LineStatus {
  if (received >= need) return closed > 0 ? 'Ditutup' : 'Terpenuhi'
  return received > 0 ? 'Sebagian' : 'Terbuka'
}

const STATUS_RANK: Record<LineStatus, number> = { Terbuka: 0, Sebagian: 1, Ditutup: 2, Terpenuhi: 3 }

function headerStatus(lines: StockRequestLine[]): LineStatus {
  if (!lines.length) return 'Terbuka'
  if (lines.every(line => line.gap <= 0)) return lines.some(line => line.status === 'Ditutup') ? 'Ditutup' : 'Terpenuhi'
  return lines.some(line => line.received > 0) ? 'Sebagian' : 'Terbuka'
}

/** Penerimaan PTR pengiriman per item sejak tanggal tertentu, diurutkan menurut posting_date. */
async function receiptsFor(skus: string[], since: string) {
  if (!skus.length) return new Map<string, Realisation[]>()
  const details = await fetchAll<{ document_no: string; item_no: string; posting_date: string; quantity: number }>((from, to) =>
    supabaseAdmin
      .from('receiving_detail')
      .select('document_no, item_no, posting_date, quantity')
      .in('item_no', skus)
      .gte('posting_date', since)
      .gt('quantity', 0)
      .order('posting_date')
      .order('id')
      .range(from, to))
  const ptrNos = [...new Set(details.map(row => row.document_no))]
  const headers = new Map<string, { transfer_order_no: string | null; ptr_type: string | null }>()
  for (let i = 0; i < ptrNos.length; i += 200) {
    const { data, error } = await supabaseAdmin
      .from('receiving_header')
      .select('ptr_no, transfer_order_no, ptr_type')
      .in('ptr_no', ptrNos.slice(i, i + 200))
    if (error) throw new Error(error.message)
    for (const row of data ?? []) headers.set(row.ptr_no, { transfer_order_no: row.transfer_order_no, ptr_type: row.ptr_type })
  }

  const grouped = new Map<string, Realisation>()
  for (const row of details) {
    const header = headers.get(row.document_no)
    if (header?.ptr_type === 'koreksi') continue
    const key = `${code(row.item_no)}|${row.document_no}`
    const current = grouped.get(key)
    if (current) current.quantity += Number(row.quantity) || 0
    else grouped.set(key, { ptr_no: row.document_no, transfer_order_no: header?.transfer_order_no ?? null, posting_date: row.posting_date, quantity: Number(row.quantity) || 0 })
  }
  const bySku = new Map<string, Realisation[]>()
  for (const [key, value] of grouped) {
    const sku = key.split('|')[0]
    bySku.set(sku, [...(bySku.get(sku) ?? []), value])
  }
  for (const list of bySku.values()) list.sort((a, b) => a.posting_date.localeCompare(b.posting_date) || a.ptr_no.localeCompare(b.ptr_no))
  return bySku
}

export async function getStockRequests(): Promise<StockRequest[]> {
  await requireAuthenticatedUser()
  const { data: headers, error } = await supabaseAdmin
    .from('stock_request')
    .select('id, order_no, order_date, periode, cabang, divisi, requested_by, checked_by, approved_by, notes, created_by')
    .order('order_date')
    .order('id')
  if (error) throw new Error(error.message)
  if (!headers?.length) return []

  const lines = await fetchAll<any>((from, to) =>
    supabaseAdmin
      .from('stock_request_line')
      .select('id, request_id, line_no, sku_code, item_name, uom, qty_requested, avg3_snapshot, stock_snapshot, intransit_snapshot, keterangan, closed_qty, closed_reason')
      .in('request_id', headers.map(row => row.id))
      .order('line_no')
      .order('id')
      .range(from, to))

  const orderDate = new Map(headers.map(row => [Number(row.id), String(row.order_date)]))
  const since = headers[0].order_date as string
  const receipts = await receiptsFor([...new Set(lines.map(line => code(line.sku_code)))], since)

  // FIFO per item: urutkan baris menurut tanggal permintaan lalu id; setiap penerimaan mengisi
  // baris tertua yang masih punya kebutuhan dan tanggal permintaannya <= tanggal posting PTR.
  const built = new Map<number, StockRequestLine>()
  const linesBySku = new Map<string, any[]>()
  for (const line of lines) linesBySku.set(code(line.sku_code), [...(linesBySku.get(code(line.sku_code)) ?? []), line])
  for (const [sku, skuLines] of linesBySku) {
    skuLines.sort((a, b) => orderDate.get(Number(a.request_id))!.localeCompare(orderDate.get(Number(b.request_id))!) || Number(a.id) - Number(b.id))
    const state = skuLines.map(line => ({
      line,
      need: Math.max(0, Number(line.qty_requested) - Number(line.closed_qty || 0)),
      received: 0,
      realisations: [] as Realisation[],
    }))
    for (const receipt of receipts.get(sku) ?? []) {
      let left = receipt.quantity
      for (const item of state) {
        if (left <= 0) break
        if (orderDate.get(Number(item.line.request_id))! > receipt.posting_date) continue
        const take = Math.min(left, item.need - item.received)
        if (take <= 0) continue
        item.received += take
        item.realisations.push({ ...receipt, quantity: take })
        left -= take
      }
    }
    for (const item of state) {
      const closed = Number(item.line.closed_qty || 0)
      built.set(Number(item.line.id), {
        id: Number(item.line.id),
        line_no: Number(item.line.line_no),
        sku_code: item.line.sku_code,
        item_name: item.line.item_name,
        uom: item.line.uom,
        qty_requested: Number(item.line.qty_requested),
        avg3_snapshot: item.line.avg3_snapshot == null ? null : Number(item.line.avg3_snapshot),
        stock_snapshot: item.line.stock_snapshot == null ? null : Number(item.line.stock_snapshot),
        intransit_snapshot: item.line.intransit_snapshot == null ? null : Number(item.line.intransit_snapshot),
        keterangan: item.line.keterangan,
        closed_qty: closed,
        closed_reason: item.line.closed_reason,
        received: item.received,
        gap: Math.max(0, item.need - item.received),
        status: lineStatus(item.need, item.received, closed),
        realisations: item.realisations,
      })
    }
  }

  const today = wibToday()
  return headers.map(row => {
    const requestLines = lines
      .filter(line => Number(line.request_id) === Number(row.id))
      .map(line => built.get(Number(line.id))!)
      .sort((a, b) => a.line_no - b.line_no || a.id - b.id)
    const gap = requestLines.reduce((sum, line) => sum + line.gap, 0)
    return {
      id: Number(row.id),
      order_no: row.order_no,
      order_date: row.order_date,
      periode: row.periode,
      cabang: row.cabang,
      divisi: row.divisi,
      requested_by: row.requested_by,
      checked_by: row.checked_by,
      approved_by: row.approved_by,
      notes: row.notes,
      created_by: row.created_by,
      lines: requestLines,
      requested: requestLines.reduce((sum, line) => sum + line.qty_requested, 0),
      received: requestLines.reduce((sum, line) => sum + line.received, 0),
      gap,
      status: headerStatus(requestLines),
      aging_days: gap > 0 ? daysBetween(row.order_date, today) : 0,
    }
  }).reverse()
}

/** Pilihan kode: master SKU ditambah kode yang pernah diterima sejak Juni 2026 (kode NAV persis). */
export async function getSkuOptions(): Promise<SkuOption[]> {
  await requireAuthenticatedUser()
  const [master, received] = await Promise.all([
    fetchAll<{ sku_code: string; item_name: string | null; uom: string | null }>((from, to) =>
      supabaseAdmin.from('master_sku').select('sku_code, item_name, uom').eq('is_active', true).order('sku_code').range(from, to)),
    fetchAll<{ item_no: string; description: string | null }>((from, to) =>
      supabaseAdmin.from('receiving_detail').select('item_no, description').gte('posting_date', '2026-06-01').order('id').range(from, to)),
  ])
  const options = new Map<string, SkuOption>()
  for (const row of master) {
    const sku = code(row.sku_code)
    if (sku) options.set(sku, { sku_code: sku, item_name: String(row.item_name ?? '').trim(), uom: row.uom })
  }
  for (const row of received) {
    const sku = code(row.item_no)
    if (sku && !options.has(sku)) options.set(sku, { sku_code: sku, item_name: String(row.description ?? '').trim(), uom: null })
  }
  return [...options.values()].sort((a, b) => a.sku_code.localeCompare(b.sku_code))
}

function avgWindow(orderDate: string) {
  const [year, month] = orderDate.split('-').map(Number)
  const start = new Date(Date.UTC(year, month - 4, 1)).toISOString().slice(0, 10)
  const end = new Date(Date.UTC(year, month - 1, 1)).toISOString().slice(0, 10)
  return { start, end }
}

/**
 * Intransit per SKU dari snapshot StockAvCabang terakhir pada/sebelum tanggal tertentu.
 * Tabel belum ada / belum pernah diunggah -> date null (intransit tidak diketahui).
 */
async function latestIntransit(onOrBefore: string, skus?: string[]) {
  const empty = { date: null as string | null, bySku: new Map<string, number>() }
  const { data: snap, error } = await supabaseAdmin.from('sirup_stock_av').select('snapshot_date')
    .lte('snapshot_date', onOrBefore).order('snapshot_date', { ascending: false }).limit(1).maybeSingle()
  if (error || !snap) return empty
  const rows = await fetchAll<{ sku: string; stok_intransit: number }>((from, to) => {
    let query = supabaseAdmin.from('sirup_stock_av').select('sku, stok_intransit').eq('snapshot_date', snap.snapshot_date)
    if (skus) query = query.in('sku', skus)
    return query.order('id').range(from, to)
  })
  const bySku = new Map<string, number>()
  for (const row of rows) bySku.set(code(row.sku), (bySku.get(code(row.sku)) ?? 0) + Number(row.stok_intransit || 0))
  return { date: snap.snapshot_date as string, bySku }
}

async function metricsOrThrow(skus: string[], orderDate: string): Promise<Record<string, SkuMetrics>> {
  const list = [...new Set(skus.map(code).filter(Boolean))]
  if (!list.length) return {}
  const { start, end } = avgWindow(orderDate)
  const [sales, snapshot] = await Promise.all([
    fetchAll<{ item_no: string; quantity: number }>((from, to) =>
      supabaseAdmin.from('outbound_detail').select('item_no, quantity')
        .in('item_no', list).or('is_sale.eq.true,entry_type.eq."Assembly Consumption"').gte('posting_date', start).lt('posting_date', end)
        .order('id').range(from, to)),
    supabaseAdmin.from('sirup_stock_row').select('snapshot_date').lte('snapshot_date', orderDate)
      .order('snapshot_date', { ascending: false }).limit(1).maybeSingle(),
  ])
  if (snapshot.error) throw new Error(snapshot.error.message)
  const stockRows = snapshot.data
    ? await fetchAll<{ no_item: string; qty: number }>((from, to) =>
        supabaseAdmin.from('sirup_stock_row').select('no_item, qty')
          .eq('snapshot_date', snapshot.data!.snapshot_date).in('no_item', list).order('id').range(from, to))
    : []

  const intransit = await latestIntransit(orderDate, list)
  const result: Record<string, SkuMetrics> = Object.fromEntries(list.map(sku => [sku, {
    avg3: 0, stock: 0, intransit: intransit.date ? intransit.bySku.get(sku) ?? 0 : null, intransit_date: intransit.date,
  }]))
  for (const row of sales) {
    const sku = code(row.item_no)
    if (result[sku]) result[sku].avg3 += -Number(row.quantity || 0) / 3
  }
  for (const row of stockRows) {
    const sku = code(row.no_item)
    if (result[sku]) result[sku].stock += Number(row.qty || 0)
  }
  for (const value of Object.values(result)) value.avg3 = Math.round(Math.max(0, value.avg3))
  return result
}

/** AVG pemakaian (penjualan + konsumsi assembly) 3 bulan penuh sebelum bulan permintaan, dan stok SIRUP terakhir pada/sebelum tanggal permintaan. */
export async function getSkuMetrics(skus: string[], orderDate: string): Promise<{ data?: Record<string, SkuMetrics>; error?: string }> {
  await requireAuthenticatedUser()
  try {
    if (!DATE_RE.test(orderDate)) throw new Error('Tanggal permintaan tidak valid.')
    return { data: await metricsOrThrow(skus, orderDate) }
  } catch (error: any) {
    return { error: error?.message || 'Gagal menghitung AVG dan stok.' }
  }
}

const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII']

/** Nomor berikutnya dengan format NNN/SRU/MDN/<bulan romawi>/<tahun>, urut per tahun. */
export async function suggestOrderNo(orderDate: string): Promise<string> {
  await requireAuthenticatedUser()
  const date = DATE_RE.test(orderDate) ? orderDate : wibToday()
  const [year, month] = date.split('-').map(Number)
  const { data, error } = await supabaseAdmin.from('stock_request').select('order_no').like('order_no', `%/${year}`)
  if (error) throw new Error(error.message)
  const max = Math.max(0, ...(data ?? []).map(row => Number(String(row.order_no).split('/')[0]) || 0))
  return `${String(max + 1).padStart(3, '0')}/SRU/MDN/${ROMAN[month - 1]}/${year}`
}

export async function saveStockRequest(input: StockRequestInput): Promise<{ id?: number; error?: string }> {
  const user = await requireAuthenticatedUser()
  try {
    const orderNo = String(input.order_no ?? '').trim().toUpperCase()
    if (!orderNo) throw new Error('No. permintaan wajib diisi.')
    if (!DATE_RE.test(input.order_date)) throw new Error('Tanggal permintaan wajib diisi.')
    if (input.order_date > wibToday()) throw new Error('Tanggal permintaan tidak boleh setelah hari ini.')

    const lines = (input.lines ?? [])
      .map(line => ({
        sku_code: code(line.sku_code),
        item_name: clean(line.item_name),
        uom: clean(line.uom)?.toUpperCase() ?? null,
        qty_requested: Number(line.qty_requested),
        intransit: line.intransit == null || String(line.intransit) === '' ? null : Number(line.intransit),
        keterangan: clean(line.keterangan)?.slice(0, 300) ?? null,
      }))
      .filter(line => line.sku_code)
    if (!lines.length) throw new Error('Isi minimal satu item.')
    const seen = new Set<string>()
    for (const [index, line] of lines.entries()) {
      if (!Number.isFinite(line.qty_requested) || line.qty_requested <= 0) throw new Error(`Baris ${index + 1}: qty permintaan harus lebih dari 0.`)
      if (line.intransit != null && (!Number.isFinite(line.intransit) || line.intransit < 0)) throw new Error(`Baris ${index + 1}: intransit tidak valid.`)
      if (seen.has(line.sku_code)) throw new Error(`${line.sku_code} tercantum lebih dari sekali; gabungkan qty-nya.`)
      seen.add(line.sku_code)
    }

    const { data: duplicate, error: duplicateError } = await supabaseAdmin.from('stock_request').select('id').eq('order_no', orderNo).maybeSingle()
    if (duplicateError) throw new Error(duplicateError.message)
    if (duplicate && Number(duplicate.id) !== Number(input.id)) throw new Error(`${orderNo} sudah tercatat.`)

    const metrics = await metricsOrThrow(lines.map(line => line.sku_code), input.order_date)
    const header = {
      order_no: orderNo,
      order_date: input.order_date,
      periode: clean(input.periode),
      requested_by: clean(input.requested_by),
      checked_by: clean(input.checked_by),
      approved_by: clean(input.approved_by),
      notes: clean(input.notes)?.slice(0, 500) ?? null,
      updated_at: new Date().toISOString(),
    }

    let id = Number(input.id)
    const closedBySku = new Map<string, { closed_qty: number; closed_reason: string | null }>()
    if (id) {
      const { data: existing, error: existingError } = await supabaseAdmin
        .from('stock_request_line').select('sku_code, closed_qty, closed_reason').eq('request_id', id)
      if (existingError) throw new Error(existingError.message)
      for (const row of existing ?? []) closedBySku.set(code(row.sku_code), { closed_qty: Number(row.closed_qty || 0), closed_reason: row.closed_reason })
      const { error } = await supabaseAdmin.from('stock_request').update(header).eq('id', id)
      if (error) throw new Error(error.message)
      const { error: deleteError } = await supabaseAdmin.from('stock_request_line').delete().eq('request_id', id)
      if (deleteError) throw new Error(deleteError.message)
    } else {
      const { data, error } = await supabaseAdmin
        .from('stock_request').insert({ ...header, created_by: user.email ?? null }).select('id').single()
      if (error) throw new Error(error.message)
      id = Number(data.id)
    }

    const { error: lineError } = await supabaseAdmin.from('stock_request_line').insert(lines.map((line, index) => {
      const closed = closedBySku.get(line.sku_code)
      return {
        request_id: id,
        line_no: index + 1,
        sku_code: line.sku_code,
        item_name: line.item_name,
        uom: line.uom,
        qty_requested: line.qty_requested,
        avg3_snapshot: metrics[line.sku_code]?.avg3 ?? null,
        stock_snapshot: metrics[line.sku_code]?.stock ?? null,
        intransit_snapshot: line.intransit,
        keterangan: line.keterangan,
        closed_qty: closed ? Math.min(closed.closed_qty, line.qty_requested) : 0,
        closed_reason: closed?.closed_reason ?? null,
      }
    }))
    if (lineError) throw new Error(lineError.message)
    return { id }
  } catch (error: any) {
    return { error: error?.message || 'Gagal menyimpan permintaan.' }
  }
}

export async function deleteStockRequest(id: number): Promise<{ error?: string }> {
  await requireAuthenticatedUser()
  try {
    const { error } = await supabaseAdmin.from('stock_request').delete().eq('id', id)
    if (error) throw new Error(error.message)
    return {}
  } catch (error: any) {
    return { error: error?.message || 'Gagal menghapus permintaan.' }
  }
}

/**
 * Tutup sisa gap satu baris (mis. pusat membatalkan sisa). closedQty = qty yang tidak akan dikirim;
 * 0 membuka kembali baris tersebut.
 */
export async function setLineClosed(lineId: number, closedQty: number, reason: string): Promise<{ error?: string }> {
  await requireAuthenticatedUser()
  try {
    const qty = Number(closedQty)
    if (!Number.isFinite(qty) || qty < 0) throw new Error('Qty tutup tidak valid.')
    const { data: line, error } = await supabaseAdmin.from('stock_request_line').select('qty_requested').eq('id', lineId).maybeSingle()
    if (error) throw new Error(error.message)
    if (!line) throw new Error('Baris permintaan tidak ditemukan.')
    if (qty > Number(line.qty_requested)) throw new Error('Qty tutup melebihi qty permintaan.')
    const text = clean(reason)?.slice(0, 300) ?? null
    if (qty > 0 && !text) throw new Error('Alasan penutupan wajib diisi.')
    const { error: updateError } = await supabaseAdmin
      .from('stock_request_line').update({ closed_qty: qty, closed_reason: qty > 0 ? text : null }).eq('id', lineId)
    if (updateError) throw new Error(updateError.message)
    return {}
  } catch (error: any) {
    return { error: error?.message || 'Gagal memperbarui baris.' }
  }
}

// ---------------------------------------------------------------------------
// Early warning: apa yang harus dipesan ke pusat.

/** Hari non-kerja selain Sabtu/Minggu (akhir tahun 2026: aktif lagi 4 Jan, 6 Jan libur). */
const NON_WORKING = new Set(['2026-12-25', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-06'])

function isWorkingDay(date: Date) {
  const day = date.getUTCDay()
  return day !== 0 && day !== 6 && !NON_WORKING.has(date.toISOString().slice(0, 10))
}

function workingDaysBetween(start: string, endExclusive: string) {
  let count = 0
  for (let d = new Date(`${start}T00:00:00Z`); d.toISOString().slice(0, 10) < endExclusive; d.setUTCDate(d.getUTCDate() + 1)) {
    if (isWorkingDay(d)) count++
  }
  return count
}

/** Tanggal setelah menambah n hari kerja (n boleh negatif). */
function addWorkingDays(start: string, n: number) {
  const d = new Date(`${start}T00:00:00Z`)
  const step = n >= 0 ? 1 : -1
  let left = Math.abs(Math.round(n))
  while (left > 0) {
    d.setUTCDate(d.getUTCDate() + step)
    if (isWorkingDay(d)) left--
  }
  return d.toISOString().slice(0, 10)
}

export type WarningLevel = 'Kritis' | 'Pesan sekarang' | 'Segera' | 'Aman'

export type EarlyWarningRow = {
  sku_code: string
  item_name: string
  uom: string | null
  avg3: number
  daily: number
  stock: number
  open_request: number
  intransit: number
  incoming: number
  cover_days: number | null
  reorder_point: number
  target: number
  suggested: number
  stockout_date: string | null
  order_by: string | null
  level: WarningLevel
}

export type EarlyWarningParams = { leadTime: number; safetyDays: number; coverDays: number }

export type EarlyWarning = {
  snapshot_date: string | null
  intransit_date: string | null
  sales_from: string
  sales_to: string
  working_days: number
  params: EarlyWarningParams
  rows: EarlyWarningRow[]
}

/**
 * Pemakaian harian = (penjualan + konsumsi assembly) 3 bulan penuh terakhir ÷ hari kerja periode itu.
 * Reorder point = harian × (lead time + safety).
 * Kiriman masuk = maks(intransit StockAvCabang, gap permintaan yang belum diterima): intransit adalah bagian
 * dari gap yang sudah dikirim pusat, jadi keduanya tidak dijumlah agar tidak dihitung dua kali.
 * Posisi = stok SIRUP terakhir + kiriman masuk.
 * Saran qty = harian × (lead time + safety + cakupan) − posisi, dibulatkan ke atas.
 * Kritis = stok + intransit habis sebelum kiriman yang dipesan hari ini tiba (cakupan < lead time).
 */
export async function getEarlyWarning(input: Partial<EarlyWarningParams> = {}): Promise<{ data?: EarlyWarning; error?: string }> {
  await requireAuthenticatedUser()
  try {
    const params: EarlyWarningParams = {
      leadTime: Math.min(60, Math.max(1, Math.round(Number(input.leadTime) || 14))),
      safetyDays: Math.min(60, Math.max(0, Math.round(Number(input.safetyDays ?? 5)))),
      coverDays: Math.min(120, Math.max(1, Math.round(Number(input.coverDays) || 22))),
    }
    const today = wibToday()
    const { start, end } = avgWindow(today)
    const workingDays = Math.max(1, workingDaysBetween(start, end))

    const [{ data: snap, error: snapError }, sales] = await Promise.all([
      supabaseAdmin.from('sirup_stock_row').select('snapshot_date').order('snapshot_date', { ascending: false }).limit(1).maybeSingle(),
      // Pemakaian = penjualan + konsumsi komponen assembly. Barang hasil assembly di Medan (mis. HD SET BLMDN...)
      // tidak dipesan ke pusat, jadi dikeluarkan; kebutuhannya sudah tercermin di komponennya.
      fetchAll<{ item_no: string; description: string | null; quantity: number; entry_type: string | null; is_sale: boolean | null }>((from, to) =>
        supabaseAdmin.from('outbound_detail').select('item_no, description, quantity, entry_type, is_sale')
          .or('is_sale.eq.true,entry_type.in.("Assembly Consumption","Assembly Output")')
          .gte('posting_date', start).lt('posting_date', end).order('id').range(from, to)),
    ])
    if (snapError) throw new Error(snapError.message)
    const stockRows = snap
      ? await fetchAll<{ no_item: string; nama_item: string | null; qty: number }>((from, to) =>
          supabaseAdmin.from('sirup_stock_row').select('no_item, nama_item, qty').eq('snapshot_date', snap.snapshot_date).order('id').range(from, to))
      : []
    const [master, requests, intransit] = await Promise.all([
      fetchAll<{ sku_code: string; item_name: string | null; uom: string | null }>((from, to) =>
        supabaseAdmin.from('master_sku').select('sku_code, item_name, uom').order('sku_code').range(from, to)),
      getStockRequests().catch(() => [] as StockRequest[]),
      latestIntransit(today),
    ])

    const items = new Map<string, { name: string; uom: string | null; sold: number; stock: number; open: number; transit: number }>()
    const get = (sku: string) => {
      let item = items.get(sku)
      if (!item) { item = { name: '', uom: null, sold: 0, stock: 0, open: 0, transit: 0 }; items.set(sku, item) }
      return item
    }
    const assembled = new Set(sales.filter(row => row.entry_type === 'Assembly Output').map(row => code(row.item_no)))
    for (const row of sales) {
      if (row.entry_type === 'Assembly Output') continue
      const item = get(code(row.item_no))
      item.sold += -Number(row.quantity || 0)
      if (!item.name && row.description) item.name = row.description.trim()
    }
    for (const row of stockRows) {
      const item = get(code(row.no_item))
      item.stock += Number(row.qty || 0)
      if (row.nama_item) item.name = row.nama_item.trim()
    }
    for (const request of requests) for (const line of request.lines) if (line.gap > 0) get(code(line.sku_code)).open += line.gap
    for (const [sku, qty] of intransit.bySku) if (qty > 0) get(sku).transit += qty
    const masterBySku = new Map(master.map(row => [code(row.sku_code), row]))

    const rows: EarlyWarningRow[] = []
    for (const [sku, item] of items) {
      if (!sku || item.sold <= 0) continue // tanpa pemakaian 3 bulan: tidak ada dasar ramalan
      if (assembled.has(sku) || sku.startsWith('BIA-')) continue // hasil assembly lokal / ongkos kirim
      const daily = item.sold / workingDays
      const incoming = Math.max(item.transit, item.open)
      const position = item.stock + incoming
      const reorderPoint = Math.ceil(daily * (params.leadTime + params.safetyDays))
      const target = Math.ceil(daily * (params.leadTime + params.safetyDays + params.coverDays))
      const suggested = Math.max(0, Math.ceil(target - position))
      const coverDays = (item.stock + item.transit) / daily
      const positionCover = position / daily
      const level: WarningLevel = coverDays < params.leadTime
        ? 'Kritis'
        : position <= reorderPoint
          ? 'Pesan sekarang'
          : positionCover <= params.leadTime + params.safetyDays + 10
            ? 'Segera'
            : 'Aman'
      const master = masterBySku.get(sku)
      rows.push({
        sku_code: sku,
        item_name: item.name || master?.item_name || '',
        uom: master?.uom ?? null,
        avg3: Math.round(item.sold / 3),
        daily: Math.round(daily * 10) / 10,
        stock: item.stock,
        open_request: item.open,
        intransit: item.transit,
        incoming,
        cover_days: Math.floor(coverDays),
        reorder_point: reorderPoint,
        target,
        suggested: level === 'Aman' ? 0 : suggested,
        stockout_date: addWorkingDays(today, Math.floor(coverDays)),
        order_by: addWorkingDays(today, Math.floor(positionCover - params.leadTime - params.safetyDays)),
        level,
      })
    }
    const rank: Record<WarningLevel, number> = { Kritis: 0, 'Pesan sekarang': 1, Segera: 2, Aman: 3 }
    rows.sort((a, b) => rank[a.level] - rank[b.level] || (a.cover_days ?? 0) - (b.cover_days ?? 0))
    return { data: { snapshot_date: snap?.snapshot_date ?? null, intransit_date: intransit.date, sales_from: start, sales_to: end, working_days: workingDays, params, rows } }
  } catch (error: any) {
    return { error: error?.message || 'Gagal menghitung early warning.' }
  }
}
