import { requireAuthenticatedUser } from '@/lib/requireUser'
import { supabaseAdmin } from '@/lib/supabaseAdmin'
import { lineDifference, opnameDateParts } from '@/lib/stock-opname'
import { beritaEntries, SIGN_LABELS } from '@/lib/stock-opname-excel'
import { PrintOnLoad } from './PrintOnLoad'

export const dynamic = 'force-dynamic'

type Props = { params: Promise<{ id: string }>; searchParams: Promise<{ doc?: string }> }

const fmtDate = (iso: string | null) => (iso ? iso.split('-').reverse().join('/') : '')
const num = (value: number | null) => (value == null ? '' : value.toLocaleString('id-ID'))

export default async function OpnamePrintPage({ params, searchParams }: Props) {
  await requireAuthenticatedUser()
  const { id } = await params
  const doc = (await searchParams).doc === 'lembar' ? 'lembar' : 'berita'
  const [{ data: session }, { data: rawLines }, { data: settings }] = await Promise.all([
    supabaseAdmin.from('stock_opname_session').select('*').eq('id', Number(id)).maybeSingle(),
    supabaseAdmin.from('stock_opname_line').select('*').eq('session_id', Number(id)).order('sort_order'),
    supabaseAdmin.from('stock_opname_settings').select('signers').eq('id', 1).maybeSingle(),
  ])
  if (!session) return <p style={{ padding: 24 }}>Sesi opname tidak ditemukan.</p>
  const lines = (rawLines ?? []).map(line => ({ ...line, qty_system: Number(line.qty_system), qty_physical: line.qty_physical == null ? null : Number(line.qty_physical) }))
  const signers = (settings?.signers as { name: string; title: string }[] | undefined) ?? []
  const date = opnameDateParts(session.opname_date)
  // A4 landscape: tinggi 190 mm setelah margin; ±140 mm tersedia untuk baris lot (sisanya judul, header, tanda tangan).
  // Bulanan: semua item dan bin (ratusan baris), dicetak beberapa halaman dengan header berulang.
  const monthly = session.period === 'Bulanan'
  const monthLabel = new Date(`${session.opname_date}T00:00:00Z`).toLocaleDateString('id-ID', { month: 'long', year: 'numeric', timeZone: 'UTC' }).toUpperCase()
  // Harian/Mingguan: dipadatkan agar muat 1 halaman A4 landscape (±140 mm untuk baris lot).
  const rowMm = monthly ? 6.5 : Math.min(7, 140 / Math.max(lines.length, 1))
  const sheetFont = monthly ? '9.5pt' : rowMm >= 5 ? '10pt' : rowMm >= 4 ? '8.5pt' : '7pt'

  return (
    <div className="opname-print">
      <style>{`
        /* A4 mendatar (297 x 210 mm) untuk semua dokumen; nomor halaman di kanan bawah.
           Aturan size terpisah: browser yang belum mengenal kotak margin (@top-left dst.) tetap memakai landscape. */
        @page { size: A4 landscape; margin: 10mm 10mm 12mm; }
        @page {
          size: 297mm 210mm;
          margin: 10mm 10mm 12mm;
          /* Kotak margin sendiri menggantikan header/footer bawaan browser (judul, alamat vercel.app, tanggal). */
          @top-left { content: ""; } @top-center { content: ""; } @top-right { content: ""; }
          @bottom-left { content: ""; } @bottom-center { content: ""; }
          @bottom-right { content: "Halaman " counter(page) " dari " counter(pages); font-family: Calibri, 'Segoe UI', Arial, sans-serif; font-size: 9pt; color: #333; }
        }
        body { background: #fff !important; }
        .opname-print { font-family: Calibri, 'Segoe UI', Arial, sans-serif; color: #000; font-size: 10pt; padding: 12px; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        .opname-print table { border-collapse: collapse; width: 100%; }
        .opname-print .sheet th, .opname-print .sheet td { border: 1px solid #000; padding: 3px 5px; vertical-align: middle; }
        .opname-print .sheet th { background: #D9D9D9; font-weight: 700; text-align: center; }
        .opname-print .sheet tr.total td { background: #FFFF00; font-weight: 700; }
        .opname-print .r { text-align: right; } .opname-print .c { text-align: center; }
        .opname-print .head td { border: none; padding: 2px 6px; }
        .opname-print .title td { padding: 0 2px 6px; }
        .opname-print .one-page { font-size: ${sheetFont}; }
        .opname-print .one-page th, .opname-print .one-page td { padding: 0 5px; white-space: nowrap; }
        .opname-print .one-page th { height: 7mm; }
        .opname-print .one-page thead { display: table-header-group; }
        .opname-print .one-page tr { break-inside: avoid; }
        .opname-print .one-page.monthly { table-layout: fixed; }
        .opname-print .one-page.monthly td { overflow: hidden; }
        .opname-print .one-page.monthly td:nth-child(4) { white-space: normal; line-height: 1.15; }
        .opname-print .one-page tbody td { height: ${rowMm.toFixed(2)}mm; }
        @media print { .opname-print .lembar.fit { break-inside: avoid; } }
        /* Berita acara: dipadatkan agar ±35 baris (lot + total) muat 2 halaman landscape; header tabel berulang. */
        .opname-print .berita { font-size: 9pt; }
        .opname-print .berita th, .opname-print .berita td { padding: 1px 4px; line-height: 1.2; white-space: nowrap; }
        .opname-print .berita th { white-space: normal; }
        .opname-print .berita td.wrap { white-space: normal; }
        .opname-print .berita thead { display: table-header-group; }
        .opname-print .berita tr { break-inside: avoid; }
        .opname-print .berita-head td { padding: 1px 6px; }
        .opname-print .berita-end { break-inside: avoid; }
        .opname-print .sign td { text-align: center; padding: 4px; vertical-align: bottom; }
        .opname-print .toolbar { margin-bottom: 12px; display: flex; gap: 8px; }
        .opname-print .toolbar button { font: inherit; padding: 6px 14px; border-radius: 8px; border: 1px solid #999; background: #fff; cursor: pointer; }
        @media print { .opname-print .toolbar { display: none; } .opname-print { padding: 0; } }
      `}</style>
      <PrintOnLoad />

      {doc === 'lembar' ? (
        <div className={monthly ? 'lembar' : 'lembar fit'}>
          <table className="title">
            <tbody><tr>
              <td style={{ fontWeight: 700, fontSize: '12pt' }}>
                {monthly
                  ? <>FORM STOCK OPNAME BULANAN<div style={{ fontSize: '10.5pt', marginTop: 2 }}>BULAN : {monthLabel}</div></>
                  : <>FORM STOCK OPNAME {String(session.period ?? 'Mingguan').toUpperCase()} BLOOD LINE &amp; ELISIO</>}
              </td>
              <td style={{ width: '32%', textAlign: 'right' }}>TANGGAL : {date.long}</td>
            </tr></tbody>
          </table>
          <table className={monthly ? 'sheet one-page monthly' : 'sheet one-page'}>
            <thead><tr>
              {/* Lebar kolom pas isi (Bin 11 karakter, No Item 18, Lot 12); sisa ruang untuk Quantity Fisik. */}
              {monthly
                ? <><th style={{ width: '4%' }}>No</th><th style={{ width: '8%' }}>Bin</th><th style={{ width: '14%' }}>No Item</th><th style={{ width: '32%' }}>Nama Item</th><th style={{ width: '10%' }}>Lot No</th><th style={{ width: '8%' }}>ED</th><th style={{ width: '24%' }}>Quantity Fisik</th></>
                : <><th style={{ width: '5%' }}>No</th><th style={{ width: '16%' }}>No Item</th><th>Nama Item</th><th style={{ width: '13%' }}>Lot No</th><th style={{ width: '9%' }}>ED</th><th style={{ width: '17%' }}>Quantity Fisik</th></>}
            </tr></thead>
            <tbody>
              {lines.map((line, i) => (
                <tr key={line.id}>
                  <td className="c">{i + 1}</td>{monthly && <td>{line.bincode}</td>}<td>{line.no_item}</td><td>{line.nama_item}</td>
                  <td>{line.lot_no}</td><td className="c">{fmtDate(line.expiration_date)}</td><td />
                </tr>
              ))}
            </tbody>
          </table>
          <table className="sign" style={{ marginTop: '4mm', width: '60%' }}>
            <tbody>
              <tr><td>Penghitung</td><td>Pencatat</td></tr>
              <tr><td style={{ height: '15mm' }}>(&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;)</td><td>(&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;)</td></tr>
            </tbody>
          </table>
        </div>
      ) : (
        <>
          <table className="head berita-head" style={{ marginBottom: 4 }}>
            <tbody>
              <tr>
                <td rowSpan={2} style={{ fontWeight: 700, fontSize: '13pt', textAlign: 'center' }}>SELISIH STOCK OPNAME GUDANG MEDAN<br /><span style={{ fontSize: '11pt' }}>PERIODE {date.upper}</span></td>
                <td style={{ width: '24%' }}>F-SRU-SCMWHL-37</td>
              </tr>
              <tr><td>No. Revisi : 1 &nbsp;·&nbsp; Tanggal Revisi : 01-Nov-23</td></tr>
            </tbody>
          </table>
          <p style={{ margin: '2px 0' }}>Pada hari {date.day}, tanggal {date.long} telah dilaksanakan stock opname di gudang Medan oleh Tim Accounting dan Tim SCM</p>
          <p style={{ margin: '2px 0 4px' }}>Dari hasil stock opname didapatkan hasil sebagai berikut :</p>
          <table className="sheet berita">
            <thead><tr>
              <th>No</th><th>BIN Code</th><th>Kategori Produk</th><th>Nama Item</th><th>No Item</th><th>Lot No</th><th>Expiration Date</th><th>Quantity System</th><th>PIC</th><th>Quantity Fisik</th><th>Selisih</th><th>Penyebab</th><th>Action Plan</th><th>Status</th>
            </tr></thead>
            <tbody>
              {/* Sama dengan Berita acara (Excel): baris per lot, lalu TOTAL per item berwarna kuning. */}
              {beritaEntries(lines).map((entry, i) => {
                if (entry.kind === 'total') {
                  return (
                    <tr key={`total-${i}`} className="total">
                      <td /><td /><td /><td>TOTAL {entry.no_item}</td><td /><td /><td />
                      <td className="r">{num(entry.system)}</td><td />
                      <td className="r">{num(entry.physical)}</td><td className="r">{entry.diff == null ? '' : entry.diff === 0 ? '-' : num(entry.diff)}</td>
                      <td /><td /><td />
                    </tr>
                  )
                }
                const { line } = entry
                const diff = lineDifference(line)
                return (
                  <tr key={`line-${i}`}>
                    <td className="c">{entry.no}</td><td>{line.bincode}</td><td>{line.kategori}</td><td>{line.nama_item}</td><td>{line.no_item}</td>
                    <td>{line.lot_no}</td><td className="c">{fmtDate(line.expiration_date)}</td><td className="r">{num(line.qty_system)}</td><td>{session.pic}</td>
                    <td className="r">{num(line.qty_physical)}</td><td className="r">{diff == null ? '' : diff === 0 ? '-' : num(diff)}</td>
                    <td className="wrap">{line.penyebab}</td><td className="wrap">{line.action_plan}</td><td className="c">{line.line_status}</td>
                  </tr>
                )
              })}
              <tr>{Array.from({ length: 14 }, (_, i) => <td key={i} style={{ height: 14 }} />)}</tr>
            </tbody>
          </table>
          <div className="berita-end">
          <p style={{ marginTop: 8 }}>Demikian berita acara stock opname ini dibuat sebagai bentuk pertanggung jawaban atas pelaksanaan stock opname yang telah di lakukan</p>
          <table className="sign" style={{ marginTop: 6 }}>
            <tbody>
              <tr>{SIGN_LABELS.map((label, i) => <td key={i} style={{ width: '20%' }}>{label}</td>)}</tr>
              <tr>{Array.from({ length: 5 }, (_, i) => <td key={i} style={{ height: 52 }} />)}</tr>
              <tr>{Array.from({ length: 5 }, (_, i) => <td key={i} style={{ fontWeight: 700, textDecoration: 'underline' }}>{signers[i]?.name ?? ''}</td>)}</tr>
              <tr>{Array.from({ length: 5 }, (_, i) => <td key={i}>{signers[i]?.title ?? ''}</td>)}</tr>
            </tbody>
          </table>
          </div>
        </>
      )}
    </div>
  )
}
