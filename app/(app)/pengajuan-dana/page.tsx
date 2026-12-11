import { getFundRequests, getRequestableTrips } from './actions'
import FundRequestClient from './FundRequestClient'

export const dynamic = 'force-dynamic'

export default async function PengajuanDanaPage() {
  const [requests, trips] = await Promise.all([getFundRequests(), getRequestableTrips()])
  return (
    <div className="space-y-4 font-sans">
      <header>
        <h1 className="text-3xl font-bold tracking-tight text-slate-900">Pengajuan Dana Driver</h1>
        <p className="mt-1 text-xs text-slate-500">
          Uang jalan per trip (BBM, tol, uang makan, hotel, parkir, TKBM). Nilai awal diambil dari rata-rata realisasi trip serupa di <strong>Shipment Cost</strong> dan bisa diubah sebelum dicetak.
        </p>
      </header>
      <FundRequestClient requests={requests} trips={trips} />
    </div>
  )
}
