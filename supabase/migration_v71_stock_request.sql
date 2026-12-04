-- v71: Permintaan ke Pusat (form F-SRU-SCMP-18 "Form PO Permintaan Barang").
-- Cabang mencatat permintaan stok ke pusat; realisasi dihitung dari penerimaan (receiving_detail)
-- dengan kode item persis sama (-N <> -N-E) dan posting_date >= tanggal permintaan, FIFO per item.
-- Permintaan lama tidak di-backfill: data mulai dari permintaan baru.

create table if not exists public.stock_request (
  id bigint generated always as identity primary key,
  order_no text not null unique,
  order_date date not null,
  periode text,
  cabang text not null default 'SRU MEDAN',
  divisi text not null default 'SCM',
  requested_by text,
  checked_by text,
  approved_by text,
  notes text,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.stock_request_line (
  id bigint generated always as identity primary key,
  request_id bigint not null references public.stock_request(id) on delete cascade,
  line_no int not null default 1,
  sku_code text not null,
  item_name text,
  uom text,
  qty_requested numeric not null check (qty_requested > 0),
  avg3_snapshot numeric,
  stock_snapshot numeric,
  intransit_snapshot numeric,
  keterangan text,
  closed_qty numeric not null default 0 check (closed_qty >= 0),
  closed_reason text,
  created_at timestamptz not null default now()
);

comment on table public.stock_request is 'Permintaan stok cabang ke pusat (form F-SRU-SCMP-18).';
comment on column public.stock_request_line.sku_code is 'Kode item persis seperti di NAV/receiving; varian -N dan -N-E adalah SKU berbeda.';
comment on column public.stock_request_line.closed_qty is 'Qty yang ditutup manual (dibatalkan pusat), tidak dihitung sebagai gap.';

create index if not exists stock_request_order_date_idx on public.stock_request (order_date);
create index if not exists stock_request_line_request_idx on public.stock_request_line (request_id);
create index if not exists stock_request_line_sku_idx on public.stock_request_line (sku_code);

alter table public.stock_request enable row level security;
drop policy if exists scm_access_only on public.stock_request;
create policy scm_access_only on public.stock_request as restrictive for all to authenticated
  using ((select public.is_scm_user())) with check ((select public.is_scm_user()));

alter table public.stock_request_line enable row level security;
drop policy if exists scm_access_only on public.stock_request_line;
create policy scm_access_only on public.stock_request_line as restrictive for all to authenticated
  using ((select public.is_scm_user())) with check ((select public.is_scm_user()));
