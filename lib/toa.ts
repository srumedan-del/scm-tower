import { inferDkLk } from '@/lib/dklk-rule'

/** Dokumen TOA (transfer mesin ke customer) memakai nomor TOA sebagai nomor dokumen shipment. */
export const isToaRef = (ref: string | null | undefined) => /^TOA[-\s]/i.test(String(ref ?? '').trim())

/** DK/LK untuk TOA: dari Master Customer bila ada, selain itu dari kota tujuan (aturan DK/LK umum). */
export function toaDkLk(customerDkLk: string | null | undefined, city: string | null | undefined): 'DK' | 'LK' {
  if (customerDkLk === 'DK' || customerDkLk === 'LK') return customerDkLk
  return inferDkLk(city) ?? 'LK'
}

/** Normalisasi nomor TOA: huruf besar, tanpa spasi. */
export const normalizeToaNo = (value: string) => value.trim().toUpperCase().replace(/\s+/g, '')
