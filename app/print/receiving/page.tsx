import { requireAuthenticatedUser } from '@/lib/requireUser'
import { supabaseAdmin } from '@/lib/supabaseAdmin'
import { wibToday } from '@/lib/wib-time'
import { isMonth, monthLabel, nextMonthStart } from '@/lib/data-period'
import { PrintToolbar } from './PrintToolbar'

export const dynamic = 'force-dynamic'

type Props = { searchParams: Promise<{ from?: string; to?: string; month?: string | string[] }> }

type HeaderRow = {
  id: number
  ptr_no: string | null
  transfer_order_no: string | null
  transfer_from_code: string | null
  transfer_to_code: string | null
  posting_date: string | null
  shipment_date: string | null
  shipping_agent_code: string | null
  transport_mode: string | null
  land_vendor_code: string | null
  sea_vendor_code: string | null
  air_vendor_code: string | null
  container_no: string | null
  ptr_type: string | null
}

/** Standar lead time kirim (Ship Date -> Posting Date), sama dengan tabel Receiving. */
const LEAD_TIME_STANDARD_DAYS = 12

const dmy = (date: string | null) => (date ? date.slice(0, 10).split('-').reverse().join('/') : '-')
const upper = (value: string | null) => (value?.trim() ? value.trim().toUpperCase() : '-')

function leadTimeDays(row: HeaderRow) {
  if (row.ptr_type === 'koreksi' || !row.shipment_date || !row.posting_date) return null
  const ship = new Date(row.shipment_date).getTime()
  const posting = new Date(row.posting_date).getTime()
  if (Number.isNaN(ship) || Number.isNaN(posting)) return null
  return Math.ceil((posting - ship) / 86_400_000)
}

/** Periode: ?from=&to= (toolbar), atau ?month= berulang dari halaman Receiving, atau bulan berjalan. */
function resolvePeriod(params: Awaited<Props['searchParams']>) {
  const current = wibToday().slice(0, 7)
  const months = (Array.isArray(params.month) ? params.month : params.month ? params.month.split(',') : []).filter(isMonth).sort()
  let from = isMonth(params.from) ? params.from : months[0] ?? current
  let to = isMonth(params.to) ? params.to : months.at(-1) ?? from
  if (to < from) [from, to] = [to, from]
  return { from, to }
}

export default async function ReceivingPrintPage({ searchParams }: Props) {
  await requireAuthenticatedUser()
  const { from, to } = resolvePeriod(await searchParams)

  const { data, error } = await supabaseAdmin
    .from('receiving_header')
    .select('id, ptr_no, transfer_order_no, transfer_from_code, transfer_to_code, posting_date, shipment_date, shipping_agent_code, transport_mode, land_vendor_code, sea_vendor_code, air_vendor_code, container_no, ptr_type')
    .gte('posting_date', `${from}-01`)
    .lt('posting_date', nextMonthStart(to))
    .order('posting_date', { ascending: true })
    .order('ptr_no', { ascending: true })
    .limit(3000)
  if (error) throw new Error(error.message)
  const rows = (data ?? []) as HeaderRow[]

  // Total qty per PTR dari detail penerimaan.
  const ptrNos = rows.map(row => String(row.ptr_no ?? '').trim()).filter(Boolean)
  const qtyByPtr = new Map<string, number>()
  for (let index = 0; index < ptrNos.length; index += 300) {
    const { data: details, error: detailError } = await supabaseAdmin
      .from('receiving_detail')
      .select('document_no, quantity')
      .in('document_no', ptrNos.slice(index, index + 300))
    if (detailError) throw new Error(detailError.message)
    for (const detail of details ?? []) {
      const key = String(detail.document_no ?? '').trim().toUpperCase()
      qtyByPtr.set(key, (qtyByPtr.get(key) ?? 0) + Number(detail.quantity ?? 0))
    }
  }

  const shipments = rows.filter(row => row.ptr_type !== 'koreksi')
  const leadTimes = shipments.map(leadTimeDays).filter((days): days is number => days != null)
  const avgLeadTime = leadTimes.length ? leadTimes.reduce((sum, days) => sum + days, 0) / leadTimes.length : null
  const overStandard = leadTimes.filter(days => days > LEAD_TIME_STANDARD_DAYS).length
  const containers = new Set(shipments.map(row => row.container_no?.trim().toUpperCase()).filter(Boolean))
  const withoutContainer = shipments.filter(row => !row.container_no?.trim()).length
  const totalQty = rows.reduce((sum, row) => sum + (qtyByPtr.get(String(row.ptr_no ?? '').trim().toUpperCase()) ?? 0), 0)

  const periodLabel = from === to ? monthLabel(from) : `${monthLabel(from)} – ${monthLabel(to)}`
  const printedAt = new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })

  return (
    <div className="rc-print">
      <PrintToolbar from={from} to={to} />

      <section className="sheet">
        <header className="head">
          <div>
            <h1>Daftar Penerimaan Barang (Inbound)</h1>
            <p className="sub">PT Sinar Roda Utama · Medan</p>
          </div>
          <table className="meta">
            <tbody>
              <tr><td>Periode</td><td>: <strong>{periodLabel}</strong> (posting date)</td></tr>
              <tr><td>Dicetak</td><td>: {printedAt} WIB</td></tr>
            </tbody>
          </table>
        </header>

        {rows.length === 0 ? (
          <p className="empty">Tidak ada penerimaan pada periode ini.</p>
        ) : (
          <>
            <table className="summary">
              <tbody>
                <tr>
                  <td><span>PTR</span><strong>{rows.length.toLocaleString('id-ID')}</strong></td>
                  <td><span>Container</span><strong>{containers.size.toLocaleString('id-ID')}</strong></td>
                  <td><span>Total qty</span><strong>{totalQty.toLocaleString('id-ID')}</strong></td>
                  <td><span>Rata-rata lead time</span><strong>{avgLeadTime == null ? '-' : `${avgLeadTime.toLocaleString('id-ID', { maximumFractionDigits: 1 })} hari`}</strong></td>
                  <td><span>Di atas {LEAD_TIME_STANDARD_DAYS} hari</span><strong>{overStandard.toLocaleString('id-ID')}</strong></td>
                </tr>
              </tbody>
            </table>

            <table className="ptr-list">
              {/* Lebar kolom tetap agar tabel pas di A4 landscape (273 mm). */}
              <colgroup>
                <col style={{ width: '3%' }} />
                <col style={{ width: '8%' }} />
                <col style={{ width: '12%' }} />
                <col style={{ width: '11%' }} />
                <col style={{ width: '15%' }} />
                <col style={{ width: '20%' }} />
                <col style={{ width: '11%' }} />
                <col style={{ width: '8%' }} />
                <col style={{ width: '4%' }} />
                <col style={{ width: '8%' }} />
              </colgroup>
              <thead>
                <tr>
                  <th className="c">No</th>
                  <th>Posting</th>
                  <th>PTR No</th>
                  <th>Transfer Order</th>
                  <th>Rute</th>
                  <th>Moda · Vendor</th>
                  <th>No. Container</th>
                  <th>Ship Date</th>
                  <th className="r">LT</th>
                  <th className="r">Qty</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row, index) => {
                  const lt = leadTimeDays(row)
                  const correction = row.ptr_type === 'koreksi'
                  const vendor = row.sea_vendor_code || row.land_vendor_code || row.air_vendor_code || row.shipping_agent_code
                  const qty = qtyByPtr.get(String(row.ptr_no ?? '').trim().toUpperCase())
                  return (
                    <tr key={row.id} className={lt != null && lt > LEAD_TIME_STANDARD_DAYS ? 'late' : undefined}>
                      <td className="c">{index + 1}</td>
                      <td className="nw">{dmy(row.posting_date)}</td>
                      <td className="mono">{upper(row.ptr_no)}{correction ? <span className="tag">Koreksi</span> : null}</td>
                      <td className="mono">{upper(row.transfer_order_no)}</td>
                      <td>{upper(row.transfer_from_code)} → {upper(row.transfer_to_code)}</td>
                      <td>{[row.transport_mode, vendor?.toUpperCase()].filter(Boolean).join(' · ') || '-'}</td>
                      <td className="mono">{correction ? '-' : upper(row.container_no)}</td>
                      <td className="nw">{dmy(row.shipment_date)}</td>
                      <td className="r">{lt ?? '-'}</td>
                      <td className="r">{qty == null ? '-' : qty.toLocaleString('id-ID')}</td>
                    </tr>
                  )
                })}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={9} className="r"><strong>Total {rows.length} PTR</strong></td>
                  <td className="r"><strong>{totalQty.toLocaleString('id-ID')}</strong></td>
                </tr>
              </tfoot>
            </table>

            <p className="note">
              LT = lead time dalam hari, dari Ship Date sampai Posting Date; standar {LEAD_TIME_STANDARD_DAYS} hari (baris tebal = di atas standar).
              PTR koreksi tidak dihitung di lead time dan container.
              {withoutContainer > 0 ? ` ${withoutContainer} PTR belum ada nomor container.` : ''}
            </p>
          </>
        )}

        <div className="sign">
          <div><p>Dibuat oleh,</p><div className="line" /><p>Admin Gudang</p></div>
          <div><p>Diperiksa oleh,</p><div className="line" /><p>&nbsp;</p></div>
        </div>
      </section>

      <style>{`
        @page { size: A4 landscape; margin: 12mm; }
        body { background: #f1f1f1; }
        .rc-print { font-family: Arial, Helvetica, sans-serif; color: #111; font-size: 8.5pt; padding: 16px; }
        .rc-print .toolbar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 0 auto 12px; max-width: 273mm; }
        .rc-print .toolbar label { display: flex; gap: 6px; align-items: center; font-size: 10pt; }
        .rc-print .toolbar input, .rc-print .toolbar button { font: inherit; font-size: 10pt; padding: 6px 10px; border-radius: 8px; border: 1px solid #999; background: #fff; }
        .rc-print .toolbar button { cursor: pointer; }
        .rc-print .sheet { background: #fff; max-width: 273mm; margin: 0 auto 16px; padding: 10mm; box-shadow: 0 1px 4px rgba(0,0,0,.15); }
        .rc-print .head { display: flex; justify-content: space-between; gap: 16px; border-bottom: 2px solid #111; padding-bottom: 8px; margin-bottom: 8px; }
        .rc-print h1 { font-size: 14pt; margin: 0; }
        .rc-print .sub { margin: 2px 0 0; color: #555; font-size: 9pt; }
        .rc-print .meta { font-size: 9pt; }
        .rc-print .meta td { padding: 1px 4px; vertical-align: top; }
        .rc-print .summary { width: 100%; border-collapse: collapse; margin-bottom: 8px; }
        .rc-print .summary td { border: 1px solid #999; padding: 4px 6px; width: 20%; }
        .rc-print .summary span { display: block; color: #555; font-size: 7.5pt; }
        .rc-print .summary strong { font-size: 10.5pt; }
        .rc-print .ptr-list { width: 100%; border-collapse: collapse; table-layout: fixed; }
        .rc-print .ptr-list th, .rc-print .ptr-list td { border: 1px solid #555; padding: 3px 4px; vertical-align: top; font-size: 8.5pt; overflow-wrap: anywhere; }
        .rc-print .ptr-list th { background: #e9e9e9; text-align: left; font-size: 8.5pt; }
        .rc-print .ptr-list thead { display: table-header-group; }
        .rc-print .ptr-list tr { page-break-inside: avoid; }
        .rc-print .ptr-list tr.late td { font-weight: bold; }
        .rc-print .c { text-align: center; }
        .rc-print .r { text-align: right; white-space: nowrap; }
        .rc-print .nw { white-space: nowrap; }
        .rc-print .ptr-list td.mono { font-family: 'Courier New', monospace; font-size: 8pt; white-space: nowrap; overflow-wrap: normal; letter-spacing: -0.2px; }
        .rc-print .tag { display: table; margin-top: 1px; font-family: Arial, sans-serif; font-size: 7pt; border: 1px solid #555; padding: 0 2px; }
        .rc-print .note { margin: 6px 0 0; color: #444; font-size: 7.5pt; }
        .rc-print .empty { padding: 24px 0; text-align: center; color: #666; }
        .rc-print .sign { display: flex; justify-content: space-between; margin-top: 22px; page-break-inside: avoid; }
        .rc-print .sign > div { width: 45%; text-align: center; font-size: 9pt; }
        .rc-print .sign .line { height: 44px; border-bottom: 1px solid #111; margin: 4px 24px; }
        @media print {
          body { background: #fff; }
          .rc-print { padding: 0; }
          .rc-print .toolbar { display: none; }
          .rc-print .sheet { box-shadow: none; margin: 0; padding: 0; max-width: none; }
        }
      `}</style>
    </div>
  )
}
