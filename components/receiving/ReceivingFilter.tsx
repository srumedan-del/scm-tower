'use client'

import OutboundFilter from '@/components/outbound/OutboundFilter'

type Props = {
  months: string[]
  defaultMonth?: string
  /** Bulan yang dipakai server saat URL tanpa ?month= (cookie pilihan terakhir). [] = Semua. */
  activeMonths?: string[]
}

/** Filter bulan Receiving: sama dengan Outbound (tombol cepat, Arsip, pilihan diingat) tanpa cari customer. */
export default function ReceivingFilter(props: Props) {
  return <OutboundFilter {...props} showCustomerSearch={false} />
}
