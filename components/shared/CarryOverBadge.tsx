import { carryOverLabel, isCarryOver } from '@/lib/data-period'

/** Penanda pekerjaan terbuka dari bulan sebelumnya yang ikut tampil di bulan terpilih. */
export function CarryOverBadge({ documentDate, selection }: { documentDate?: string | null; selection?: string | null }) {
  if (!isCarryOver(documentDate, selection)) return null
  return (
    <span
      className="ml-2 inline-block rounded-md bg-amber-100 px-1.5 py-0.5 align-middle text-[11px] font-bold text-amber-800"
      title="Dokumen bulan sebelumnya yang belum selesai, tetap ditampilkan agar tidak terlewat"
    >
      {carryOverLabel(documentDate)}
    </span>
  )
}
