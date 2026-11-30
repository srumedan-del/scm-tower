-- v68: arsip PDF berita acara stock opname yang sudah ditandatangani lengkap, per sesi opname.
-- File disimpan di bucket privat pod-documents, folder opname/<session_id>/.

alter table public.stock_opname_session
  add column if not exists signed_pdf_path text,
  add column if not exists signed_pdf_uploaded_at timestamptz,
  add column if not exists signed_pdf_uploaded_by text;

comment on column public.stock_opname_session.signed_pdf_path is 'Path PDF berita acara bertanda tangan lengkap di bucket pod-documents.';
