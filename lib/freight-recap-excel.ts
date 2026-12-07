import ExcelJS from 'exceljs'
import type { RecapRow } from '@/app/(app)/rekapan-ekspedisi/types'

/** Susunan sama dengan file "REKAPAN PQ EKSPEDISI - SCM MDN": satu sheet per bulan, satu baris per PSS. */
type Column = { title: string; width: number; date?: boolean; money?: boolean; center?: boolean; wrap?: boolean }
const COLUMNS: (Column | null)[] = [
  { title: 'TANGGAL', width: 13, date: true, center: true }, // B
  { title: 'TUJUAN', width: 37 },
  { title: 'JENIS ARMADA', width: 11, center: true },
  { title: 'EKSPEDISI', width: 12, center: true },
  { title: 'LOKASI MUAT', width: 14, center: true },
  { title: 'KOTA TUJUAN', width: 20 },
  { title: 'JUMLAH BARANG', width: 34, wrap: true },
  { title: 'SPAB / NO TO / NO PTS', width: 28 },
  { title: 'PTS / PSS', width: 17.5 },
  { title: 'NO PQ', width: 16, center: true },
  { title: 'NO POGA', width: 19, center: true },
  { title: 'NO PPR', width: 18, center: true }, // M
  null, // N sengaja kosong
  { title: 'PSS DITERIMA', width: 13, date: true, center: true }, // O
  { title: 'POD PSS KEMBALI', width: 13, date: true, center: true },
  { title: 'BIAYA KIRIM', width: 15, money: true }, // Q
  { title: 'BIAYA TKBM', width: 13, money: true }, // R
  { title: 'TOTAL BIAYA KIRIM', width: 17, money: true }, // S
  { title: 'NOMOR INVOICE', width: 42 },
  { title: 'NILAI INVOICE', width: 15, money: true }, // U
  { title: 'NOMOR PENGAJUAN DANA', width: 27 },
  { title: 'KETERANGAN', width: 62 },
  { title: 'TANGGAL PA', width: 13, date: true, center: true }, // X
]
const MONTHS = ['JANUARI', 'FEBRUARI', 'MARET', 'APRIL', 'MEI', 'JUNI', 'JULI', 'AGUSTUS', 'SEPTEMBER', 'OKTOBER', 'NOVEMBER', 'DESEMBER']
const TABS = ['JAN', 'FEB', 'MAR', 'APR', 'MEI', 'JUNI', 'JULI', 'AGUS', 'SEP', 'OKT', 'NOV', 'DES']
const HEADER_ROW = 5
const FIRST_ROW = HEADER_ROW + 1
const FONT = { name: 'Tahoma', size: 11 }
const MONEY = '_(* #,##0_);_(* (#,##0);_(* "-"??_);_(@_)'
const thin = { style: 'thin' as const, color: { argb: 'FF7F7F7F' } }
const BORDER = { top: thin, left: thin, bottom: thin, right: thin }
const date = (value: string | null | undefined) => (value ? new Date(`${value.slice(0, 10)}T00:00:00Z`) : null)

export async function buildFreightRecapWorkbook(allRows: RecapRow[], months: string[]): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  const oneYear = new Set(months.map((month) => month.slice(0, 4))).size === 1
  for (const month of months) {
    const index = Number(month.slice(5, 7)) - 1
    const year = month.slice(0, 4)
    const rows = allRows.filter((row) => row.date.startsWith(month))
    const sheet = workbook.addWorksheet(oneYear ? TABS[index] : `${TABS[index]} ${year}`, {
      views: [{ state: 'frozen', xSplit: 3, ySplit: HEADER_ROW, showGridLines: false, zoomScale: 70 }],
      pageSetup: { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: `${HEADER_ROW}:${HEADER_ROW}` },
    })
    sheet.getColumn(1).width = 2
    sheet.mergeCells('B3:M3')
    const title = sheet.getCell('B3')
    title.value = `LIST REKAPAN PQ EKSPEDISI BULAN ${MONTHS[index]} ${year} (MEDAN)`
    title.font = { ...FONT, bold: true }
    title.alignment = { horizontal: 'center' }
    sheet.getRow(HEADER_ROW).height = 33
    COLUMNS.forEach((column, i) => {
      sheet.getColumn(i + 2).width = column?.width ?? 3
      if (!column) return
      const cell = sheet.getCell(HEADER_ROW, i + 2)
      cell.value = column.title
      cell.font = { ...FONT, bold: true }
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFD966' } }
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }
      cell.border = BORDER
    })

    let n = FIRST_ROW
    for (const row of rows) {
      // POGA dan biaya hanya di baris pertama trip, agar total tidak terhitung ganda.
      const shipments = row.shipments.length ? row.shipments : [null]
      shipments.forEach((item, position) => {
        const first = position === 0
        const values: ExcelJS.CellValue[] = [
          date(row.date), item?.customer_name ?? (row.description || null), row.vehicle, row.vendor, 'MDN-PAR',
          item?.city ?? null, item?.goods || null, item?.spab_no ?? null, item?.pss_no ?? null,
          first ? row.pq_no : null, first ? row.poga_no : null, first ? row.ppr_no : null,
          null,
          date(item?.delivered_date), date(item?.pod_returned_date),
          first ? row.cost : null, first ? row.tkbm : null,
          first ? { formula: `ROUND((Q${n}+R${n})*(1+${row.vat}),0)`, result: row.total } : null,
          first && row.invoice_no ? [row.invoice_no, row.invoice_date?.split('-').reverse().join('/')].filter(Boolean).join(' ') : null,
          first && row.invoice_no ? { formula: `S${n}`, result: row.total } : null,
          first ? row.pa_no : null, first ? row.remarks ?? row.auto_remarks : null, first ? date(row.pa_date) : null,
        ]
        COLUMNS.forEach((column, i) => {
          if (!column) return
          const cell = sheet.getCell(n, i + 2)
          cell.value = values[i]
          cell.font = FONT
          cell.border = BORDER
          cell.alignment = { vertical: 'middle', wrapText: column.wrap, horizontal: column.center ? 'center' : undefined }
          if (column.date) cell.numFmt = 'dd/mm/yyyy'
          if (column.money) cell.numFmt = MONEY
        })
        n++
      })
    }
    if (!rows.length) continue

    const sum = (value: (row: RecapRow) => number) => rows.reduce((total, row) => total + value(row), 0)
    const totals: [string, number][] = [
      ['Q', sum((row) => row.cost)], ['R', sum((row) => row.tkbm)], ['S', sum((row) => row.total)],
      ['U', sum((row) => (row.invoice_no ? row.total : 0))],
    ]
    sheet.getCell(`P${n}`).value = 'TOTAL'
    for (const [column, result] of totals) {
      sheet.getCell(`${column}${n}`).value = { formula: `SUM(${column}${FIRST_ROW}:${column}${n - 1})`, result }
      sheet.getCell(`${column}${n}`).numFmt = MONEY
    }
    for (const column of ['P', 'Q', 'R', 'S', 'U']) {
      sheet.getCell(`${column}${n}`).font = { ...FONT, bold: true }
      sheet.getCell(`${column}${n}`).border = BORDER
    }
  }
  return Buffer.from(await workbook.xlsx.writeBuffer())
}
