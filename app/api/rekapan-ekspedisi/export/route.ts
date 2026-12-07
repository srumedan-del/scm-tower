import { requireAuthenticatedUser } from '@/lib/requireUser'
import { DATA_START_MONTH, isMonth, monthLabel, nextMonthStart } from '@/lib/data-period'
import { wibToday } from '@/lib/wib-time'
import { buildFreightRecapWorkbook } from '@/lib/freight-recap-excel'
import { getFreightRecap } from '@/app/(app)/rekapan-ekspedisi/actions'

/** Rekapan PQ Ekspedisi (.xlsx); month=YYYY-MM atau "all" (satu sheet per bulan, terbaru di depan). */
export async function GET(request: Request) {
  await requireAuthenticatedUser()
  const current = wibToday().slice(0, 7)
  const param = new URL(request.url).searchParams.get('month')
  const available: string[] = []
  for (let m = DATA_START_MONTH; m <= current; m = nextMonthStart(m).slice(0, 7)) available.unshift(m)
  const months = param === 'all' ? available : [isMonth(param) && available.includes(param) ? param : current]

  const recap = await getFreightRecap()
  if (recap.error) return new Response(`Rekapan gagal dimuat: ${recap.error}`, { status: 500 })
  const buffer = await buildFreightRecapWorkbook(recap.rows, months)
  const filename = `Rekapan PQ Ekspedisi SCM MDN - ${param === 'all' ? 'Semua bulan' : monthLabel(months[0])}.xlsx`
  return new Response(new Uint8Array(buffer), {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      'Cache-Control': 'no-store',
    },
  })
}
