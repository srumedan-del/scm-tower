import { DATA_START_MONTH, nextMonthStart } from '@/lib/data-period'
import { wibToday } from '@/lib/wib-time'
import { getFreightRecap } from './actions'
import RecapClient from './RecapClient'

export const dynamic = 'force-dynamic'

export default async function FreightRecapPage({ searchParams }: { searchParams: Promise<{ month?: string | string[] }> }) {
  const { month } = await searchParams
  const current = wibToday().slice(0, 7)
  const months: string[] = []
  for (let m = DATA_START_MONTH; m <= current; m = nextMonthStart(m).slice(0, 7)) months.unshift(m)
  const selected = typeof month === 'string' && (month === 'all' || months.includes(month)) ? month : current
  return <RecapClient recap={await getFreightRecap()} months={months} month={selected} />
}
