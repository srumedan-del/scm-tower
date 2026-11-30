'use client'

import { useRef, useState } from 'react'
import { FileCheck2, Loader2, Upload, X } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { confirmAction, notify } from '@/lib/feedback'
import { confirmSignedPdf, createSignedPdfUpload, getSignedPdfUrl, removeSignedPdf, type OpnameSession } from './actions'

const MAX_MB = 20
const fmt = (iso: string) => new Date(iso).toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Jakarta' })

/** Upload / lihat PDF berita acara yang sudah ditandatangani lengkap untuk satu sesi opname. */
export function SignedPdfCell({ session, onChanged }: { session: OpnameSession; onChanged: () => void }) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)

  async function upload(file: File) {
    if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) return notify.error('Bukan file PDF', 'Pilih berita acara dalam format PDF.')
    if (file.size > MAX_MB * 1024 * 1024) return notify.error('File terlalu besar', `Maksimal ${MAX_MB} MB.`)
    setBusy(true)
    try {
      const target = await createSignedPdfUpload(session.id)
      const { error } = await supabase.storage.from(target.bucket).uploadToSignedUrl(target.path, target.token, file, { contentType: 'application/pdf' })
      if (error) throw new Error(error.message)
      await confirmSignedPdf(session.id, target.path)
      notify.success(session.signed_pdf_path ? 'PDF bertanda tangan diganti' : 'PDF bertanda tangan diunggah')
      onChanged()
    } catch (error: any) {
      notify.error('Gagal mengunggah', error.message)
    } finally {
      setBusy(false)
      if (inputRef.current) inputRef.current.value = ''
    }
  }

  async function view() {
    // Buka tab dulu (masih dalam klik) agar tidak diblokir popup blocker, lalu arahkan ke URL bertanda tangan.
    const tab = window.open('', '_blank')
    try {
      const url = await getSignedPdfUrl(session.id)
      if (!url) throw new Error('PDF tidak ditemukan')
      if (tab) tab.location.href = url
      else window.location.href = url
    } catch (error: any) {
      tab?.close()
      notify.error('Gagal membuka PDF', error.message)
    }
  }

  async function remove() {
    if (!(await confirmAction({ title: 'Hapus PDF bertanda tangan?', message: 'File PDF sesi ini dihapus dari arsip. Berita acara bisa diunggah ulang.', confirmLabel: 'Hapus', tone: 'danger' }))) return
    setBusy(true)
    try { await removeSignedPdf(session.id); notify.success('PDF dihapus'); onChanged() } catch (error: any) { notify.error('Gagal menghapus', error.message) } finally { setBusy(false) }
  }

  return (
    <div className="flex items-center justify-center gap-1">
      <input ref={inputRef} type="file" accept="application/pdf,.pdf" className="hidden" onChange={event => { const file = event.target.files?.[0]; if (file) void upload(file) }} />
      {session.signed_pdf_path ? (
        <>
          <button type="button" onClick={view} disabled={busy} className="inline-flex items-center gap-1.5 rounded-lg border border-green-200 bg-green-50 px-2.5 py-1.5 text-xs font-semibold text-green-700 hover:bg-green-100" title={session.signed_pdf_uploaded_at ? `Diunggah ${fmt(session.signed_pdf_uploaded_at)}${session.signed_pdf_uploaded_by ? ` oleh ${session.signed_pdf_uploaded_by}` : ''}` : undefined}>
            <FileCheck2 className="h-4 w-4" aria-hidden="true" /> Lihat PDF
          </button>
          <button type="button" onClick={() => inputRef.current?.click()} disabled={busy} aria-label="Ganti PDF" title="Ganti PDF" className="rounded-lg border border-slate-200 px-2 py-1.5 text-slate-500 hover:bg-slate-50">
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Upload className="h-4 w-4" aria-hidden="true" />}
          </button>
          <button type="button" onClick={remove} disabled={busy} aria-label="Hapus PDF" title="Hapus PDF" className="rounded-lg border border-slate-200 px-2 py-1.5 text-slate-400 hover:bg-red-50 hover:text-red-700">
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </>
      ) : (
        <button type="button" onClick={() => inputRef.current?.click()} disabled={busy} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Upload className="h-4 w-4" aria-hidden="true" />}
          {busy ? 'Mengunggah…' : 'Upload PDF'}
        </button>
      )}
    </div>
  )
}
