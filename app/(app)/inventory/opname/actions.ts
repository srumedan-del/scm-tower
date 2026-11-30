'use server'

import { supabaseAdmin } from '@/lib/supabaseAdmin'
import { requireAuthenticatedUser } from '@/lib/requireUser'
import { extractOpnameLines, LINE_STATUSES, OPNAME_PERIODS, opnameTakesAll, SESSION_STATUSES, sortOpnameLines, statusFromProgress, type OpnamePeriod } from '@/lib/stock-opname'

export type OpnameSession = {
  id: number
  opname_date: string
  source: 'sirup' | 'upload'
  source_note: string | null
  period?: OpnamePeriod
  pic: string | null
  status: typeof SESSION_STATUSES[number]
  notes: string | null
  /** PDF berita acara yang sudah ditandatangani lengkap (storage pod-documents). */
  signed_pdf_path?: string | null
  signed_pdf_uploaded_at?: string | null
  signed_pdf_uploaded_by?: string | null
  created_by: string | null
  created_at: string
  updated_at: string
  line_count?: number
  counted_count?: number
  diff_count?: number
}

export type OpnameLine = {
  id: number
  session_id: number
  sort_order: number
  bincode: string | null
  kategori: string | null
  no_item: string | null
  nama_item: string | null
  serial_no: string | null
  lot_no: string | null
  expiration_date: string | null
  qty_system: number
  qty_physical: number | null
  penyebab: string | null
  action_plan: string | null
  line_status: typeof LINE_STATUSES[number] | null
}

export type OpnameSigner = { name: string; title: string }
export type OpnameSettings = { signers: OpnameSigner[]; default_pic: string | null }

const MIGRATION_HINT = 'Jalankan dulu supabase/migration_v50_stock_opname.sql di Supabase.'
const PERIOD_HINT = 'Jalankan dulu supabase/migration_v51_stock_opname_period.sql di Supabase.'

function explain(error: { message: string }) {
  if (/period/.test(error.message) && /does not exist|schema cache|column/.test(error.message)) return PERIOD_HINT
  return /stock_opname/.test(error.message) && /does not exist|schema cache/.test(error.message) ? MIGRATION_HINT : error.message
}

function checkPeriod(period: string): OpnamePeriod {
  if (!OPNAME_PERIODS.includes(period as OpnamePeriod)) throw new Error('Periode opname tidak valid')
  return period as OpnamePeriod
}

async function userLabel() {
  const user = await requireAuthenticatedUser()
  return String(user.user_metadata?.full_name || user.user_metadata?.name || user.email || 'unknown')
}

export async function listOpnameSessions(period: OpnamePeriod): Promise<OpnameSession[]> {
  await requireAuthenticatedUser()
  const { data, error } = await supabaseAdmin.from('stock_opname_session').select('*').eq('period', checkPeriod(period)).order('opname_date', { ascending: false }).order('id', { ascending: false }).limit(100)
  if (error) throw new Error(explain(error))
  const sessions = (data ?? []) as OpnameSession[]
  if (!sessions.length) return sessions
  const { data: lines } = await supabaseAdmin.from('stock_opname_line').select('session_id, qty_system, qty_physical').in('session_id', sessions.map(s => s.id))
  return sessions.map(session => {
    const own = (lines ?? []).filter(line => Number(line.session_id) === session.id)
    const counted = own.filter(line => line.qty_physical != null)
    return {
      ...session,
      line_count: own.length,
      counted_count: counted.length,
      diff_count: counted.filter(line => Number(line.qty_physical) !== Number(line.qty_system)).length,
    }
  })
}

export async function getOpnameSession(id: number): Promise<{ session: OpnameSession; lines: OpnameLine[] }> {
  await requireAuthenticatedUser()
  const [{ data: session, error }, { data: lines, error: linesError }] = await Promise.all([
    supabaseAdmin.from('stock_opname_session').select('*').eq('id', id).maybeSingle(),
    supabaseAdmin.from('stock_opname_line').select('*').eq('session_id', id).order('sort_order'),
  ])
  if (error) throw new Error(explain(error))
  if (linesError) throw new Error(explain(linesError))
  if (!session) throw new Error('Sesi opname tidak ditemukan')
  return {
    session: session as OpnameSession,
    lines: (lines ?? []).map(line => ({ ...line, qty_system: Number(line.qty_system), qty_physical: line.qty_physical == null ? null : Number(line.qty_physical) })) as OpnameLine[],
  }
}

/** Buat sesi dari baris tabel SIRUP (file Export to Excel atau pengambilan otomatis). */
export async function createOpnameFromRows(input: { rows: unknown[][]; period: OpnamePeriod; opname_date: string; pic: string | null; source: 'sirup' | 'upload'; source_note?: string | null }) {
  const createdBy = await userLabel()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.opname_date)) throw new Error('Tanggal opname tidak valid')
  const all = opnameTakesAll(input.period)
  const { lines, totalRows } = extractOpnameLines(input.rows, { all })
  if (!lines.length) throw new Error(all ? `Tidak ada baris stok dengan qty di file (dari ${totalRows} baris).` : `Tidak ada baris Hollow Fiber/Dialyzer atau Blood Tubing Set di bincode MDN-PAR-CON (dari ${totalRows} baris file).`)
  return insertSession({ ...input, lines, totalRows, createdBy })
}

type SnapshotLine = Omit<OpnameLine, 'id' | 'session_id' | 'sort_order' | 'qty_physical' | 'penyebab' | 'action_plan' | 'line_status'>
export type SirupSnapshot = { id: number; snapshot_date: string; taken_at: string; total_rows: number; line_count: number }
const SNAPSHOT_HINT = 'Jalankan dulu supabase/migration_v52_sirup_stock_snapshot.sql di Supabase.'

/** Snapshot stok SIRUP terakhir (diambil otomatis pukul 07.00 hari kerja). null bila belum ada. */
export async function getLatestSirupSnapshot(): Promise<SirupSnapshot | null> {
  await requireAuthenticatedUser()
  const { data, error } = await supabaseAdmin.from('sirup_stock_snapshot').select('id, snapshot_date, taken_at, total_rows, lines').order('snapshot_date', { ascending: false }).limit(1).maybeSingle()
  if (error) {
    if (/sirup_stock_snapshot/.test(error.message)) return null
    throw new Error(error.message)
  }
  if (!data) return null
  return { id: Number(data.id), snapshot_date: data.snapshot_date, taken_at: data.taken_at, total_rows: data.total_rows, line_count: Array.isArray(data.lines) ? data.lines.length : 0 }
}

export async function createOpnameFromSnapshot(input: { snapshot_id: number; period: OpnamePeriod; opname_date: string; pic: string | null }) {
  const createdBy = await userLabel()
  const { data, error } = await supabaseAdmin.from('sirup_stock_snapshot').select('snapshot_date, taken_at, total_rows, lines').eq('id', input.snapshot_id).maybeSingle()
  if (error) throw new Error(/sirup_stock_snapshot/.test(error.message) ? SNAPSHOT_HINT : error.message)
  if (!data) throw new Error('Snapshot SIRUP tidak ditemukan')
  let lines = (data.lines ?? []) as SnapshotLine[]
  if (opnameTakesAll(input.period)) {
    // Bulanan: semua baris stok snapshot (tanpa saring kategori/bin), dari sirup_stock_row.
    const { data: rows, error: rowsError } = await supabaseAdmin
      .from('sirup_stock_row')
      .select('bincode, kategori, no_item, nama_item, serial_no, lot_no, expiration_date, qty')
      .eq('snapshot_date', data.snapshot_date)
      .gt('qty', 0)
      .limit(20000)
    if (rowsError) throw new Error(rowsError.message)
    if (!rows?.length) throw new Error('Data stok lengkap snapshot ini sudah tidak ada di server (disimpan 30 hari). Pakai Upload file Export Excel.')
    lines = sortOpnameLines(rows.map(row => ({
      bincode: row.bincode, kategori: row.kategori, no_item: row.no_item, nama_item: row.nama_item, serial_no: row.serial_no,
      lot_no: row.lot_no, expiration_date: row.expiration_date, qty_system: Number(row.qty),
    })), true)
  }
  if (!lines.length) throw new Error('Snapshot SIRUP ini tidak berisi baris opname')
  const taken = new Date(data.taken_at).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'short' })
  return insertSession({ ...input, source: 'sirup', source_note: `Snapshot SIRUP ${taken} (${data.total_rows} baris)`, lines, totalRows: data.total_rows, createdBy })
}

async function insertSession(input: { period: OpnamePeriod; opname_date: string; pic: string | null; source: 'sirup' | 'upload'; source_note?: string | null; lines: SnapshotLine[]; totalRows: number; createdBy: string }) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.opname_date)) throw new Error('Tanggal opname tidak valid')
  const { lines, totalRows, createdBy } = input
  const { data: session, error } = await supabaseAdmin
    .from('stock_opname_session')
    .insert({ period: checkPeriod(input.period), opname_date: input.opname_date, pic: input.pic?.trim() || null, source: input.source, source_note: input.source_note ?? null, created_by: createdBy })
    .select('id')
    .single()
  if (error) throw new Error(explain(error))
  // Kategori HD/NHD dari item_hd_category (migrasi v55); bila tabel belum ada, baris tetap dibuat tanpa kategori.
  const hd = new Map<string, string>()
  const { data: categories, error: categoryError } = await supabaseAdmin.from('item_hd_category').select('no_item, category').limit(10000)
  if (!categoryError) for (const row of categories ?? []) hd.set(String(row.no_item).toUpperCase(), row.category)
  const withCategory = lines.map(line => ({ ...line, hd_category: categoryError ? undefined : hd.get(String(line.no_item ?? '').toUpperCase()) ?? null }))
  // Item tanpa kategori HD/NHD diletakkan paling bawah (urutan lainnya tetap).
  const ordered = categoryError ? withCategory : [...withCategory.filter(line => line.hd_category), ...withCategory.filter(line => !line.hd_category)]
  const rows = ordered.map(({ hd_category, ...line }, index) => ({
    ...line, session_id: session.id, sort_order: index + 1,
    ...(categoryError ? {} : { hd_category }),
  }))
  const { error: lineError } = await supabaseAdmin
    .from('stock_opname_line')
    .insert(rows)
  if (lineError) {
    await supabaseAdmin.from('stock_opname_session').delete().eq('id', session.id)
    throw new Error(explain(lineError))
  }
  return { id: Number(session.id), lineCount: lines.length, totalRows }
}

export type OpnameLineUpdate = Pick<OpnameLine, 'id' | 'qty_physical' | 'penyebab' | 'action_plan' | 'line_status'>

/** Simpan hasil hitung, lalu sesuaikan status sesi dengan progres pengisian. Mengembalikan status terbaru. */
export async function saveOpnameLines(sessionId: number, updates: OpnameLineUpdate[]): Promise<OpnameSession['status'] | null> {
  await requireAuthenticatedUser()
  const now = new Date().toISOString()
  for (const update of updates) {
    if (update.line_status && !LINE_STATUSES.includes(update.line_status)) throw new Error('Status baris tidak valid')
    const qty = update.qty_physical == null || Number.isNaN(Number(update.qty_physical)) ? null : Number(update.qty_physical)
    const { error } = await supabaseAdmin
      .from('stock_opname_line')
      .update({
        qty_physical: qty,
        penyebab: update.penyebab?.trim() || null,
        action_plan: update.action_plan?.trim() || null,
        line_status: update.line_status || null,
        updated_at: now,
      })
      .eq('id', update.id)
      .eq('session_id', sessionId)
    if (error) throw new Error(explain(error))
  }
  await supabaseAdmin.from('stock_opname_session').update({ updated_at: now }).eq('id', sessionId)

  // Status mengikuti progres; sesi yang sudah Diverifikasi tidak diubah. Gagal di sini tidak membatalkan simpanan.
  try {
    const [{ data: session }, { data: lines }] = await Promise.all([
      supabaseAdmin.from('stock_opname_session').select('status').eq('id', sessionId).maybeSingle(),
      supabaseAdmin.from('stock_opname_line').select('qty_physical').eq('session_id', sessionId),
    ])
    if (!session || session.status === 'Diverifikasi') return (session?.status as OpnameSession['status']) ?? null
    const status = statusFromProgress((lines ?? []).filter(line => line.qty_physical != null).length, (lines ?? []).length)
    if (status !== session.status) {
      const { error } = await supabaseAdmin.from('stock_opname_session').update({ status }).eq('id', sessionId)
      if (error) return session.status as OpnameSession['status']
    }
    return status
  } catch {
    return null
  }
}

export async function updateOpnameSession(id: number, patch: { status?: OpnameSession['status']; pic?: string | null; opname_date?: string; notes?: string | null }) {
  await requireAuthenticatedUser()
  if (patch.status && !SESSION_STATUSES.includes(patch.status)) throw new Error('Status sesi tidak valid')
  if (patch.opname_date && !/^\d{4}-\d{2}-\d{2}$/.test(patch.opname_date)) throw new Error('Tanggal opname tidak valid')
  const { error } = await supabaseAdmin.from('stock_opname_session').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', id)
  if (error) throw new Error(explain(error))
}

export async function deleteOpnameSession(id: number) {
  await requireAuthenticatedUser()
  const { data: session } = await supabaseAdmin.from('stock_opname_session').select('signed_pdf_path').eq('id', id).maybeSingle()
  if (session?.signed_pdf_path) await supabaseAdmin.storage.from('pod-documents').remove([session.signed_pdf_path])
  const { error } = await supabaseAdmin.from('stock_opname_session').delete().eq('id', id)
  if (error) throw new Error(explain(error))
}

export async function getOpnameSettings(): Promise<OpnameSettings> {
  await requireAuthenticatedUser()
  const { data, error } = await supabaseAdmin.from('stock_opname_settings').select('signers, default_pic').eq('id', 1).maybeSingle()
  if (error) throw new Error(explain(error))
  return { signers: (data?.signers as OpnameSigner[] | undefined) ?? [], default_pic: data?.default_pic ?? null }
}

export async function saveOpnameSettings(settings: OpnameSettings) {
  await requireAuthenticatedUser()
  const signers = settings.signers.map(s => ({ name: s.name.trim().toUpperCase(), title: s.title.trim().toUpperCase() })).filter(s => s.name).slice(0, 5)
  const { error } = await supabaseAdmin.from('stock_opname_settings').upsert({ id: 1, signers, default_pic: settings.default_pic?.trim() || null, updated_at: new Date().toISOString() })
  if (error) throw new Error(explain(error))
}


// ─── PDF berita acara yang sudah ditandatangani lengkap ──────────────────────
const SIGNED_PDF_BUCKET = 'pod-documents'
const signedPdfFolder = (sessionId: number) => `opname/${sessionId}/`

/**
 * URL upload sekali pakai untuk PDF bertanda tangan. File diunggah langsung dari browser ke storage
 * (tidak lewat server action yang dibatasi ukuran body), lalu dicatat lewat confirmSignedPdf.
 */
export async function createSignedPdfUpload(sessionId: number) {
  await requireAuthenticatedUser()
  const { data: session, error } = await supabaseAdmin.from('stock_opname_session').select('id, period, opname_date').eq('id', sessionId).maybeSingle()
  if (error) throw new Error(explain(error))
  if (!session) throw new Error('Sesi opname tidak ditemukan')
  const path = `${signedPdfFolder(session.id)}BA-Stock-Opname-${session.period}-${session.opname_date}-${Date.now()}.pdf`
  const { data, error: uploadError } = await supabaseAdmin.storage.from(SIGNED_PDF_BUCKET).createSignedUploadUrl(path)
  if (uploadError || !data) throw new Error(uploadError?.message ?? 'Gagal menyiapkan upload')
  return { bucket: SIGNED_PDF_BUCKET, path: data.path, token: data.token }
}

export async function confirmSignedPdf(sessionId: number, path: string) {
  const user = await requireAuthenticatedUser()
  if (!path.startsWith(signedPdfFolder(sessionId)) || !path.endsWith('.pdf') || path.includes('..')) throw new Error('Lokasi file tidak valid')
  const fileName = path.slice(signedPdfFolder(sessionId).length)
  const { data: files, error: listError } = await supabaseAdmin.storage.from(SIGNED_PDF_BUCKET).list(signedPdfFolder(sessionId).slice(0, -1), { search: fileName })
  if (listError) throw new Error(listError.message)
  if (!files?.some(file => file.name === fileName)) throw new Error('File PDF belum terunggah')

  const { data: session, error } = await supabaseAdmin.from('stock_opname_session').select('signed_pdf_path').eq('id', sessionId).maybeSingle()
  if (error) throw new Error(explain(error))
  const { error: updateError } = await supabaseAdmin.from('stock_opname_session').update({
    signed_pdf_path: path, signed_pdf_uploaded_at: new Date().toISOString(), signed_pdf_uploaded_by: user.email ?? null,
  }).eq('id', sessionId)
  if (updateError) throw new Error(explain(updateError))
  // File lama diganti: hapus dari storage.
  if (session?.signed_pdf_path && session.signed_pdf_path !== path) await supabaseAdmin.storage.from(SIGNED_PDF_BUCKET).remove([session.signed_pdf_path])
}

export async function getSignedPdfUrl(sessionId: number) {
  await requireAuthenticatedUser()
  const { data: session, error } = await supabaseAdmin.from('stock_opname_session').select('signed_pdf_path').eq('id', sessionId).maybeSingle()
  if (error) throw new Error(explain(error))
  if (!session?.signed_pdf_path) return null
  const { data, error: urlError } = await supabaseAdmin.storage.from(SIGNED_PDF_BUCKET).createSignedUrl(session.signed_pdf_path, 60 * 60)
  if (urlError) throw new Error(urlError.message)
  return data.signedUrl
}

export async function removeSignedPdf(sessionId: number) {
  await requireAuthenticatedUser()
  const { data: session, error } = await supabaseAdmin.from('stock_opname_session').select('signed_pdf_path').eq('id', sessionId).maybeSingle()
  if (error) throw new Error(explain(error))
  if (!session?.signed_pdf_path) return
  await supabaseAdmin.storage.from(SIGNED_PDF_BUCKET).remove([session.signed_pdf_path])
  const { error: updateError } = await supabaseAdmin.from('stock_opname_session').update({ signed_pdf_path: null, signed_pdf_uploaded_at: null, signed_pdf_uploaded_by: null }).eq('id', sessionId)
  if (updateError) throw new Error(explain(updateError))
}
