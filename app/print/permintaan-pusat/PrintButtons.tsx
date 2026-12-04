'use client'

/** Tombol cetak; disembunyikan saat dicetak. */
export function PrintButtons() {
  return (
    <div className="toolbar">
      <button type="button" onClick={() => window.print()}>Cetak / Simpan PDF</button>
      <button type="button" onClick={() => window.close()}>Tutup</button>
    </div>
  )
}
