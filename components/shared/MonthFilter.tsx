'use client'

import { useState, useRef, useEffect } from 'react'
import { Calendar, ChevronDown, Check, Filter } from 'lucide-react'
import { DATA_START_MONTH, isArchiveMonth, monthSelectionLabel, previousMonth } from '@/lib/data-period'

type Props = {
  months: string[]
  selectedMonth: string
  defaultMonth: string
  onSelectMonth: (month: string) => void
  /** Tampilkan tombol "2 bulan terakhir" (pilihan rentang "YYYY-MM~YYYY-MM"); hanya untuk halaman yang mendukungnya. */
  allowRange?: boolean
}

export default function MonthFilter({
  months,
  selectedMonth,
  defaultMonth,
  onSelectMonth,
  allowRange = false,
}: Props) {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)

  const formatMonthLabel = (m: string) => monthSelectionLabel(m)
  const lastMonth = defaultMonth ? previousMonth(defaultMonth) : ''
  const activeMonths = months.filter(m => !isArchiveMonth(m))
  const archiveMonths = months.filter(m => isArchiveMonth(m))
  const quickOptions = [
    { value: defaultMonth, label: 'Bulan ini' },
    { value: lastMonth, label: 'Bulan lalu' },
    ...(allowRange ? [{ value: `${lastMonth}~${defaultMonth}`, label: '2 bulan terakhir' }] : []),
    { value: 'all', label: 'Semua' },
  ].filter(option => option.value && (option.value === 'all' || option.value.includes('~') || months.includes(option.value)))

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
      <button
        type="button"
        ref={triggerRef}
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        className="flex h-10 items-center gap-2 rounded-xl border border-gray-200 bg-white px-3.5 text-sm font-semibold text-slate-700 shadow-xs transition-colors hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
      >
        <Calendar className="h-4 w-4 text-slate-500" />
        <span>{formatMonthLabel(selectedMonth)}</span>
        <ChevronDown className="h-3 w-3 text-slate-500" />
      </button>

      {selectedMonth !== defaultMonth && (
        <button
          type="button"
          onClick={() => onSelectMonth(defaultMonth)}
          className="flex h-10 items-center gap-1.5 rounded-xl border border-gray-200 bg-white px-3 text-xs font-semibold text-slate-500 transition-colors hover:border-red-200 hover:bg-red-50 hover:text-red-600"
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
                  onClick={() => {
                    onSelectMonth(option.value)
                    setOpen(false)
                  }}
                  aria-pressed={selectedMonth === option.value}
                  className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                    selectedMonth === option.value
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
            {[...activeMonths, ...archiveMonths].map((m, index) => {
              const label = formatMonthLabel(m)
              const isChecked = selectedMonth === m
              return (
                <div key={m}>
                {index === activeMonths.length && (
                  <div className="mt-1 border-t border-gray-100 px-3 pb-1 pt-2 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    Arsip · sebelum {formatMonthLabel(DATA_START_MONTH)}
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => {
                    onSelectMonth(m)
                    setOpen(false)
                  }}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-gray-50 text-xs font-medium text-slate-700"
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
                  {m === defaultMonth && (
                    <span className="ml-auto text-[10px] font-bold text-indigo-600 bg-indigo-50 px-1.5 py-0.5 rounded">
                      Berjalan
                    </span>
                  )}
                  {isArchiveMonth(m) && (
                    <span className="ml-auto text-[10px] font-bold text-slate-500 bg-slate-100 px-1.5 py-0.5 rounded">
                      Arsip
                    </span>
                  )}
                </button>
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
