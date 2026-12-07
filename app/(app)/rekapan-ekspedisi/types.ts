export type RecapShipment = {
  /** Nomor yang berlaku di NAV; berbeda dari portal_pss_no bila PSS diterbitkan ulang. */
  pss_no: string | null
  portal_pss_no: string | null
  customer_name: string | null
  city: string | null
  goods: string
  spab_no: string | null
  /** true = dari menu SPAB portal (tidak diubah di sini). */
  spab_from_portal: boolean
  delivered_date: string | null
  pod_returned_date: string | null
}

export type RecapRow = {
  key: string
  /** null = trip trucking yang belum punya POGA. */
  poga_no: string | null
  date: string
  vendor: string
  vehicle: string | null
  description: string
  pq_no: string | null
  ppr_no: string | null
  trip_no: string | null
  trip_no_manual: string | null
  cost: number
  tkbm: number
  /** Tarif PPN efektif dari POGA, mis. 0.011. */
  vat: number
  total: number
  /** true = biaya memakai nilai POGA karena Shipment Cost belum diisi. */
  cost_from_po: boolean
  invoice_no: string | null
  invoice_date: string | null
  pa_no: string | null
  pa_date: string | null
  remarks: string | null
  auto_remarks: string | null
  shipments: RecapShipment[]
  issues: string[]
}

export type RecapTripOption = { trip_no: string; vendor: string; date: string; label: string }

export type FreightRecap = { rows: RecapRow[]; trips: RecapTripOption[]; syncedAt: string | null; error: string | null }

export type SaveFreightPoInput = {
  poga_no: string
  /** kosong = otomatis, "-" = tanpa trip. */
  trip_no_manual: string
  pa_no: string
  pa_date: string
  remarks: string
  /** Nomor SPAB per nomor PSS portal. */
  spab: Record<string, string>
}
