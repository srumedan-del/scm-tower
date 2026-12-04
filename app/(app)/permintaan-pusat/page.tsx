import { redirect } from 'next/navigation'

/** Alamat lama Forecast (sempat dipakai Des 2026); sekarang di Inventory › Forecast. */
export default function LegacyForecastPage() {
  redirect('/inventory/forecast')
}
