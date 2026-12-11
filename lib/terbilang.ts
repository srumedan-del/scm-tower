const SATUAN = ['', 'satu', 'dua', 'tiga', 'empat', 'lima', 'enam', 'tujuh', 'delapan', 'sembilan', 'sepuluh', 'sebelas']

function say(n: number): string {
  if (n < 12) return SATUAN[n]
  if (n < 20) return `${say(n - 10)} belas`
  if (n < 100) return `${say(Math.floor(n / 10))} puluh${n % 10 ? ` ${say(n % 10)}` : ''}`
  if (n < 200) return `seratus${n - 100 ? ` ${say(n - 100)}` : ''}`
  if (n < 1000) return `${say(Math.floor(n / 100))} ratus${n % 100 ? ` ${say(n % 100)}` : ''}`
  if (n < 2000) return `seribu${n - 1000 ? ` ${say(n - 1000)}` : ''}`
  if (n < 1_000_000) return `${say(Math.floor(n / 1000))} ribu${n % 1000 ? ` ${say(n % 1000)}` : ''}`
  if (n < 1_000_000_000) return `${say(Math.floor(n / 1_000_000))} juta${n % 1_000_000 ? ` ${say(n % 1_000_000)}` : ''}`
  return `${say(Math.floor(n / 1_000_000_000))} miliar${n % 1_000_000_000 ? ` ${say(n % 1_000_000_000)}` : ''}`
}

/** Angka rupiah ke kalimat, mis. 1.045.000 → "Satu juta empat puluh lima ribu rupiah". */
export function terbilangRupiah(amount: number): string {
  const n = Math.round(Math.abs(amount))
  if (!Number.isFinite(n) || n === 0) return 'Nol rupiah'
  const text = `${say(n)} rupiah`
  return text.charAt(0).toUpperCase() + text.slice(1)
}
