import { wibToday } from '@/lib/wib-time'
import { supabaseAdmin as supabase } from '@/lib/supabaseAdmin'
import { NavSyncButton } from '@/components/shared/NavSyncButton'
import ReceivingTable from '@/components/receiving/ReceivingTable'
import ReceivingFilter from '@/components/receiving/ReceivingFilter'
import { Suspense } from 'react'
import { cookies } from 'next/headers'
import { DATA_START_DATE, DATA_START_MONTH, MONTH_COOKIE, nextMonthStart, resolveMonths } from '@/lib/data-period'
import { Printer } from 'lucide-react'

export const dynamic = 'force-dynamic'


async function getReceiving(months: string[]) {
  let query = supabase
    .from('receiving_header')
    .select('*')
    .order('posting_date', { ascending: false })
    .order('ptr_no', { ascending: false })
    .order('transfer_order_no', { ascending: false })

  if (months.length > 0) {
    const conditions = months
      .map((m) => `and(posting_date.gte.${m}-01,posting_date.lt.${nextMonthStart(m)})`)
      .join(',')
    query = query.or(conditions)
  } else {
    // "Semua" = sejak data mulai di-maintain; bulan sebelumnya lewat pilihan bulan Arsip.
    query = query.gte('posting_date', DATA_START_DATE)
  }

  const { data } = await query
  return data ?? []
}

async function getAvailableMonths() {
  const { data } = await supabase
    .from('receiving_header')
    .select('posting_date')
    .order('posting_date', { ascending: true })
    .limit(1)

  const minDate = data?.[0]?.posting_date
  const minDateNormalized = minDate ?? '2020-01'
  const [minYear, minMonth] = minDateNormalized.slice(0, 7).split('-').map(Number)

  const now = new Date()
  const maxYear = now.getFullYear()
  const maxMonth = now.getMonth() + 1

  const months: string[] = []
  for (let y = minYear; y <= maxYear; y++) {
    const startM = y === minYear ? minMonth : 1
    const endM = y === maxYear ? maxMonth : 12
    for (let m = startM; m <= endM; m++) {
      months.push(`${y}-${String(m).padStart(2, '0')}`)
    }
  }

  return months.sort().reverse()
}

async function getReceivingDetails(ptrNos?: string[]) {
  let query = supabase
    .from('receiving_detail')
    .select('id, receiving_header_id, document_no, item_no, description, quantity, location_code')
    .order('document_no', { ascending: true })

  if (ptrNos && ptrNos.length > 0) {
    query = query.in('document_no', ptrNos)
  } else {
    query = query.limit(1000)
  }

  const { data } = await query
  return data ?? []
}

export default async function ReceivingPage({ searchParams }: { searchParams: Promise<{ month?: string | string[] }> }) {
  const sp = await searchParams
  const availableMonths = await getAvailableMonths()
  const currentMonthStr = wibToday().slice(0, 7)
  const defaultMonth = availableMonths.includes(currentMonthStr)
    ? currentMonthStr
    : (availableMonths[0] ?? currentMonthStr)

  // Penerimaan sudah ter-posting = selesai, jadi Receiving tidak punya carry-over.
  const rawMonth = sp.month
  const remembered = (await cookies()).get(MONTH_COOKIE)?.value ?? null
  const months = resolveMonths(rawMonth, defaultMonth, remembered)

  const rows = await getReceiving(months)
  const ptrNos = rows.map((r: any) => String(r.ptr_no ?? '').trim()).filter(Boolean)

  const details = await getReceivingDetails(ptrNos.length > 0 ? ptrNos : undefined)

  // Cetak daftar penerimaan untuk periode yang sedang dipilih ("Semua" = sejak DATA_START_MONTH).
  const sortedMonths = [...months].sort()
  const printFrom = sortedMonths[0] ?? DATA_START_MONTH
  const printTo = sortedMonths.at(-1) ?? currentMonthStr
  const printHref = `/print/receiving?from=${printFrom}&to=${printTo}`

  return (
    <div className="space-y-4">
      <header className="flex items-center justify-between gap-4 flex-wrap pb-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-text">Receiving</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Suspense>
            <ReceivingFilter months={availableMonths} defaultMonth={defaultMonth} activeMonths={rawMonth === undefined ? months : undefined} />
          </Suspense>
          <a
            href={printHref}
            target="_blank"
            rel="noopener"
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-[13px] font-semibold text-slate-700 transition-colors hover:bg-slate-50"
            title="Cetak daftar penerimaan periode ini (A4 landscape)"
          >
            <Printer className="h-4 w-4" aria-hidden="true" />
            Print
          </a>
          <NavSyncButton />
        </div>
      </header>

      <ReceivingTable rows={rows} details={details} />
    </div>
  )
}
