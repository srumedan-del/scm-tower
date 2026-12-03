'use client'

import { nowWibInput, wibToday } from '@/lib/wib-time'
import { DialogShell, DialogHeader, dialogBodyClass, dialogFooterClass, dialogCancelClass, dialogPrimaryClass, FormField as Field, DialogCancelButton } from '@/components/ui/FormDialog'
import { useState, useTransition, useEffect } from 'react'
import {
  bulkCreateShipments, generateTripId, getLastHelperForDriver, getShipmentTMSOptions,
  type UntrackedPssRow, type DriverOption, type RouteOption, type VehicleOption,
} from '@/app/(app)/shipment/actions'
import { getVendors, type VendorRow } from '@/app/(app)/vendor/actions'
import { Truck, Users, Route } from 'lucide-react'
import SearchableSelect from '@/components/ui/SearchableSelect'
import { showSuccess } from '@/lib/feedback'
import { vehicleOptionLabel } from '@/lib/personal-vehicle'

type Props = {
  selectedPss: UntrackedPssRow[]
  onClose: () => void
  onSaved: () => void
}

async function genTripId(tripDate?: string): Promise<string> {
  return generateTripId(tripDate)
}

const VEHICLE_TYPES = ['CDD', 'CDD-L', 'CDE', 'CDE-L', 'FUSO', 'TRONTON', 'BOX', 'PICKUP', 'L300', 'ENGKEL', 'LAINNYA']

export default function BulkShipmentPanel({ selectedPss, onClose, onSaved }: Props) {
  const [vendors,    setVendors]    = useState<VendorRow[]>([])
  const [allCrew,    setAllCrew]    = useState<DriverOption[]>([])
  const [vehicles,   setVehicles]   = useState<VehicleOption[]>([])
  const [routes,     setRoutes]     = useState<RouteOption[]>([])
  const [optLoading, setOptLoading] = useState(true)
	const [routeQuery, setRouteQuery] = useState('')

  const defaultShipmentMode = selectedPss.every(pss => pss.source_type === 'Crossdocking' || pss.dk_lk === 'LK')
    ? 'Eksternal'
    : 'Internal'
  const [form, setForm] = useState({
    shipment_mode:   defaultShipmentMode as 'Internal' | 'Eksternal',
    // Vendor
    vendor_id:       null as number | null,
    vendor_name:     '' as string,
    // Kendaraan (manual untuk eksternal)
    vehicle_nopol:   '',
    vehicle_type:    '',
    vehicle_id:      null as number | null,
    driver_id:       null as number | null,
    helper_id:       null as number | null,
    // Driver (manual untuk eksternal)
    driver_name_ext: '',
    // Rute & trip
    route_id:        null as number | null,
    trip_id:         '',          // di-fill async di useEffect
    cost_model:      'Trucking' as 'Internal' | 'Retail' | 'Trucking' | null,
    // Status
    status:          'Draft' as 'Draft' | 'Dispatched',
    dispatch_time:   nowWibInput(),
  })

  // Tanggal trip: hari ini, atau mundur bila admin terlambat membuat trip.
  const today = wibToday()
  const [tripDate, setTripDate] = useState(today)
  // Trip tidak bisa berangkat sebelum dokumen PSS terbaru dibuat.
  const minTripDate = selectedPss.map(pss => String(pss.document_date ?? '').slice(0, 10)).filter(Boolean).sort().at(-1) ?? ''
  const backdated = tripDate !== today

  async function onTripDateChange(value: string) {
    setTripDate(value)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return
    // Nomor trip mengikuti bulan tanggal trip (TRIP-YYMM-…).
    const prefix = `TRIP-${value.slice(2, 4)}${value.slice(5, 7)}-`
    if (form.trip_id.startsWith(prefix)) return
    up('trip_id', '')
    try { up('trip_id', await genTripId(value)) } catch { /* tetap kosong, dibuat ulang saat simpan */ }
  }

  const [saving, startSaving] = useTransition()
  const [err, setErr]         = useState<string | null>(null)
  const up = (k: string, v: any) => setForm(f => ({ ...f, [k]: v }))
  const dispatchDate = form.dispatch_time.slice(0, 10)
  const dispatchClock = form.dispatch_time.slice(11, 16)
  const loadHasMetrics = selectedPss.some(pss => pss.total_koli != null || pss.total_tonnage != null || pss.total_volume_cbm != null)
  const totalKoli = selectedPss.reduce((sum, pss) => sum + Number(pss.total_koli ?? 0), 0)
  const totalTonnage = selectedPss.reduce((sum, pss) => sum + Number(pss.total_tonnage ?? 0), 0)
  const totalVolume = selectedPss.reduce((sum, pss) => sum + Number(pss.total_volume_cbm ?? 0), 0)
  const formatLoadTonnage = (tonnage: number) => tonnage < 1
    ? `${(tonnage * 1000).toLocaleString('id-ID', { maximumFractionDigits: 2 })} kg`
    : `${tonnage.toLocaleString('id-ID', { maximumFractionDigits: 2 })} ton`

  function updateDispatchDate(date: string) {
    up('dispatch_time', `${date}T${dispatchClock}`)
  }

  function updateDispatchClock(clock: string) {
    up('dispatch_time', `${dispatchDate}T${clock}`)
  }

  useEffect(() => {
    Promise.all([
      getVendors(),
      getShipmentTMSOptions(),
      genTripId(),
    ]).then(([vends, opts, tripId]) => {
      setVendors(vends.filter(v => v.is_active !== false))
      setAllCrew(opts.drivers)
      setVehicles(opts.vehicles)
      setRoutes(opts.routes)
      setForm(f => ({ ...f, trip_id: tripId }))
      setOptLoading(false)
    }).catch(() => setOptLoading(false))
  }, [])

  // Saat vendor dipilih, auto-fill nama vendor
  function onVendorChange(id: string) {
    const vid = id ? Number(id) : null
    const v = vendors.find(v => v.id === vid)
    const vendorText = `${v?.vendor_type ?? ''} ${v?.vendor_name ?? ''}`.toUpperCase()
    up('vendor_id', vid)
    up('vendor_name', v?.vendor_name ?? '')
    if (vendorText.includes('RETAIL') || vendorText.includes('INDAH LOGISTIK') || vendorText.includes('JNE')) {
      up('cost_model', 'Retail')
    } else {
      up('cost_model', 'Trucking')
    }
  }

  function onShipmentModeChange(mode: 'Internal' | 'Eksternal') {
    setForm(current => ({
      ...current,
      shipment_mode: mode,
      cost_model: mode === 'Internal' ? 'Internal' : 'Trucking',
      vendor_id: mode === 'Internal' ? null : current.vendor_id,
      vendor_name: mode === 'Internal' ? '' : current.vendor_name,
      vehicle_nopol: mode === 'Internal' ? '' : current.vehicle_nopol,
      vehicle_type: mode === 'Internal' ? '' : current.vehicle_type,
      driver_name_ext: mode === 'Internal' ? '' : current.driver_name_ext,
      vehicle_id: mode === 'Eksternal' ? null : current.vehicle_id,
      driver_id: mode === 'Eksternal' ? null : current.driver_id,
      helper_id: mode === 'Eksternal' ? null : current.helper_id,
    }))
  }

  // Helper otomatis = helper terakhir yang dipasangkan dengan driver ini (tetap bisa diganti).
  async function onDriverChange(value: string) {
    const driverId = value ? Number(value) : null
    up('driver_id', driverId)
    if (!driverId) return
    try {
      const helperId = await getLastHelperForDriver(driverId)
      setForm(current => current.driver_id === driverId ? { ...current, helper_id: helperId } : current)
    } catch { /* opsional */ }
  }

  function onInternalVehicleChange(id: string) {
    const vehicleId = id ? Number(id) : null
    const vehicle = vehicles.find(item => item.id === vehicleId)
    setForm(current => ({ ...current, vehicle_id: vehicleId, vehicle_type: vehicle?.vehicle_type ?? '' }))
  }

	function routeLabel(route: RouteOption) {
		return `${route.route_code} · ${route.origin} → ${route.destination}`
	}

  function onRouteQueryChange(value: string) {
		const normalizedValue = value.toLocaleUpperCase('id-ID')
		setRouteQuery(normalizedValue)
		const selectedRoute = routes.find(route => routeLabel(route).toLocaleLowerCase('id-ID') === normalizedValue.toLocaleLowerCase('id-ID'))
		up('route_id', selectedRoute?.id ?? null)
	}

  function save() {
    startSaving(async () => {
      setErr(null)
      if (form.shipment_mode === 'Eksternal' && !form.vendor_id) { setErr('Vendor wajib dipilih'); return }
      if (form.shipment_mode === 'Eksternal' && !form.vehicle_nopol.trim()) { setErr('Nomor Polisi kendaraan wajib diisi'); return }
      if (form.shipment_mode === 'Eksternal' && !form.vehicle_type.trim()) { setErr('Tipe kendaraan wajib diisi'); return }
      if (form.shipment_mode === 'Eksternal' && !form.driver_name_ext.trim()) { setErr('Nama Driver wajib diisi'); return }
      if (form.shipment_mode === 'Eksternal' && !form.route_id) { setErr('Rute wajib dipilih'); return }
      if (form.shipment_mode === 'Internal' && !form.vehicle_id) { setErr('Armada internal wajib dipilih'); return }
      if (form.shipment_mode === 'Internal' && !form.driver_id) { setErr('Driver wajib dipilih'); return }
      if (form.shipment_mode === 'Internal' && !form.route_id) { setErr('Rute wajib dipilih'); return }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(tripDate)) { setErr('Tanggal trip wajib diisi'); return }
      if (tripDate > today) { setErr('Tanggal trip tidak boleh setelah hari ini'); return }
      if (minTripDate && tripDate < minTripDate) { setErr(`Tanggal trip tidak boleh sebelum tanggal dokumen PSS (${minTripDate})`); return }
      if (form.status === 'Dispatched' && !/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/.test(form.dispatch_time)) {
        setErr('Tanggal dan jam dispatch harus diisi dengan format yang benar')
        return
      }
      try {
        await bulkCreateShipments({
          pssRows:         selectedPss,
          vendor_id:       form.shipment_mode === 'Eksternal' ? form.vendor_id : null,
          vendor_name:     form.shipment_mode === 'Eksternal' ? form.vendor_name : null,
          vehicle_nopol:   form.shipment_mode === 'Eksternal' ? form.vehicle_nopol.trim().toUpperCase() : null,
          vehicle_type:    form.vehicle_type || null,
          driver_name_ext: form.shipment_mode === 'Eksternal' ? form.driver_name_ext.trim().toUpperCase() : null,
          vehicle_id:      form.shipment_mode === 'Internal' ? form.vehicle_id : null,
          driver_id:       form.shipment_mode === 'Internal' ? form.driver_id : null,
          helper_id:       form.shipment_mode === 'Internal' ? form.helper_id : null,
          route_id:        form.route_id,
          trip_id:         form.trip_id || null,
          cost_model:      form.shipment_mode === 'Internal' ? 'Internal' : form.cost_model,
          status:          'In Transit',
          // Hari ini: berangkat saat tombol ditekan. Tanggal lampau: server memakai tanggal itu jam 08.00 WIB.
          dispatch_time:   new Date().toISOString(),
          trip_date:       tripDate,
        })
        onClose(); onSaved(); void showSuccess({ title: 'Shipment berhasil dibuat' })
      } catch (e: any) {
        setErr(e.message)
      }
    })
  }

  return (
    <DialogShell onClose={onClose} size="3xl">
      <DialogHeader title="Buat Shipment TMS" subtitle={`${selectedPss.length} PSS dipilih`} icon={Truck} />

        <div className={dialogBodyClass}>

          {/* Ringkasan PSS dan muatan */}
          <div className="rounded-lg border border-orange-200 bg-orange-50 p-3">
            <div className="space-y-0.5">
              {selectedPss.map(p => (
                <div key={p.pss_no} className="flex items-center gap-3">
                  <span className="font-bold text-indigo-600 whitespace-nowrap">{p.pss_no}</span>
                  <span className="text-gray-700 truncate flex-1">{p.customer_name}</span>
                  <span className="text-gray-500 whitespace-nowrap">{p.destination_city ?? '-'}</span>
                </div>
              ))}
            </div>
            <p className="mt-2 border-t border-orange-200 pt-2 text-sm font-bold text-gray-900">
              TONASE : {loadHasMetrics ? formatLoadTonnage(totalTonnage) : '-'}
              <span className="mx-2 text-orange-300">-</span>
              VOLUME : {loadHasMetrics ? `${totalVolume.toLocaleString('id-ID', { maximumFractionDigits: 2 })} m3` : '-'}
              <span className="mx-2 text-orange-300">-</span>
              KOLI : {loadHasMetrics ? totalKoli.toLocaleString('id-ID') : '-'}
            </p>
          </div>

          {optLoading && <p className="py-2 text-center text-sm text-gray-400">Memuat data...</p>}

          <Section icon={<Truck className="h-4 w-4" />} title="Model Pengiriman">
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={() => onShipmentModeChange('Internal')} className={`rounded-lg border px-3 py-2 text-left text-sm ${form.shipment_mode === 'Internal' ? 'border-indigo-500 bg-indigo-50 text-indigo-700' : 'border-gray-200 bg-white text-gray-600'}`}>
                <span className="block font-semibold">Internal</span>
              </button>
              <button type="button" onClick={() => onShipmentModeChange('Eksternal')} className={`rounded-lg border px-3 py-2 text-left text-sm ${form.shipment_mode === 'Eksternal' ? 'border-orange-500 bg-orange-50 text-orange-700' : 'border-gray-200 bg-white text-gray-600'}`}>
                <span className="block font-semibold">Eksternal</span>
              </button>
            </div>
          </Section>

          {/* Trip ID — auto-generated, read only; tanggal trip bisa dimundurkan */}
          <div className="grid gap-3 min-[480px]:grid-cols-2">
            <Field label="Trip ID">
              <div className="inp select-all bg-gray-50 text-gray-600">
                {form.trip_id || <span className="text-gray-400 italic">Generating...</span>}
              </div>
            </Field>
            <Field label="Tanggal trip">
              <input
                type="date"
                value={tripDate}
                min={minTripDate || undefined}
                max={today}
                onChange={event => void onTripDateChange(event.target.value)}
                className="inp"
              />
            </Field>
          </div>
          {backdated && /^\d{4}-\d{2}-\d{2}$/.test(tripDate) && (
            <p className="-mt-1 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-amber-900">
              Trip mundur: shipment dicatat dibuat dan berangkat {new Date(`${tripDate}T00:00:00+07:00`).toLocaleDateString('id-ID', { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'long', year: 'numeric' })} jam 08.00 WIB.
            </p>
          )}

          {form.shipment_mode === 'Eksternal' ? <>
          {/* ── Vendor ── */}
          <Section className="min-[480px]:col-span-2" icon={<Truck className="h-4 w-4" />} title="Vendor Pengiriman">
            <Field label="Vendor *">
              <SearchableSelect value={form.vendor_id ?? ''} onChange={value => onVendorChange(value)} placeholder="— Pilih Vendor —" options={vendors.map(v => ({ value: v.id, label: `${v.vendor_name}${v.vendor_type ? ` · ${v.vendor_type}` : ''}` }))} />
            </Field>

            {/* Kendaraan */}
            <div className="grid grid-cols-2 gap-3">
              <Field label="No. polisi kendaraan *">
                <input
                  value={form.vehicle_nopol}
                  onChange={e => up('vehicle_nopol', e.target.value.toLocaleUpperCase('id-ID'))}
                  placeholder="BK 1234 AB"
                  className="inp uppercase"
                />
              </Field>
              <Field label="Tipe kendaraan">
                <select value={form.vehicle_type} onChange={e => up('vehicle_type', e.target.value)} className="inp">
                  <option value="">— Pilih —</option>
                  {VEHICLE_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
                </select>
              </Field>
            </div>

            {/* Driver */}
            <Field label="Nama driver *">
              <input
                value={form.driver_name_ext}
                  onChange={e => up('driver_name_ext', e.target.value.toLocaleUpperCase('id-ID'))}
                placeholder="Nama lengkap driver..."
                className="inp uppercase"
              />
            </Field>
          </Section>
          </> : (
          <Section icon={<Truck className="h-4 w-4" />} title="Armada Internal">
            <Field label="Model / transporter">
              <div className="inp bg-gray-50 font-semibold text-indigo-700">SRU MEDAN (otomatis)</div>
            </Field>
            <Field label="Armada *">
              <select value={form.vehicle_id ?? ''} onChange={e => onInternalVehicleChange(e.target.value)} className="inp">
                <option value="">— Pilih Armada —</option>
                {vehicles.map(vehicle => <option key={vehicle.id} value={vehicle.id}>{vehicleOptionLabel(vehicle)}</option>)}
              </select>
            </Field>
            <Field label="Driver">
              <select value={form.driver_id ?? ''} onChange={e => void onDriverChange(e.target.value)} className="inp">
                <option value="">— Pilih Driver —</option>
                {allCrew.filter(crew => crew.role === 'Driver' || !crew.role).map(driver => <option key={driver.id} value={driver.id}>{driver.driver_name}</option>)}
              </select>
            </Field>
            <Field label="Helper (opsional)">
              <select value={form.helper_id ?? ''} onChange={e => up('helper_id', e.target.value ? Number(e.target.value) : null)} className="inp">
                <option value="">— Tanpa Helper —</option>
                {allCrew.filter(crew => crew.role === 'Helper' && crew.id !== form.driver_id).map(helper => <option key={helper.id} value={helper.id}>{helper.driver_name}</option>)}
              </select>
              <p className="mt-1 text-xs text-slate-500">Helper ikut melihat trip ini di aplikasi driver dan bisa mengisi POD serta biaya.</p>
            </Field>
          </Section>
          )}

          {/* ── Rute ── */}
          <Section icon={<Route className="h-4 w-4" />} title="Rute">
            <div>
				<input
					list="bulk-shipment-routes"
					value={routeQuery}
					onChange={event => onRouteQueryChange(event.target.value)}
					placeholder="Ketik kota atau kode rute, mis. LANGSA"
					className="inp"
					disabled={optLoading}
				/>
				<datalist id="bulk-shipment-routes">
					{routes.map(route => <option key={route.id} value={routeLabel(route)} />)}
				</datalist>
				<select value={form.route_id ?? ''} onChange={e => up('route_id', e.target.value ? Number(e.target.value) : null)} className="hidden" tabIndex={-1} aria-hidden="true">
                <option value="">— Pilih Rute —</option>
                {routes.map(r => (
                  <option key={r.id} value={r.id}>{r.route_code} · {r.origin} → {r.destination}</option>
                ))}
              </select>
            </div>
          </Section>

          {/* ── Status Awal ── */}
          <Section icon={<Users className="h-4 w-4" />} title="Status Awal">
            <div className="grid grid-cols-2 gap-3">
              <Field label="Status">
                <div className="inp bg-gray-50 font-semibold text-indigo-700">In Transit (otomatis saat Buat Shipment)</div>
              </Field>
              <Field label="Waktu proses">
                <div className="inp bg-gray-50 text-gray-600">Diisi otomatis saat klik Buat Shipment</div>
              </Field>
            </div>
          </Section>

          {err && (
            <div className="rounded border border-red-200 bg-red-50 p-2 text-sm text-red-600">{err}</div>
          )}
        </div>

        {/* Footer */}
        <div className={dialogFooterClass}>
          <p className="text-gray-500">
            Akan membuat <strong>{selectedPss.length}</strong> shipment sekaligus
          </p>
          <div className="flex gap-2">
            <DialogCancelButton onClose={onClose} />
            <button
              onClick={save}
              disabled={saving}
              className={dialogPrimaryClass} data-busy={saving}
            >
              {saving
                ? `Membuat ${selectedPss.length} Shipment…`
                : `Buat ${selectedPss.length} Shipment`}
            </button>
          </div>
        </div>

    </DialogShell>
  )
}

function Section({ icon, title, children, className = '' }: { icon: React.ReactNode; title: string; children: React.ReactNode; className?: string }) {
  return (
      <div className={`space-y-1 ${className}`}>
      <div className="flex items-center gap-2 border-b border-gray-100 pb-1 font-bold uppercase tracking-wide text-gray-500">
        {icon} {title}
      </div>
      <div className="space-y-1">{children}</div>
    </div>
  )
}
