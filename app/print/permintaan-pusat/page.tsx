import { requireAuthenticatedUser } from '@/lib/requireUser'
import { supabaseAdmin } from '@/lib/supabaseAdmin'
import { PrintButtons } from './PrintButtons'

export const dynamic = 'force-dynamic'

type Props = { searchParams: Promise<{ id?: string }> }

const MONTHS = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember']
const longDate = (date: string) => `${Number(date.slice(8, 10))} ${MONTHS[Number(date.slice(5, 7)) - 1]} ${date.slice(0, 4)}`
const num = (n: number | null) => (n == null ? '-' : Number(n).toLocaleString('id-ID', { maximumFractionDigits: 1 }))
const level = (stock: number | null, avg: number | null) => (avg && avg > 0 && stock != null ? (stock / avg).toFixed(1) : '-')

/** Form PO Permintaan Barang (F-SRU-SCMP-18), A4 landscape. Nilai AVG/stok = snapshot saat disimpan. */
export default async function StockRequestPrintPage({ searchParams }: Props) {
  await requireAuthenticatedUser()
  const id = Number((await searchParams).id)
  const { data: header, error } = Number.isFinite(id) && id > 0
    ? await supabaseAdmin.from('stock_request').select('*').eq('id', id).maybeSingle()
    : { data: null, error: null }
  if (error) throw new Error(error.message)
  const { data: lines, error: lineError } = header
    ? await supabaseAdmin.from('stock_request_line').select('*').eq('request_id', id).order('line_no').order('id')
    : { data: [], error: null }
  if (lineError) throw new Error(lineError.message)

  return (
    <div className="sr-print">
      <PrintButtons />
      <section className="sheet">
        {!header ? <p className="empty">Permintaan tidak ditemukan.</p> : (
          <>
            <header className="head">
              <div>
                <p className="company">PT. SINAR RODA UTAMA</p>
                <h1>FORM PO PERMINTAAN BARANG</h1>
              </div>
              <p className="code">F-SRU-SCMP-18</p>
            </header>
            <table className="meta">
              <tbody>
                <tr><td>No. Order</td><td>: <strong>{header.order_no}</strong></td><td>Cabang</td><td>: {header.cabang}</td></tr>
                <tr><td>Tanggal</td><td>: {longDate(header.order_date)}</td><td>Divisi</td><td>: {header.divisi}</td></tr>
                <tr><td>Periode</td><td>: {header.periode ?? '-'}</td><td /><td /></tr>
              </tbody>
            </table>
            <table className="lines">
              <colgroup>
                <col style={{ width: '4%' }} /><col style={{ width: '14%' }} /><col style={{ width: '25%' }} /><col style={{ width: '6%' }} />
                <col style={{ width: '7%' }} /><col style={{ width: '7%' }} /><col style={{ width: '8%' }} /><col style={{ width: '6%' }} />
                <col style={{ width: '7%' }} /><col style={{ width: '6%' }} /><col style={{ width: '10%' }} />
              </colgroup>
              <thead>
                <tr>
                  <th>No</th><th>Kode Item</th><th>Nama Item</th><th>Satuan</th><th className="r">AVG 3 Bln</th><th className="r">Intransit</th>
                  <th className="r">Stock SRU Medan</th><th className="r">Level Stock</th><th className="r">Qty PO</th><th className="r">Level To Be</th><th>Keterangan</th>
                </tr>
              </thead>
              <tbody>
                {(lines ?? []).map((line: any, index: number) => {
                  const avg = line.avg3_snapshot == null ? null : Number(line.avg3_snapshot)
                  const stock = line.stock_snapshot == null ? null : Number(line.stock_snapshot)
                  const transit = Number(line.intransit_snapshot ?? 0)
                  return (
                    <tr key={line.id}>
                      <td className="c">{index + 1}</td>
                      <td className="mono">{line.sku_code}</td>
                      <td>{line.item_name ?? '-'}</td>
                      <td className="c">{line.uom ?? '-'}</td>
                      <td className="r">{num(avg)}</td>
                      <td className="r">{line.intransit_snapshot == null ? '-' : num(transit)}</td>
                      <td className="r">{num(stock)}</td>
                      <td className="r">{level(stock, avg)}</td>
                      <td className="r"><strong>{num(Number(line.qty_requested))}</strong></td>
                      <td className="r">{stock == null ? '-' : level(stock + transit + Number(line.qty_requested), avg)}</td>
                      <td>{line.keterangan ?? ''}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            {header.notes && <p className="note">Catatan: {header.notes}</p>}
            <div className="sign">
              <div>Dibuat oleh,<div className="line" />{header.requested_by ?? ''}</div>
              <div>Diperiksa oleh,<div className="line" />{header.checked_by ?? ''}</div>
              <div>Disetujui oleh,<div className="line" />{header.approved_by ?? ''}</div>
            </div>
          </>
        )}
      </section>
      <style>{`
        @page { size: A4 landscape; margin: 12mm; }
        body { background: #f1f1f1; }
        .sr-print { font-family: Arial, Helvetica, sans-serif; color: #111; font-size: 9pt; padding: 16px; }
        .sr-print .toolbar { display: flex; gap: 8px; margin: 0 auto 12px; max-width: 273mm; }
        .sr-print .toolbar button { font: inherit; font-size: 10pt; padding: 6px 10px; border-radius: 8px; border: 1px solid #999; background: #fff; cursor: pointer; }
        .sr-print .sheet { background: #fff; max-width: 273mm; margin: 0 auto 16px; padding: 10mm; box-shadow: 0 1px 4px rgba(0,0,0,.15); }
        .sr-print .head { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 2px solid #111; padding-bottom: 6px; margin-bottom: 8px; }
        .sr-print .company { margin: 0; font-size: 9pt; font-weight: bold; }
        .sr-print h1 { font-size: 14pt; margin: 2px 0 0; }
        .sr-print .code { margin: 0; font-size: 9pt; }
        .sr-print .meta { font-size: 9.5pt; margin-bottom: 8px; }
        .sr-print .meta td { padding: 1px 8px 1px 0; }
        .sr-print .lines { width: 100%; border-collapse: collapse; table-layout: fixed; }
        .sr-print .lines th, .sr-print .lines td { border: 1px solid #555; padding: 3px 4px; vertical-align: top; font-size: 8.5pt; overflow-wrap: anywhere; }
        .sr-print .lines th { background: #e9e9e9; text-align: left; }
        .sr-print .lines thead { display: table-header-group; }
        .sr-print .lines tr { page-break-inside: avoid; }
        .sr-print .c { text-align: center; }
        .sr-print .r { text-align: right; white-space: nowrap; }
        .sr-print td.mono { font-family: 'Courier New', monospace; font-size: 8pt; }
        .sr-print .note { margin: 6px 0 0; font-size: 8.5pt; }
        .sr-print .empty { padding: 24px 0; text-align: center; color: #666; }
        .sr-print .sign { display: flex; justify-content: space-between; margin-top: 24px; page-break-inside: avoid; }
        .sr-print .sign > div { width: 30%; text-align: center; font-size: 9pt; }
        .sr-print .sign .line { height: 48px; border-bottom: 1px solid #111; margin: 4px 24px; }
        @media print {
          body { background: #fff; }
          .sr-print { padding: 0; }
          .sr-print .toolbar { display: none; }
          .sr-print .sheet { box-shadow: none; margin: 0; padding: 0; max-width: none; }
        }
      `}</style>
    </div>
  )
}
