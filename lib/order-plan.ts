/** Kalender kerja dan perhitungan rencana pesan bulanan (Forecast). */

/** Hari non-kerja selain Sabtu/Minggu (akhir tahun 2026: aktif lagi 4 Jan, 6 Jan libur). */
const NON_WORKING = new Set(['2026-12-25', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-06'])

function isWorkingDay(date: Date) {
  const day = date.getUTCDay()
  return day !== 0 && day !== 6 && !NON_WORKING.has(date.toISOString().slice(0, 10))
}

export function workingDaysBetween(start: string, endExclusive: string) {
  let count = 0
  for (let d = new Date(`${start}T00:00:00Z`); d.toISOString().slice(0, 10) < endExclusive; d.setUTCDate(d.getUTCDate() + 1)) {
    if (isWorkingDay(d)) count++
  }
  return count
}

/** Tanggal setelah menambah n hari kerja (n boleh negatif). */
export function addWorkingDays(start: string, n: number) {
  const d = new Date(`${start}T00:00:00Z`)
  const step = n >= 0 ? 1 : -1
  let left = Math.abs(Math.round(n))
  while (left > 0) {
    d.setUTCDate(d.getUTCDate() + step)
    if (isWorkingDay(d)) left--
  }
  return d.toISOString().slice(0, 10)
}

/** Awal bulan ke-n setelah bulan `today` (n = 1: bulan depan), format YYYY-MM-DD. */
export function monthStart(today: string, n: number) {
  const [year, month] = today.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1 + n, 1)).toISOString().slice(0, 10)
}

export type PlanInput = {
  /** Rata-rata pemakaian per bulan (3 bulan penuh terakhir). */
  avg3: number
  stock: number
  intransit: number
  /** Kiriman masuk: terbesar dari intransit atau gap permintaan. */
  incoming: number
  /** Isi karton besar dari master SKU. */
  box: number | null
}

export type PlanContext = {
  today: string
  /** Tanggal 1 bulan yang direncanakan. */
  month: string
  /** Jumlah hari kerja periode rata-rata pemakaian. */
  salesWorkingDays: number
  leadTime: number
  safetyDays: number
}

export type PlanResult = {
  need: number
  buffer: number
  opening: number
  qty: number
  cartons: number | null
  /** Isi karton lebih besar dari kebutuhan sebulan: tidak dibulatkan, perlu dicek. */
  boxUnchecked: boolean
  order_by: string
  urgent: boolean
  runsOutBefore: boolean
}

/**
 * Kebutuhan bulan = pemakaian harian × hari kerja bulan itu.
 * Buffer = pemakaian harian × (lead time + safety): stok yang harus tersisa di akhir bulan.
 * Stok awal bulan = (stok + kiriman masuk) − pemakaian sampai tanggal 1, minimal 0.
 * Qty = kebutuhan + buffer − stok awal, dibulatkan ke atas per karton.
 */
export function planItem(item: PlanInput, ctx: PlanContext): PlanResult {
  const daily = (item.avg3 * 3) / Math.max(1, ctx.salesWorkingDays)
  const next = monthStart(ctx.month, 1)
  const daysBefore = workingDaysBetween(ctx.today, ctx.month)
  const position = item.stock + item.incoming
  const need = Math.round(daily * workingDaysBetween(ctx.month, next))
  const buffer = Math.round(daily * (ctx.leadTime + ctx.safetyDays))
  const opening = Math.max(0, Math.round(position - daily * daysBefore))
  const raw = Math.max(0, need + buffer - opening)
  const box = item.box && item.box > 1 ? item.box : null
  const boxUnchecked = box != null && box > Math.max(1, need)
  const qty = box && !boxUnchecked ? Math.ceil(raw / box) * box : raw
  const slack = daily > 0 ? Math.floor(position / daily - ctx.leadTime - ctx.safetyDays) : 0
  const order_by = addWorkingDays(ctx.today, Math.max(0, slack))
  return {
    need,
    buffer,
    opening,
    qty,
    cartons: box && !boxUnchecked && qty > 0 ? qty / box : null,
    boxUnchecked: boxUnchecked && qty > 0,
    order_by,
    urgent: qty > 0 && slack <= 0,
    runsOutBefore: daily > 0 && (item.stock + item.intransit) / daily < daysBefore,
  }
}
