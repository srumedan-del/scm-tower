import type { Metadata } from 'next'
import { getFundRequestForPrint, type FundRequestRow } from '@/app/(app)/pengajuan-dana/actions'
import { terbilangRupiah } from '@/lib/terbilang'
import { PrintToolbar } from './PrintToolbar'

export const dynamic = 'force-dynamic'

type Props = { params: Promise<{ id: string }> }

const rupiah = (value: number) => Math.round(value).toLocaleString('id-ID')
const longDate = (date: string) =>
  new Date(`${date}T00:00:00+07:00`).toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Jakarta' })

const LINES: { key: keyof FundRequestRow; label: string; who: 'driver' | 'helper' }[] = [
  { key: 'bbm_amount', label: 'BBM', who: 'driver' },
  { key: 'toll_amount', label: 'Tol', who: 'driver' },
  { key: 'meal_driver_amount', label: 'Uang makan driver', who: 'driver' },
  { key: 'meal_helper_amount', label: 'Uang makan helper', who: 'helper' },
  { key: 'hotel_amount', label: 'Hotel', who: 'driver' },
  { key: 'parking_amount', label: 'Parkir', who: 'driver' },
  { key: 'tkbm_amount', label: 'TKBM / bongkar muat', who: 'driver' },
  { key: 'other_amount', label: 'Lain-lain', who: 'driver' },
]

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params
  const row = await getFundRequestForPrint(Number(id)).catch(() => null)
  return { title: row ? `Pengajuan Dana ${row.request_no} ${row.trip_no}` : 'Pengajuan Dana' }
}

function BankForm({ row }: { row: FundRequestRow }) {
  const purpose = [`Uang jalan pengiriman ${row.trip_no}`, row.dk_lk, row.destinations, row.vehicle_no].filter(Boolean).join(' · ')
  const transfer = row.payment_method === 'Transfer'
  return (
    <section className="form">
      <h2>FORM PENGAJUAN PENGELUARAN BANK</h2>
      <div className="body">
        <div className="date">Tanggal : <span className="fill w-44">{longDate(row.request_date)}</span></div>
        <div className="r"><span className="lab">Kepada Cust Supplier</span><span>: PT. Sinar Roda Utama - Medan</span></div>
        <div className="r"><span className="lab">Keperluan</span><span className="colon">:</span><span className="fill grow">{purpose}</span></div>
        <div className="r"><span className="lab">Jumlah &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;Rp</span><span className="colon">:</span><span className="fill w-44 amount">{rupiah(row.total_amount)}</span></div>
        <div className="r"><span className="lab" /><span className="colon" /><span className="fill grow terbilang">{terbilangRupiah(row.total_amount)}</span></div>
        <div className="r pay">
          <span className="lab">Pembayaran</span>
          <span className="opt"><i className={`box ${transfer ? 'on' : ''}`} /> Transfer</span>
          <span className="bankfields">
            <span className="b"><span>Bank</span><span>:</span><span className="fill grow">{transfer ? row.bank_name : ''}</span></span>
            <span className="b"><span>Nama</span><span>:</span><span className="fill grow">{transfer ? row.bank_account_holder : ''}</span></span>
            <span className="b"><span>No.Rek</span><span>:</span><span className="fill grow">{transfer ? row.bank_account_no : ''}</span></span>
          </span>
        </div>
        <div className="r"><span className="lab" /><span className="opt"><i className={`box ${!transfer ? 'on' : ''}`} /> Tunai</span></div>
        <div className="r"><span className="lab">Keterangan No. PA</span><span className="colon">:</span><span className="fill grow" /></div>
        <div className="sign">
          <div><div>Diajukan,</div><div className="space" /><div className="line" /></div>
          <div><div>Diperiksa,</div><div className="space" /><div className="line" /><div className="nm">Erwin Sapta</div></div>
          <div><div>Disetujui,</div><div className="space" /><div className="line" /><div className="nm">BOM</div></div>
          <div><div>Kasir,</div><div className="space" /><div className="line" /></div>
        </div>
      </div>
    </section>
  )
}

function Receipt({ row }: { row: FundRequestRow }) {
  const lines = LINES.filter(line => Number(row[line.key]) > 0).map(line => ({
    label: line.key === 'other_amount' && row.other_notes ? `Lain-lain (${row.other_notes})` : line.label,
    amount: Number(row[line.key]),
  }))
  const padded = [...lines, ...Array.from({ length: Math.max(0, 8 - lines.length) }, () => null)]
  return (
    <section className="receipt">
      <h3>Tanda Terima Uang Medan</h3>
      <p className="sub">Telah Terima Uang Berupa: <span className="ref">{row.request_no} · {row.trip_no}</span></p>
      <table>
        <colgroup><col className="c-date" /><col className="c-name" /><col className="c-desc" /><col className="c-amt" /><col className="c-ttd" /></colgroup>
        <thead><tr><th>Tanggal</th><th>Nama</th><th>Keterangan</th><th>Nominal</th><th>TTD</th></tr></thead>
        <tbody>
          {padded.map((line, i) => (
            <tr key={i}>
              <td>{i === 0 ? longDate(row.request_date) : ''}</td>
              <td>{i === 0 ? row.driver_name ?? '' : ''}</td>
              <td>{line?.label ?? ''}</td>
              <td className="num">{line ? rupiah(line.amount) : ''}</td>
              <td />
            </tr>
          ))}
          <tr className="total"><td colSpan={3}>Total</td><td className="num">{rupiah(row.total_amount)}</td><td /></tr>
        </tbody>
      </table>
      <div className="foot">
        <div>Medan, {longDate(row.request_date)}<br />Diserahkan Oleh :<div className="sp" />...............................</div>
        <div className="right"><br />Diterima Oleh :<div className="sp" />{row.driver_name ? <span className="nm">{row.driver_name}</span> : '...............................'}</div>
      </div>
    </section>
  )
}

export default async function FundRequestPrintPage({ params }: Props) {
  const { id } = await params
  const row = await getFundRequestForPrint(Number(id))
  if (!row) return <p style={{ padding: 24 }}>Pengajuan tidak ditemukan.</p>

  return (
    <div className="pd-print">
      <PrintToolbar />
      <div className="sheet">
        <BankForm row={row} />
        <Receipt row={row} />
      </div>
      <style>{`
        .pd-print { font-family: Arial, Helvetica, sans-serif; color: #111; background: #e5e7eb; padding: 12px; }
        .pd-print .toolbar { position: sticky; top: 0; display: flex; gap: 8px; padding: 8px; margin-bottom: 8px; background: #fff; border-radius: 8px; }
        .pd-print .toolbar button { padding: 6px 14px; border: 1px solid #94a3b8; border-radius: 6px; background: #f8fafc; cursor: pointer; font-size: 13px; }
        .pd-print .sheet { width: 190mm; min-height: 270mm; margin: 0 auto 12px; padding: 4mm; background: #fff; box-sizing: border-box; }
        .pd-print .form { border: 1.5px solid #111; margin-bottom: 7mm; break-inside: avoid; }
        .pd-print .form h2 { margin: 0; padding: 3.5mm 0; font-size: 11.5pt; text-align: center; border-bottom: 1px solid #111; }
        .pd-print .form .body { padding: 4mm 8mm 4mm; font-size: 9.5pt; }
        .pd-print .date { text-align: right; margin-bottom: 2mm; }
        .pd-print .r { display: flex; align-items: flex-end; gap: 2mm; margin-top: 2.6mm; min-height: 5mm; }
        .pd-print .lab { width: 38mm; flex: none; }
        .pd-print .colon { width: 2mm; flex: none; }
        .pd-print .fill { border-bottom: 1px solid #111; padding: 0 1mm 0.5mm; min-height: 4.5mm; display: inline-block; }
        .pd-print .grow { flex: 1; }
        .pd-print .w-44 { width: 44mm; }
        .pd-print .amount { font-weight: 700; }
        .pd-print .terbilang { font-style: italic; }
        .pd-print .detail { font-size: 8pt; color: #333; margin-top: 1.2mm; }
        .pd-print .pay { align-items: flex-start; }
        .pd-print .opt { width: 22mm; flex: none; display: inline-flex; align-items: center; gap: 2mm; }
        .pd-print .box { display: inline-block; width: 4mm; height: 4mm; border: 1.3px solid #111; position: relative; }
        .pd-print .box.on::after { content: '✓'; position: absolute; left: 0.4mm; top: -1.4mm; font-size: 11pt; font-style: normal; font-weight: 700; }
        .pd-print .bankfields { flex: 1; display: flex; flex-direction: column; gap: 2mm; }
        .pd-print .bankfields .b { display: flex; gap: 2mm; align-items: flex-end; }
        .pd-print .bankfields .b > span:first-child { width: 14mm; }
        .pd-print .sign { display: flex; justify-content: space-between; margin-top: 5mm; text-align: center; font-size: 9.5pt; }
        .pd-print .sign > div { width: 38mm; }
        .pd-print .sign .space { height: 12mm; }
        .pd-print .sign .line { border-bottom: 1px solid #111; }
        .pd-print .sign .nm { margin-top: 0.8mm; }
        .pd-print .receipt { break-inside: avoid; font-size: 8.5pt; width: 100%; box-sizing: border-box; overflow: hidden; }
        .pd-print .receipt h3 { margin: 0 0 2mm; font-size: 10.5pt; }
        .pd-print .receipt .sub { margin: 0 0 1mm; }
        .pd-print .receipt .ref { float: right; font-size: 8pt; color: #444; }
        .pd-print .receipt table { width: 100%; table-layout: fixed; border-collapse: collapse; border: 1px solid #111; }
        .pd-print .receipt col.c-date { width: 22%; }
        .pd-print .receipt col.c-name { width: 22%; }
        .pd-print .receipt col.c-desc { width: 28%; }
        .pd-print .receipt col.c-amt { width: 14%; }
        .pd-print .receipt col.c-ttd { width: 14%; }
        .pd-print .receipt table, .pd-print .receipt th, .pd-print .receipt td { font-size: 8.5pt; line-height: 1.25; }
        .pd-print .receipt th, .pd-print .receipt td { border: 1px solid #111; padding: 1mm 1.5mm; height: 6mm; overflow-wrap: anywhere; box-sizing: border-box; }
        .pd-print .receipt th { text-align: center; }
        .pd-print .receipt td.num { text-align: right; font-variant-numeric: tabular-nums; }
        .pd-print .receipt tr.total td { font-weight: 700; }
        .pd-print .receipt .foot { display: flex; justify-content: space-between; margin-top: 3mm; }
        .pd-print .receipt .foot .right { text-align: left; width: 60mm; }
        .pd-print .receipt .sp { height: 13mm; }
        .pd-print .receipt .nm { text-decoration: underline; }
        @page { size: A4 portrait; margin: 10mm; }
        @media print {
          .pd-print { background: #fff; padding: 0; }
          html, body { margin: 0 !important; padding: 0 !important; background: #fff !important; min-height: 0 !important; }
          .pd-print .toolbar { display: none; }
          .pd-print .sheet { break-after: avoid; }
          .pd-print .sheet { margin: 0; padding: 0; width: auto; min-height: 0; }
        }
      `}</style>
    </div>
  )
}
