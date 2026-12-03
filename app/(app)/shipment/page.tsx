'use client'
import { wibToday } from '@/lib/wib-time'

import { Fragment, useEffect, useMemo, useState, useTransition } from 'react'
import {
  getShipmentTrackings, getUntrackedPss, getRetailShipments, getShipmentAvailableMonths,
  type ShipmentTrackingRow, type UntrackedPssRow,
} from './actions'
import MonthFilter from '@/components/shared/MonthFilter'
import { CarryOverBadge } from '@/components/shared/CarryOverBadge'
import { isMonth, readMonthCookie, writeMonthCookie } from '@/lib/data-period'
import ShipmentTMSPanel from '@/components/shipment/ShipmentTMSPanel'
import BulkShipmentPanel from '@/components/shipment/BulkShipmentPanel'
import SpabDialog from '@/components/shipment/SpabDialog'
import PodPanel from '@/components/shipment/PodPanel'
import { ShipmentExportButton } from '@/components/shipment/ShipmentExportButton'
import { Plus, Truck, CheckCircle2, PackageCheck, AlertCircle, MapPinned, ChevronRight, Printer, FileText } from 'lucide-react'
import { SkeletonRows } from '@/components/ui/LoadingStates'
import { Tabs } from '@/components/ui/Tabs'
import { statusClass } from '@/lib/status-style'

// ─── helpers ─────────────────────────────────────────────────────────────────

const statusBadge = statusClass

const otdBadge = (isOnTime: boolean | null) => {
  if (isOnTime === null) return null
  return isOnTime
    ? <span className="text-xs rounded-full px-2 py-0.5 bg-green-100 text-green-700 font-medium">On Time</span>
    : <span className="text-xs rounded-full px-2 py-0.5 bg-red-100 text-red-700 font-medium">Late</span>
}

// Nama transporter yang tampil di tabel; dipakai juga untuk filter.
const transporterLabel = (r: ShipmentTrackingRow) =>
  r.transporter_name ?? (r.cost_model === 'Internal' || r.fleet_type === 'Internal' ? 'SRU MEDAN' : (r.notes?.match(/Vendor: ([^|]+)/)?.[1]?.trim()) ?? '-')

const formatRupiah = (amount: number | null) => {
  if (amount === null || amount === undefined) return '-'
  return `Rp ${Math.round(amount).toLocaleString('id-ID')}`
}

// ─── page ─────────────────────────────────────────────────────────────────────

export default function ShipmentPage() {
  // Tab utama: planning, daftar outbound, atau retail yang sedang dalam perjalanan.
  const [mainTab, setMainTab]           = useState<'untracked' | 'tracking' | 'retail-in-transit'>('untracked')

  // ── untracked state ──
  const [untracked, setUntracked]       = useState<UntrackedPssRow[]>([])
  const [loadingUT, startLoadUT]        = useTransition()

  // ── tracking state ──
  const [rows, setRows]                 = useState<ShipmentTrackingRow[]>([])
  const [loading, startLoad]            = useTransition()
  const [tmsAvail, setTmsAvail]         = useState<boolean | null>(null)
  const [showAllStatuses, setShowAllStatuses] = useState(false)
  const [retailInTransit, setRetailInTransit] = useState<ShipmentTrackingRow[]>([])
  const [transporterFilter, setTransporterFilter] = useState('')
  const transporterOptions = useMemo(
    () => [...new Set(rows.map(transporterLabel))].sort((a, b) => a.localeCompare(b)),
    [rows],
  )
  const visibleRows = useMemo(
    () => (transporterFilter ? rows.filter(row => transporterLabel(row) === transporterFilter) : rows),
    [rows, transporterFilter],
  )
  // Filter vendor di tab Pengiriman Retail (terpisah dari filter transporter di List Outbound).
  const [retailVendor, setRetailVendor] = useState('')
  const retailVendorOptions = useMemo(
    () => [...new Set(retailInTransit.map(transporterLabel))].sort((a, b) => a.localeCompare(b)),
    [retailInTransit],
  )
  // Tab Pengiriman Retail memuat semua status; default hanya In Transit (yang perlu update diterima).
  const [retailStatus, setRetailStatus] = useState('In Transit')
  const retailStatusOptions = useMemo(
    () => [...new Set(retailInTransit.map(row => row.status).filter(Boolean) as string[])].sort((a, b) => a.localeCompare(b)),
    [retailInTransit],
  )
  const retailPending = useMemo(() => retailInTransit.filter(row => row.status === 'In Transit').length, [retailInTransit])
  const visibleRetail = useMemo(
    () => retailInTransit.filter(row =>
      (!retailVendor || transporterLabel(row) === retailVendor) && (!retailStatus || row.status === retailStatus)),
    [retailInTransit, retailVendor, retailStatus],
  )
  const [collapsedTrips, setCollapsedTrips] = useState<Set<string>>(new Set())
  const toggleTrip = (key: string) => setCollapsedTrips(current => {
    const next = new Set(current)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    return next
  })
  // Baris sudah terurut per Trip; kelompokkan berurutan.
  const tripGroups = useMemo(() => {
    const groups: { key: string; tripId: string | null; rows: ShipmentTrackingRow[] }[] = []
    for (const row of visibleRows) {
      const key = row.trip_id ?? '__tanpa_trip__'
      const last = groups[groups.length - 1]
      if (last && last.key === key) last.rows.push(row)
      else groups.push({ key, tripId: row.trip_id ?? null, rows: [row] })
    }
    return groups
  }, [visibleRows])
  const [loadingRetail, startLoadRetail]      = useTransition()

  // Panels
  const [selected, setSelected]         = useState<ShipmentTrackingRow | null>(null)
  const [podShipment, setPodShipment]   = useState<ShipmentTrackingRow | null>(null)
  const [adding, setAdding]             = useState(false)
  // Pre-fill dari baris untracked (single)
  const [prefillPss, setPrefillPss]     = useState<UntrackedPssRow | null>(null)
  // Bulk create
  const [bulkOpen, setBulkOpen]         = useState(false)
  // PSS yang akan dibuatkan SPAB (muncul setelah trip dibuat, atau dari form Edit Shipment).
  const [spabPss, setSpabPss]           = useState<string[] | null>(null)
  const [checkedUt, setCheckedUt]       = useState<Set<string>>(new Set())
  const [utFilter, setUtFilter]         = useState<'all' | 'redelivery'>('all')

  // ── Month Filter State ──
  const [months, setMonths] = useState<string[]>([])
  const [selectedMonth, setSelectedMonth] = useState<string>('')
  const [defaultMonth, setDefaultMonth] = useState<string>('')

  // ── loaders ──────────────────────────────────────────────────────────────

  function loadUntracked(targetMonth?: unknown) {
    const m = typeof targetMonth === 'string' ? targetMonth : selectedMonth
    startLoadUT(async () => {
      try { setUntracked(await getUntrackedPss(m)) } catch {}
    })
    setCheckedUt(new Set())
  }

  async function fetchTracking(inc: boolean, m: string) {
    const data = await getShipmentTrackings({ status: inc ? 'all' : 'In Transit', month: m })
    // Trip terbaru di atas; di dalam satu Trip, PSS berurutan naik. Tanpa Trip di bawah.
    return [...data].sort((a, b) => {
      const tripA = a.trip_id ?? ''
      const tripB = b.trip_id ?? ''
      if (!tripA !== !tripB) return tripA ? -1 : 1
      if (tripA !== tripB) return tripB.localeCompare(tripA)
      return String(a.pss_no ?? '').localeCompare(String(b.pss_no ?? ''))
    })
  }

  function loadTracking(includeAllStatuses?: unknown, targetMonth?: unknown) {
    const inc = typeof includeAllStatuses === 'boolean' ? includeAllStatuses : showAllStatuses
    const m = typeof targetMonth === 'string' ? targetMonth : selectedMonth
    startLoad(async () => {
      try {
        setRows(await fetchTracking(inc, m))
        setTmsAvail(true)
      } catch (e: any) {
        if (e.message?.includes('schema cache')) setTmsAvail(false)
      }
    })
  }

  function loadRetailInTransit(targetMonth?: string) {
    const m = typeof targetMonth === 'string' ? targetMonth : selectedMonth
    startLoadRetail(async () => {
      try { setRetailInTransit(await getRetailShipments(m)) } catch {}
    })
  }

  useEffect(() => {
    async function init() {
      try {
        const avail = await getShipmentAvailableMonths()
        const cur = wibToday().slice(0, 7)
        const def = avail.includes(cur) ? cur : (avail[0] ?? cur)
        // Pilihan bulan dari halaman lain (cookie sesi) dipakai lagi agar tidak perlu memilih ulang.
        const remembered = readMonthCookie()
        const start = remembered ?? def
        setMonths(avail)
        setDefaultMonth(def)
        setSelectedMonth(start)
        loadUntracked(start)
        loadTracking(showAllStatuses, start)
        loadRetailInTransit(start)
      } catch {
        loadUntracked()
        loadTracking()
      }
    }
    init()
  }, [])

  const handleSelectMonth = (m: string) => {
    writeMonthCookie(m, defaultMonth)
    setSelectedMonth(m)
    loadUntracked(m)
    loadTracking(showAllStatuses, m)
    loadRetailInTransit(m)
  }

  useEffect(() => {
    if (mainTab === 'tracking') loadTracking(showAllStatuses, selectedMonth)
    if (mainTab === 'retail-in-transit') loadRetailInTransit(selectedMonth)
  }, [mainTab, selectedMonth])

  // POD dari aplikasi driver masuk tanpa membuka halaman ini: segarkan daftar diam-diam
  // tiap 60 detik dan saat tab browser dibuka lagi, agar PSS yang sudah diterima langsung hilang.
  useEffect(() => {
    if (mainTab !== 'tracking' || !selectedMonth) return
    let cancelled = false
    const refresh = async () => {
      if (document.visibilityState !== 'visible') return
      try {
        const next = await fetchTracking(showAllStatuses, selectedMonth)
        if (!cancelled) setRows(next)
      } catch {}
    }
    const timer = window.setInterval(refresh, 60_000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      cancelled = true
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [mainTab, selectedMonth, showAllStatuses])

  // Klik baris PSS untracked → buka form shipment pre-filled (single)
  function openFromUntracked(pss: UntrackedPssRow) {
    setPrefillPss(pss)
    setAdding(true)
  }

  // Checkbox helpers untuk untracked
  const redeliveryRows = untracked.filter(r => r.redelivery)
  const visibleUntracked = utFilter === 'redelivery' && redeliveryRows.length > 0 ? redeliveryRows : untracked
  const allUtChecked = visibleUntracked.length > 0 && visibleUntracked.every(r => checkedUt.has(r.pss_no))
  function toggleUtCheck(pssNo: string) {
    setCheckedUt(prev => { const n = new Set(prev); n.has(pssNo) ? n.delete(pssNo) : n.add(pssNo); return n })
  }
  function toggleUtAll() {
    setCheckedUt(allUtChecked ? new Set() : new Set(visibleUntracked.map(r => r.pss_no)))
  }
  const selectedUtRows = untracked.filter(r => checkedUt.has(r.pss_no))
  const onlyRedeliverySelected = selectedUtRows.length > 0 && selectedUtRows.every(r => r.redelivery)
  const selectedTripRows = selected?.trip_id
    ? rows.filter(row => row.trip_id === selected.trip_id)
    : selected ? [selected] : []

  function formatLoadTonnage(value: number | null | undefined) {
    if (value == null) return '-'
    const tonnage = Math.abs(Number(value))
    if (tonnage < 1) return `${(tonnage * 1000).toLocaleString('id-ID', { maximumFractionDigits: 2 })} kg`
    return `${tonnage.toLocaleString('id-ID', { maximumFractionDigits: 2 })} ton`
  }

  // ── assign trip helpers dihapus — 1 PSS = 1 Trip ID ──────────────────────

  // ── render ────────────────────────────────────────────────────────────────

  return (
    <div className="space-y-4">

      <div>
        {/* ── Header ── */}
        <header className="flex items-center justify-between gap-4 flex-wrap pb-3">
          <div>
            <h1 className="text-3xl font-bold">Shipment Tracking</h1>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            {months.length > 0 && (
              <MonthFilter
                months={months}
                selectedMonth={selectedMonth}
                defaultMonth={defaultMonth}
                onSelectMonth={handleSelectMonth}
                allowRange
              />
            )}
          </div>
        </header>

        {/* ── Main tabs ── */}
        <Tabs
          label="Shipment Tracking"
          value={mainTab}
          onChange={value => setMainTab(value)}
          items={[
            { value: 'untracked', label: 'For Transport Planning', icon: AlertCircle, count: untracked.length, attention: true },
            { value: 'tracking', label: 'List Outbound Deliveries', icon: Truck, count: visibleRows.length },
            // Angka tab = retail yang masih In Transit (perlu update diterima).
            { value: 'retail-in-transit', label: 'Pengiriman Retail', icon: MapPinned, count: retailPending, attention: true },
          ]}
        />
      </div>

      {/* ══════════════════════════════════════════════════════════════════════
          TAB 1 — PSS BELUM DIBUAT SHIPMENT
      ══════════════════════════════════════════════════════════════════════ */}
      {mainTab === 'untracked' && (
        <>
          <div className="flex items-center justify-between flex-wrap gap-3">
            <p className="text-sm text-gray-500">
              PSS dari Outbound yang <strong>belum dibuatkan Shipment Tracking</strong>.
              Pilih satu atau beberapa PSS lalu klik <strong>Buat Shipment</strong>.
            </p>
            <button onClick={loadUntracked} className="text-xs text-indigo-600 hover:underline">
              Refresh
            </button>
          </div>

          {redeliveryRows.length > 0 && (
            <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter PSS">
              {([['all', `Semua (${untracked.length})`], ['redelivery', `Perlu Kirim Ulang (${redeliveryRows.length})`]] as const).map(([key, label]) => (
                <button
                  key={key}
                  onClick={() => setUtFilter(key)}
                  aria-pressed={utFilter === key}
                  className={`rounded-full border px-3 py-1 text-sm font-semibold transition-colors ${utFilter === key ? 'border-red-600 bg-red-600 text-white' : 'border-slate-200 bg-white text-slate-600 hover:border-red-300'}`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}

          <div className="receiving-table-scroll data-list-scroll max-h-[calc(100vh-7.5rem)] overflow-auto rounded-2xl border border-slate-200 bg-white shadow-sm max-h-[calc(100vh-250px)]">
            <table className="w-full min-w-[1100px] text-[14px] font-sans border-collapse">
              <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-50">
                <tr>
                  <th className="w-12 px-4 py-3 text-left text-[14px] font-bold uppercase tracking-wider text-slate-800 whitespace-nowrap">
                    {untracked.length > 0 && (
                      <input type="checkbox" checked={allUtChecked} onChange={toggleUtAll}
                        className="rounded border-border text-text" title="Pilih semua" />
                    )}
                  </th>
                  <th className="min-w-[120px] px-4 py-3 text-left text-[14px] font-bold uppercase tracking-wider text-slate-800 whitespace-nowrap">Doc Date</th>
                  <th className="min-w-[140px] px-4 py-3 text-left text-[14px] font-bold uppercase tracking-wider text-slate-800 whitespace-nowrap">PSS No.</th>
                  <th className="min-w-[200px] px-4 py-3 text-left text-[14px] font-bold uppercase tracking-wider text-slate-800 whitespace-nowrap">Customer</th>
                  <th className="min-w-[180px] px-4 py-3 text-left text-[14px] font-bold uppercase tracking-wider text-slate-800 whitespace-nowrap">Kota Tujuan</th>
                  <th className="min-w-[140px] px-4 py-3 text-left text-[14px] font-bold uppercase tracking-wider text-slate-800 whitespace-nowrap">Promised Date</th>
                  <th className="min-w-[230px] px-4 py-3 text-left text-[14px] font-bold uppercase tracking-wider text-slate-800 whitespace-nowrap">Muatan</th>
                  <th className="min-w-[190px] px-4 py-3 text-left text-[14px] font-bold uppercase tracking-wider text-slate-800 whitespace-nowrap">Status Dokumen</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loadingUT && (
                  <SkeletonRows cols={8} />
                )}
                {!loadingUT && untracked.length === 0 && (
                  <tr>
                    <td colSpan={8} className="px-4 py-10 text-center text-gray-400">
                      <CheckCircle2 className="mx-auto h-8 w-8 text-green-400 mb-2" />
                      Semua PSS sudah dibuatkan Shipment Tracking.
                    </td>
                  </tr>
                )}
                {visibleUntracked.map(r => {
                  const isChecked = checkedUt.has(r.pss_no)
                  return (
                    <tr
                      key={r.id}
                      onClick={() => toggleUtCheck(r.pss_no)}
                      className={`cursor-pointer transition-colors ${isChecked ? 'bg-indigo-50 hover:bg-indigo-100' : 'hover:bg-orange-50'}`}
                    >
                      <td className="px-4 py-3" onClick={e => e.stopPropagation()}>
                        <input type="checkbox" checked={isChecked} onChange={() => toggleUtCheck(r.pss_no)}
                          className="rounded border-gray-300" />
                      </td>
                      <td className="px-4 py-3 text-sm font-medium whitespace-nowrap text-slate-600">{r.document_date ?? '-'}<CarryOverBadge documentDate={r.document_date} selection={selectedMonth} /></td>
                      <td className="px-4 py-3 text-sm font-medium whitespace-nowrap font-medium text-slate-600">{r.pss_no}</td>
                      <td className="px-4 py-3 text-sm font-medium text-slate-600">{r.customer_name ?? '-'}</td>
                      <td className="px-4 py-3 text-sm font-medium whitespace-nowrap text-slate-600">{r.destination_city ?? '-'}</td>
                      <td className="px-4 py-3 text-sm font-medium whitespace-nowrap text-slate-600">{r.promised_delivery_date ?? '-'}</td>
                      <td className="px-4 py-3 text-sm font-medium text-left whitespace-nowrap text-slate-600">
                        {r.total_koli != null ? (
                          <span className={r.incomplete_load_count > 0 ? 'text-orange-600' : 'text-gray-700'}>
                            {Number(r.total_koli).toLocaleString('id-ID')} koli · {formatLoadTonnage(r.total_tonnage)} · {Number(r.total_volume_cbm ?? 0).toLocaleString('id-ID', { maximumFractionDigits: 2 })} m3
                          </span>
                        ) : <span className="text-gray-400">Belum dihitung</span>}
                      </td>
                      <td className="px-4 py-3 text-sm font-medium text-left text-slate-600">
                        {r.redelivery ? (
                          <>
                            <span className="inline-flex rounded-full bg-red-100 px-2 py-0.5 text-xs font-bold text-red-700">PERLU KIRIM ULANG</span>
                            <div className="mt-1 text-xs text-slate-500">{[r.redelivery.failure_reason, r.redelivery.trip_id].filter(Boolean).join(' · ')}</div>
                          </>
                        ) : r.removal ? (
                          // Dikeluarkan dari trip: tampilkan alasannya (Pindah Trip, Perubahan muatan, Batal kirim).
                          <>
                            <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-bold uppercase ${r.removal.reason === 'Batal kirim' ? 'bg-slate-200 text-slate-700' : 'bg-amber-100 text-amber-800'}`}>{r.removal.reason}</span>
                            <div className="mt-1 text-xs text-slate-500" title={r.removal.notes ?? undefined}>{['dari ' + (r.removal.trip_id ?? '-'), r.removal.notes].filter(Boolean).join(' · ')}</div>
                          </>
                        ) : (
                          <span className="inline-flex rounded-full bg-orange-100 px-2 py-0.5 text-xs font-bold text-orange-700">BELUM DIBUAT SHIPMENT</span>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          {/* Floating bar saat ada yang dipilih */}
          {checkedUt.size > 0 && (
            <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-40 bg-indigo-700 text-white rounded-2xl shadow-2xl px-6 py-3 flex items-center gap-4">
              <span className="text-sm font-medium">{checkedUt.size} PSS dipilih</span>
              <button
                onClick={() => setBulkOpen(true)}
                className="bg-white text-indigo-700 font-bold text-sm px-4 py-1.5 rounded-xl hover:bg-indigo-50"
              >
                {onlyRedeliverySelected ? 'Jadwalkan Ulang →' : 'Buat Shipment →'}
              </button>
              {/* SPAB dibuat lebih dulu, sebelum shipment/trip. */}
              <button
                onClick={() => setSpabPss(selectedUtRows.map(row => row.pss_no))}
                className="inline-flex items-center gap-1.5 border border-white/60 text-white font-bold text-sm px-4 py-1.5 rounded-xl hover:bg-white/10"
              >
                <FileText className="h-4 w-4" /> Buat SPAB
              </button>
              <button onClick={() => setCheckedUt(new Set())} className="text-indigo-300 hover:text-white text-xs">
                Batal pilih
              </button>
            </div>
          )}
        </>
      )}

      {/* ══════════════════════════════════════════════════════════════════════
          TAB 2 — TRACKING
      ══════════════════════════════════════════════════════════════════════ */}
      {mainTab === 'tracking' && (
        <>
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <p className="text-sm text-gray-500">
              Daftar <strong>Shipment</strong> Pengiriman.
            </p>
            <div className="flex items-center gap-4 flex-wrap">
            <label className="flex items-center gap-2 text-sm text-gray-600">
              <span>Transporter</span>
              <select
                value={transporterFilter}
                onChange={e => setTransporterFilter(e.target.value)}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm text-slate-700 focus:border-indigo-400 focus:outline-none"
              >
                <option value="">Semua transporter</option>
                {transporterFilter && !transporterOptions.includes(transporterFilter) && (
                  <option value={transporterFilter}>{transporterFilter}</option>
                )}
                {transporterOptions.map(name => <option key={name} value={name}>{name}</option>)}
              </select>
            </label>
            <label className="flex items-center gap-2 text-sm text-gray-600 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={showAllStatuses}
                onChange={e => {
                  const checked = e.target.checked
                  setShowAllStatuses(checked)
                  loadTracking(checked)
                }}
                className="rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
              />
              Tampilkan semua status
            </label>
            </div>
          </div>

          {tmsAvail === false && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
              <strong>Schema TMS belum dijalankan.</strong> Buka Supabase SQL Editor dan jalankan{' '}
              <code className="font-mono bg-amber-100 px-1 rounded">supabase/schema_tms.sql</code>.
            </div>
          )}

          {/* Tabel tracking */}
          <div className="receiving-table-scroll data-list-scroll max-h-[calc(100vh-7.5rem)] overflow-auto rounded-2xl border border-slate-200 bg-white shadow-sm max-h-[calc(100vh-250px)]">
            <table className="w-full min-w-[1100px] text-[14px] font-sans border-collapse">
              <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-50">
                <tr>
                  <th className="min-w-[150px] px-4 py-3 text-left text-[14px] font-bold uppercase tracking-wider text-slate-800 whitespace-nowrap">Trip ID</th>
                  <th className="min-w-[150px] px-4 py-3 text-left text-[14px] font-bold uppercase tracking-wider text-slate-800 whitespace-nowrap">PSS / CD No.</th>
                  <th className="min-w-[130px] px-4 py-3 text-left text-[14px] font-bold uppercase tracking-wider text-slate-800 whitespace-nowrap">Document Date</th>
                  <th className="min-w-[200px] px-4 py-3 text-left text-[14px] font-bold uppercase tracking-wider text-slate-800 whitespace-nowrap">Customer</th>
                  <th className="min-w-[160px] px-4 py-3 text-left text-[14px] font-bold uppercase tracking-wider text-slate-800 whitespace-nowrap">Transporter</th>
                  <th className="min-w-[150px] px-4 py-3 text-left text-[14px] font-bold uppercase tracking-wider text-slate-800 whitespace-nowrap">Driver</th>
                  <th className="min-w-[120px] px-4 py-3 text-center text-[14px] font-bold uppercase tracking-wider text-slate-800 whitespace-nowrap">Status</th>
                  <th className="min-w-[90px] px-4 py-3 text-center text-[14px] font-bold uppercase tracking-wider text-slate-800 whitespace-nowrap">POD</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading && (
                  <SkeletonRows cols={8} />
                )}
                {!loading && rows.length === 0 && tmsAvail !== false && (
                  <tr>
                    <td className="px-4 py-3 text-sm font-medium text-slate-600">
                      Belum ada shipment. Buat dari tab <strong>Belum Dibuat</strong>.
                    </td>
                  </tr>
                )}
                {!loading && rows.length > 0 && visibleRows.length === 0 && (
                  <tr>
                    <td colSpan={8} className="px-4 py-10 text-center text-sm text-slate-400">
                      Tidak ada shipment untuk transporter {transporterFilter}.
                    </td>
                  </tr>
                )}
                {tripGroups.map(group => {
                  const open = !collapsedTrips.has(group.key)
                  const delivered = group.rows.filter(row => row.status === 'Delivered').length
                  const cities = [...new Set(group.rows.map(row => row.destination_city).filter(Boolean))]
                  return (
                  <Fragment key={group.key}>
                  <tr className="bg-[#F5F4F0] hover:bg-[#EFEDE6]">
                    <td colSpan={8} className="px-4 py-2.5">
                      <button
                        type="button"
                        onClick={() => toggleTrip(group.key)}
                        aria-expanded={open}
                        className="flex w-full items-center gap-3 text-left"
                      >
                        <ChevronRight className={`h-4 w-4 shrink-0 text-slate-500 transition-transform duration-200 ${open ? 'rotate-90' : ''}`} aria-hidden="true" />
                        <span className="font-bold text-indigo-900">{group.tripId ?? 'Tanpa Trip'}</span>
                        <span className="text-sm text-slate-500">{group.rows.length} PSS{cities.length ? ` · ${cities.join(', ')}` : ''}</span>
                        <span className="ml-auto flex items-center gap-2 text-xs font-semibold">
                          <span className="text-green-700">{delivered} terkirim</span>
                          {group.rows.length - delivered > 0 && <span className="text-orange-700">{group.rows.length - delivered} berjalan</span>}
                        </span>
                      </button>
                    </td>
                  </tr>
                  {open && group.rows.map(r => (
                  <tr
                    key={r.id}
                    onClick={() => setSelected(r)}
                    className="row-reveal cursor-pointer hover:bg-blue-50"
                  >
                    <td className="px-4 py-3 pl-11 text-xs whitespace-nowrap text-slate-400">{r.trip_id ?? '-'}</td>
                    <td className="px-4 py-3 text-sm font-medium whitespace-nowrap font-medium text-slate-600">
                      {r.pss_no ?? (r.crossdocking_id != null ? `CD-${r.crossdocking_id}` : '-')}
                    </td>
                    <td className="px-4 py-3 text-sm font-medium whitespace-nowrap text-slate-600">{r.document_date ?? '-'}<CarryOverBadge documentDate={r.document_date} selection={selectedMonth} /></td>
                    <td className="px-4 py-3 text-sm font-medium text-slate-600">{r.customer_name ?? '-'}</td>
                    <td className="px-4 py-3 text-sm font-medium text-slate-600">
                      <div>{transporterLabel(r)}</div>
                      {r.transporter_service_model && <div className="text-gray-400">{r.transporter_service_model}</div>}
                      {!r.transporter_name && r.notes?.match(/Nopol: ([^|]+)/)?.[1] && (
                        <div className="text-gray-400 font-medium text-xs">{r.notes.match(/Nopol: ([^|]+)/)?.[1]?.trim()}</div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-sm font-medium text-slate-600">
                      <div>{r.driver_name ?? (r.notes?.match(/Driver: ([^|]+)/)?.[1]?.trim()) ?? '-'}</div>
                      {(r as any).helper_name && <div className="text-gray-400">{(r as any).helper_name}</div>}
                      {!r.driver_name && r.notes?.match(/Tipe: ([^|]+)/)?.[1] && (
                        <div className="text-gray-400">{r.notes.match(/Tipe: ([^|]+)/)?.[1]?.trim()}</div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-sm font-medium text-center text-slate-600">
                      <span className={`text-xs rounded-full px-2 py-0.5 font-medium ${statusBadge(r.status)}`}>
                        {r.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-center" onClick={e => e.stopPropagation()}>
                      {r.status === 'Failed Delivery' ? <span className="text-gray-400">-</span> : <button
                        onClick={() => setPodShipment(r)}
                        title={r.status === 'Delivered' ? 'Lihat / Edit POD' : 'Input POD & Konfirmasi Delivered'}
                        className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors ${
                          r.status === 'Delivered'
                            ? 'bg-green-100 text-green-700 hover:bg-green-200'
                            : 'bg-gray-100 text-gray-600 hover:bg-indigo-100 hover:text-indigo-700'
                        }`}
                      >
                        <PackageCheck className="h-3.5 w-3.5" />
                        {r.status === 'Delivered' ? 'POD' : 'Terima'}
                      </button>}
                    </td>
                  </tr>
                  ))}
                  </Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
        </>
      )}

      {/* ── Panels ── */}
      {mainTab === 'retail-in-transit' && (
        <>
          <div className="flex items-center justify-end gap-3 flex-wrap">
            <div className="flex items-center gap-4 flex-wrap">
              <label className="flex items-center gap-2 text-sm text-gray-600">
                <span>Status</span>
                <select
                  value={retailStatus}
                  onChange={e => setRetailStatus(e.target.value)}
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm text-slate-700 focus:border-indigo-400 focus:outline-none"
                >
                  <option value="">Semua status ({retailInTransit.length})</option>
                  {retailStatus && !retailStatusOptions.includes(retailStatus) && <option value={retailStatus}>{retailStatus}</option>}
                  {retailStatusOptions.map(status => (
                    <option key={status} value={status}>
                      {status} ({retailInTransit.filter(row => row.status === status).length})
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex items-center gap-2 text-sm text-gray-600">
                <span>Vendor</span>
                <select
                  value={retailVendor}
                  onChange={e => setRetailVendor(e.target.value)}
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm text-slate-700 focus:border-indigo-400 focus:outline-none"
                >
                  <option value="">Semua vendor ({retailInTransit.length})</option>
                  {retailVendor && !retailVendorOptions.includes(retailVendor) && (
                    <option value={retailVendor}>{retailVendor}</option>
                  )}
                  {retailVendorOptions.map(name => (
                    <option key={name} value={name}>
                      {name} ({retailInTransit.filter(row => transporterLabel(row) === name).length})
                    </option>
                  ))}
                </select>
              </label>
              <a
                href={`/print/rekap-resi?month=${isMonth(selectedMonth) ? selectedMonth : defaultMonth}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-[14px] font-semibold text-slate-700 hover:bg-slate-50"
              >
                <Printer className="h-4 w-4" /> Cetak Rekap Resi
              </a>
              <button
                onClick={() => loadRetailInTransit(selectedMonth)}
                className="text-[14px] font-semibold text-brand-primary hover:underline"
              >
                Refresh
              </button>
            </div>
          </div>
          <div className="receiving-table-scroll data-list-scroll overflow-auto rounded-2xl border border-slate-200 bg-white shadow-xs max-h-[calc(100vh-250px)]">
            {/* 7 kolom ringkas: data yang berkaitan ditumpuk (PSS+tanggal, customer+kota, vendor+resi) agar muat tanpa geser ke samping. */}
            {/* Lebar dibagi proporsional agar kolom Customer tidak menelan sisa layar (banyak ruang kosong). */}
            <table className="w-full min-w-[1000px] table-fixed text-[14px] font-sans border-collapse">
              <colgroup>
                <col style={{ width: '12%' }} />
                <col style={{ width: '26%' }} />
                <col style={{ width: '21%' }} />
                <col style={{ width: '10%' }} />
                <col style={{ width: '11%' }} />
                <col style={{ width: '9%' }} />
                <col style={{ width: '11%' }} />
              </colgroup>
              <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-50">
                <tr className="text-[12px] font-bold uppercase tracking-wider text-slate-600">
                  <th className="px-4 py-2.5 text-left">PSS<span className="block font-medium normal-case tracking-normal text-slate-400">Tgl dokumen</span></th>
                  <th className="px-4 py-2.5 text-left">Customer<span className="block font-medium normal-case tracking-normal text-slate-400">Kota tujuan</span></th>
                  <th className="px-4 py-2.5 text-left">Vendor<span className="block font-medium normal-case tracking-normal text-slate-400">Nomor resi</span></th>
                  <th className="px-4 py-2.5 text-left">Serah terima<span className="block font-medium normal-case tracking-normal text-slate-400">ke vendor</span></th>
                  <th className="px-4 py-2.5 text-right">Biaya<span className="block font-medium normal-case tracking-normal text-slate-400">pengiriman</span></th>
                  <th className="px-4 py-2.5 text-center">Status</th>
                  <th className="px-4 py-2.5 text-center">Penerimaan</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loadingRetail && (
                  <SkeletonRows cols={7} />
                )}
                {!loadingRetail && visibleRetail.length === 0 && (
                  <tr>
                    <td colSpan={7} className="px-4 py-10 text-center text-[14px] font-medium text-slate-400">
                      {retailVendor || retailStatus ? 'Tidak ada pengiriman retail untuk filter ini.' : 'Belum ada pengiriman Retail di bulan ini.'}
                    </td>
                  </tr>
                )}
                {visibleRetail.map(r => (
                  <tr
                    key={r.id}
                    onClick={() => setSelected(r)}
                    className="group cursor-pointer align-top transition-colors hover:bg-orange-50/70"
                  >
                    <td className="px-4 py-3">
                      <div className="whitespace-nowrap font-mono text-[13px] font-semibold text-slate-900">{r.pss_no ?? (r.crossdocking_id ? `CD-${r.crossdocking_id}` : '-')}</div>
                      <div className="mt-0.5 text-[12px] text-slate-500">{r.document_date ?? '-'}<CarryOverBadge documentDate={r.document_date} selection={selectedMonth} /></div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-semibold leading-snug text-slate-800">{r.customer_name ?? '-'}</div>
                      <div className={`mt-0.5 text-[12px] ${r.destination_city ? 'text-slate-500' : 'text-amber-700'}`}>{r.destination_city ?? 'Kota belum diisi'}</div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="truncate font-semibold text-slate-700" title={transporterLabel(r)}>{transporterLabel(r)}</div>
                      <div className={`mt-0.5 truncate font-mono text-[12px] ${r.no_resi ? 'text-slate-600' : 'font-sans text-amber-700'}`}>{r.no_resi ?? 'Resi belum ada'}</div>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-slate-600">
                      {r.dispatch_time ? (
                        <>
                          <div>{new Date(r.dispatch_time).toLocaleDateString('id-ID', { timeZone: 'Asia/Jakarta', day: '2-digit', month: 'short' })}</div>
                          <div className="mt-0.5 text-[12px] text-slate-500">{new Date(r.dispatch_time).toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit' })}</div>
                        </>
                      ) : '-'}
                    </td>
                    <td className={`px-4 py-3 text-right whitespace-nowrap tabular-nums ${r.total_biaya_eksternal ? 'font-semibold text-slate-800' : 'text-slate-400'}`}>
                      {formatRupiah(r.total_biaya_eksternal)}
                    </td>
                    <td className="px-4 py-3 text-center whitespace-nowrap">
                      <span className={`inline-block rounded-full px-2.5 py-0.5 text-[12px] font-semibold ${statusBadge(r.status)}`}>
                        {r.status ?? '-'}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-center whitespace-nowrap" onClick={e => e.stopPropagation()}>
                      {r.status === 'In Transit' ? (
                        <button
                          onClick={() => setPodShipment(r)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-green-100 px-3 py-1.5 text-[13px] font-semibold text-green-700 hover:bg-green-200 transition-colors shadow-xs"
                        >
                          <PackageCheck className="h-4 w-4" /> Terima
                        </button>
                      ) : r.delivery_time ? (
                        <span className="text-[13px] font-medium text-slate-600">
                          {new Date(r.delivery_time).toLocaleDateString('id-ID', { timeZone: 'Asia/Jakarta', day: '2-digit', month: 'short', year: 'numeric' })}
                        </span>
                      ) : (
                        <span className="text-[13px] text-slate-400">-</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}


      {(selected || adding) && (
        <ShipmentTMSPanel
          shipment={selected}
          relatedShipments={selected ? selectedTripRows : undefined}
          prefillPss={prefillPss}
          onClose={() => { setSelected(null); setAdding(false); setPrefillPss(null) }}
          onOpenSpab={pssNos => { setSelected(null); setAdding(false); setPrefillPss(null); setSpabPss(pssNos) }}
          onSaved={() => {
            // Tetap di tab yang sedang dibuka, agar bisa lanjut membuat trip untuk PSS lain.
            setSelected(null); setAdding(false); setPrefillPss(null)
            loadTracking(); loadUntracked(); loadRetailInTransit()
          }}
        />
      )}
      {podShipment && (
        <PodPanel
          shipment={podShipment}
          onClose={() => setPodShipment(null)}
          onSaved={() => { setPodShipment(null); loadTracking(); loadRetailInTransit() }}
        />
      )}
      {bulkOpen && selectedUtRows.length > 0 && (
        <BulkShipmentPanel
          selectedPss={selectedUtRows}
          onClose={() => setBulkOpen(false)}
          onSaved={() => {
            setBulkOpen(false); setCheckedUt(new Set()); loadUntracked(); loadTracking(); loadRetailInTransit()
          }}
        />
      )}
      {spabPss && spabPss.length > 0 && (
        <SpabDialog pssNos={spabPss} onClose={() => setSpabPss(null)} />
      )}
    </div>
  )
}
