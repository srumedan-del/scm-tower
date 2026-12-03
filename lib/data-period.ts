/**
 * Periode data yang dikelola di SCM Tower.
 *
 * Data sebelum November 2026 belum di-maintain (keputusan owner), jadi:
 * - pekerjaan yang belum selesai (carry-over) hanya diambil mulai DATA_START_DATE;
 * - pilihan "Semua" di filter bulan berarti DATA_START_MONTH sampai sekarang;
 * - bulan sebelum DATA_START_MONTH tetap bisa dipilih, tetapi ditandai "Arsip".
 * Ubah konstanta ini bila data lama sudah dirapikan.
 */
export const DATA_START_MONTH = '2026-11'
export const DATA_START_DATE = `${DATA_START_MONTH}-01`

/** Nama cookie sesi yang menyimpan pilihan bulan terakhir lintas halaman. */
export const MONTH_COOKIE = 'scm_month'

const MONTH_RE = /^\d{4}-\d{2}$/

export function isMonth(value: unknown): value is string {
  return typeof value === 'string' && MONTH_RE.test(value)
}

export function nextMonthStart(month: string) {
  const [y, m] = month.split('-').map(Number)
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`
}

export function previousMonth(month: string) {
  const [y, m] = month.split('-').map(Number)
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`
}

export function isArchiveMonth(month: string) {
  return month < DATA_START_MONTH
}

/**
 * Pilihan bulan: "YYYY-MM", rentang "YYYY-MM~YYYY-MM", atau "all" (= sejak DATA_START_MONTH).
 * Mengembalikan rentang tanggal dokumen [from, to); to null berarti tanpa batas atas.
 */
export function monthSelectionRange(selection?: string | null): { from: string; to: string | null } | null {
  if (!selection) return null
  if (selection === 'all') return { from: DATA_START_DATE, to: null }
  const [start, end] = selection.split('~')
  if (isMonth(start) && isMonth(end ?? start)) {
    const last = (end ?? start) < start ? start : (end ?? start)
    return { from: `${start}-01`, to: nextMonthStart(last) }
  }
  return null
}

/**
 * Rentang carry-over untuk pilihan bulan: dokumen sejak DATA_START_DATE sampai sebelum awal pilihan.
 * null bila pilihan sudah mulai di/sebelum DATA_START_DATE (bulan arsip atau November 2026).
 */
export function carryOverRange(selection?: string | null): { from: string; to: string } | null {
  const range = monthSelectionRange(selection)
  if (!range || range.from <= DATA_START_DATE) return null
  return { from: DATA_START_DATE, to: range.from }
}

export function monthLabel(month: string, style: 'long' | 'short' = 'long') {
  const [year, mon] = month.split('-').map(Number)
  return new Date(year, mon - 1, 1).toLocaleDateString('id-ID', { month: style, year: 'numeric' })
}

/** Label tombol/filter untuk pilihan bulan (termasuk rentang dan "all"). */
export function monthSelectionLabel(selection: string) {
  if (selection === 'all') return `Semua (sejak ${monthLabel(DATA_START_MONTH, 'short')})`
  const [start, end] = selection.split('~')
  if (end && end !== start && isMonth(start) && isMonth(end)) return `${monthLabel(start, 'short')} – ${monthLabel(end, 'short')}`
  return isMonth(start) ? monthLabel(start) : selection
}

/** Label badge carry-over dari tanggal dokumen, mis. "Carry-over Nov". */
export function carryOverLabel(documentDate?: string | null) {
  const month = String(documentDate ?? '').slice(0, 7)
  if (!isMonth(month)) return 'Carry-over'
  const [year, mon] = month.split('-').map(Number)
  return `Carry-over ${new Date(year, mon - 1, 1).toLocaleDateString('id-ID', { month: 'short' })}`
}

/** Apakah dokumen termasuk carry-over untuk pilihan bulan (dibuat sebelum awal pilihan, sejak DATA_START_DATE). */
export function isCarryOver(documentDate: string | null | undefined, selection?: string | null) {
  const range = carryOverRange(selection)
  const date = String(documentDate ?? '').slice(0, 10)
  return Boolean(range && date && date >= range.from && date < range.to)
}

/** Pilihan bulan yang valid: "all", "YYYY-MM", atau "YYYY-MM~YYYY-MM". */
export function isMonthSelection(value: unknown): value is string {
  return typeof value === 'string' && monthSelectionRange(value) !== null
}

/** Baca pilihan bulan dari cookie sesi (hanya di browser). */
export function readMonthCookie(): string | null {
  if (typeof document === 'undefined') return null
  const match = document.cookie.split('; ').find(part => part.startsWith(`${MONTH_COOKIE}=`))
  const value = match ? decodeURIComponent(match.slice(MONTH_COOKIE.length + 1)) : null
  return isMonthSelection(value) ? value : null
}

/** Simpan pilihan bulan sebagai cookie sesi (hilang saat browser ditutup); bulan berjalan menghapusnya. */
export function writeMonthCookie(selection: string | null, defaultMonth?: string) {
  if (typeof document === 'undefined') return
  if (!selection || selection === defaultMonth || !isMonthSelection(selection)) {
    document.cookie = `${MONTH_COOKIE}=; path=/; max-age=0; samesite=lax`
  } else {
    document.cookie = `${MONTH_COOKIE}=${encodeURIComponent(selection)}; path=/; samesite=lax`
  }
}

/**
 * Bulan untuk halaman server dengan ?month= (bisa berulang): URL, lalu cookie pilihan terakhir, lalu bulan berjalan.
 * Mengembalikan [] untuk "Semua" (= sejak DATA_START_MONTH).
 */
export function resolveMonths(rawMonth: string | string[] | undefined, defaultMonth: string, remembered?: string | null) {
  if (rawMonth === 'all') return []
  if (typeof rawMonth === 'string') return rawMonth.split(',').filter(isMonth)
  if (Array.isArray(rawMonth)) return rawMonth.filter(isMonth)
  if (remembered === 'all') return []
  const range = remembered ? remembered.split('~').filter(isMonth) : []
  if (range.length === 2 && range[0] < range[1]) {
    const out: string[] = []
    for (let m = range[0]; m <= range[1] && out.length < 24; m = nextMonthStart(m).slice(0, 7)) out.push(m)
    return out
  }
  return range.length ? [range[0]] : [defaultMonth]
}
