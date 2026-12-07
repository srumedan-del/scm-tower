-- v73: POGA ekspedisi dari NAV untuk laporan "Rekapan PQ Ekspedisi".
-- Kolom NAV diisi scripts/nav-sync (langkah poga, upsert per poga_no); kolom manual diisi user di portal
-- dan tidak pernah ditimpa oleh sinkronisasi.

create table if not exists public.freight_po (
  poga_no text primary key,
  -- dari NAV
  vendor_no text not null,
  vendor_name text,
  location_code text,
  document_date date not null,
  nav_status text,
  amount numeric not null default 0,
  amount_incl_vat numeric not null default 0,
  received_not_invoiced numeric,
  pq_no text,
  ppr_no text,
  ppr_date date,
  lines jsonb not null default '[]'::jsonb,
  synced_at timestamptz not null default now(),
  -- diisi user
  trip_no_manual text,
  pa_no text,
  pa_date date,
  remarks text,
  spab_manual jsonb not null default '{}'::jsonb,
  updated_by text,
  updated_at timestamptz,
  created_at timestamptz not null default now()
);

comment on table public.freight_po is 'POGA ekspedisi (trucking) Medan dari NAV, dipasangkan dengan trip untuk Rekapan PQ Ekspedisi.';
comment on column public.freight_po.trip_no_manual is 'Trip yang dipilih user bila pencocokan otomatis salah; "-" = sengaja tanpa trip.';
comment on column public.freight_po.spab_manual is 'SPAB yang dibuat di luar portal, per nomor PSS: {"PSS-...": "0xxxx/SPAB/..."}';

create index if not exists freight_po_document_date_idx on public.freight_po (document_date);

alter table public.freight_po enable row level security;
drop policy if exists scm_access_only on public.freight_po;
create policy scm_access_only on public.freight_po as restrictive for all to authenticated
  using ((select public.is_scm_user())) with check ((select public.is_scm_user()));
