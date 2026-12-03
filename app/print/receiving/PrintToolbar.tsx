'use client'

/** Pilihan periode dan tombol cetak; disembunyikan saat dicetak. */
export function PrintToolbar({ from, to }: { from: string; to: string }) {
  return (
    <form className="toolbar" method="get">
      <label>
        Dari <input type="month" name="from" defaultValue={from} />
      </label>
      <label>
        Sampai <input type="month" name="to" defaultValue={to} />
      </label>
      <button type="submit">Tampilkan</button>
      <button type="button" onClick={() => window.print()}>Cetak / Simpan PDF</button>
      <button type="button" onClick={() => window.close()}>Tutup</button>
    </form>
  )
}
