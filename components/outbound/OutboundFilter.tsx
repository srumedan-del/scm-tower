'use client'
import { wibToday } from '@/lib/wib-time'

import { useRouter, useSearchParams } from 'next/navigation'
import { useCallback, useState, useRef, useEffect } from 'react'
import { Calendar, ChevronDown, Filter, Check, Search, X } from 'lucide-react'
import { DATA_START_MONTH, isArchiveMonth, monthSelectionLabel, previousMonth, writeMonthCookie } from '@/lib/data-period'

type Props = {
  months: string[]
  defaultMonth?: string
  /** Bulan yang sedang dipakai server saat URL tanpa ?month= (dari cookie pilihan terakhir). [] = Semua. */
  activeMonths?: string[]
  /** Kotak cari customer (Outbound); Receiving tidak memakainya. */
  showCustomerSearch?: boolean
}

export default function OutboundFilter({ months, defaultMonth, activeMonths, showCustomerSearch = true }: Props) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const [open, setOpen] = useState(false)
  const [customerSearch, setCustomerSearch] = useState('')
  const triggerRef = useRef<HTMLDivElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)

  const urlSelected = searchParams.getAll('month')
  const effectiveDefault = defaultMonth || wibToday().slice(0, 7)
  // Tanpa ?month= server memakai pilihan terakhir (cookie); tampilkan pilihan itu.
  const rawSelected = urlSelected.length > 0
    ? urlSelected
    : activeMonths && !(activeMonths.length === 1 && activeMonths[0] === effectiveDefault)
      ? (activeMonths.length ? activeMonths : ['all'])
      : []
  const isAll = rawSelected.length === 1 && rawSelected[0] === 'all'
  const selected = isAll ? [] : rawSelected.length > 0 ? rawSelected : [effectiveDefault]
  const selectedSet = new Set(selected)
  const customer = searchParams.get('customer')?.trim() ?? ''

  const updateUrl = useCallback((newSelected: string[]) => {
    // Simpan pilihan untuk halaman lain (Shipment, dst.) selama sesi browser.
    const sorted = [...newSelected].sort()
    writeMonthCookie(
      sorted.length === 0 ? null
        : sorted[0] === 'all' ? 'all'
        : sorted.length === 1 ? sorted[0]
        : `${sorted[0]}~${sorted[sorted.length - 1]}`,
      effectiveDefault,
    )
    const params = new URLSearchParams(searchParams.toString())
    params.delete('month')
    newSelected.forEach((m) => params.append('month', m))
    const qs = params.toString()
    router.push(qs ? `?${qs}` : '?', { scroll: false })
  }, [router, searchParams, effectiveDefault])

  const toggleMonth = useCallback((m: string) => {
    if (isAll) {
      updateUrl([m])
      return
    }
    const current = selected.includes(m)
      ? selected.filter((v) => v !== m)
      : [...selected, m]
    updateUrl(current.length === 0 ? ['all'] : current)
  }, [isAll, selected, updateUrl])

  const selectAll = useCallback(() => {
    updateUrl(['all'])
    setOpen(false)
  }, [updateUrl])

  const selectCurrentMonth = useCallback(() => {
    updateUrl([effectiveDefault])
    setOpen(false)
  }, [updateUrl, effectiveDefault])

  const lastMonth = previousMonth(effectiveDefault)
  const selectMonths = useCallback((values: string[]) => {
    updateUrl(values)
    setOpen(false)
  }, [updateUrl])
  const sameSelection = (values: string[]) =>
    !isAll && values.length === selected.length && values.every(v => selectedSet.has(v))
  const quickOptions = [
    { label: 'Bulan ini', active: sameSelection([effectiveDefault]), onClick: selectCurrentMonth },
    ...(months.includes(lastMonth) ? [
      { label: 'Bulan lalu', active: sameSelection([lastMonth]), onClick: () => selectMonths([lastMonth]) },
      { label: '2 bulan terakhir', active: sameSelection([lastMonth, effectiveDefault]), onClick: () => selectMonths([lastMonth, effectiveDefault]) },
    ] : []),
    { label: 'Semua', active: isAll, onClick: () => selectAll() },
  ]
  const activeList = months.filter(m => !isArchiveMonth(m))
  const archiveList = months.filter(m => isArchiveMonth(m))

  const clearAll = useCallback(() => {
    updateUrl([])
    setOpen(false)
  }, [updateUrl])

  const formatMonthLabel = (m: string) => {
    const [year, month] = m.split('-')
    return new Date(Number(year), Number(month) - 1).toLocaleDateString('id-ID', {
      month: 'long',
      year: 'numeric',
    })
  }

  const getButtonLabel = () => {
    if (isAll) return monthSelectionLabel('all')
    if (selected.length === 1) return formatMonthLabel(selected[0])
    if (selected.length > 1) return `${selected.length} bulan`
    return 'Pilih Bulan'
  }

  const updateCustomer = useCallback((value: string) => {
    const params = new URLSearchParams(searchParams.toString())
    params.delete('customer')
    if (value) params.set('customer', value)
    const qs = params.toString()
    router.replace(qs ? `?${qs}` : '?', { scroll: false })
  }, [router, searchParams])

  useEffect(() => {
    setCustomerSearch(customer)
  }, [customer])

  useEffect(() => {
    const normalized = customerSearch.trim()
    if (normalized === customer) return

    const timeoutId = window.setTimeout(() => updateCustomer(normalized), 300)
    return () => window.clearTimeout(timeoutId)
  }, [customer, customerSearch, updateCustomer])

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (
        popoverRef.current &&
        !popoverRef.current.contains(e.target as Node) &&
        triggerRef.current &&
        !triggerRef.current.contains(e.target as Node)
      ) {
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  return (
    <div className="relative inline-flex items-center gap-2">
      {showCustomerSearch && <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
        <input
          type="search"
          value={customerSearch}
          onChange={(event) => setCustomerSearch(event.target.value)}
          placeholder="Cari customer..."
          aria-label="Cari berdasarkan nama customer"
          className="w-48 rounded-lg border border-gray-300 bg-white py-1.5 pl-9 pr-8 text-sm text-gray-700 shadow-sm outline-none placeholder:text-gray-400 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
        />
        {customerSearch && (
          <button
            type="button"
            onClick={() => {
              setCustomerSearch('')
              updateCustomer('')
            }}
            aria-label="Hapus pencarian customer"
            className="absolute right-2 top-1/2 -translate-y-1/2 rounded text-gray-400 hover:text-gray-700"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>}
      <div
        ref={triggerRef}
        onClick={() => setOpen(!open)}
        className="flex items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 shadow-sm cursor-pointer hover:bg-gray-50"
      >
        <Calendar className="h-4 w-4 text-gray-500" />
        <span>{getButtonLabel()}</span>
        <ChevronDown className="h-3 w-3 text-gray-400" />
      </div>

      {rawSelected.length > 0 && (
        <button
          onClick={clearAll}
          className="flex items-center gap-1.5 rounded-md border border-gray-200 bg-gray-50 px-2.5 py-1.5 text-xs font-medium text-gray-600 hover:bg-red-50 hover:text-red-600 hover:border-red-200 transition-colors"
        >
          <Filter className="h-3 w-3 rotate-180" />
          Reset
        </button>
      )}

      {open && (
        <div
          ref={popoverRef}
          className="lux-popover fixed z-50 bg-white border border-gray-200 rounded-lg shadow-xl"
          style={{
            top: `${(triggerRef.current?.getBoundingClientRect().bottom ?? 0) + 4}px`,
            left: `${Math.max(8, Math.min((triggerRef.current?.getBoundingClientRect().left ?? 0), window.innerWidth - Math.max(triggerRef.current?.getBoundingClientRect().width ?? 0, 260) - 8))}px`,
            minWidth: `${Math.max(triggerRef.current?.getBoundingClientRect().width ?? 0, 260)}px`,
            maxHeight: '340px',
            overflowY: 'auto',
          }}
        >
          <div className="border-b border-gray-100 bg-slate-50 p-2.5">
            <span className="text-xs font-bold text-gray-600 uppercase tracking-wider">Periode Bulan</span>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {quickOptions.map(option => (
                <button
                  key={option.label}
                  type="button"
                  onClick={option.onClick}
                  aria-pressed={option.active}
                  className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                    option.active
                      ? 'border-indigo-600 bg-indigo-600 text-white'
                      : 'border-slate-200 bg-white text-slate-600 hover:border-indigo-300 hover:text-indigo-700'
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
          <div className="py-1">
            {[...activeList, ...archiveList].map((m, index) => {
              const label = formatMonthLabel(m)
              const isChecked = !isAll && selectedSet.has(m)
              return (
                <div key={m}>
                {index === activeList.length && (
                  <div className="mt-1 border-t border-gray-100 px-3 pb-1 pt-2 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    Arsip · sebelum {formatMonthLabel(DATA_START_MONTH)}
                  </div>
                )}
                <label
                  onClick={() => toggleMonth(m)}
                  className="flex items-center gap-2 px-3 py-2 cursor-pointer hover:bg-gray-50 text-xs font-medium text-slate-700"
                >
                  <div
                    className={`flex h-4 w-4 items-center justify-center border rounded ${
                      isChecked
                        ? 'bg-indigo-600 border-indigo-600 text-white'
                        : 'border-gray-300'
                    }`}
                  >
                    {isChecked && <Check className="h-3 w-3" />}
                  </div>
                  <span>{label}</span>
                  {m === effectiveDefault && (
                    <span className="ml-auto text-[10px] font-bold text-indigo-600 bg-indigo-50 px-1.5 py-0.5 rounded">
                      Berjalan
                    </span>
                  )}
                  {isArchiveMonth(m) && (
                    <span className="ml-auto text-[10px] font-bold text-slate-500 bg-slate-100 px-1.5 py-0.5 rounded">
                      Arsip
                    </span>
                  )}
                </label>
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
