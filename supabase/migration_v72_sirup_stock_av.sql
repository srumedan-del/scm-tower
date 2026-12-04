-- v72: snapshot laporan SIRUP "StockAvCabang" (stok + intransit + rata-rata penjualan per SKU cabang).
-- Dipakai Forecast: kolom Intransit di form permintaan dan posisi stok di Early warning.
-- Diisi job SIRUP 07.00 (scripts/sirup-opname/fetch-sirup.cjs); satu snapshot per tanggal (ambil ulang menimpa).

create table if not exists public.sirup_stock_av (
  id bigint generated always as identity primary key,
  snapshot_date date not null,
  cab text,
  sku text not null,
  prod_name text,
  prod_kat text,
  stok_ng numeric not null default 0,
  stok_ed numeric not null default 0,
  stok_consumable numeric not null default 0,
  stok_intransit numeric not null default 0,
  stok_total numeric not null default 0,
  avg_sales_3 numeric,
  avg_sales_6 numeric,
  avg_sales_12 numeric,
  source_file text,
  uploaded_by text,
  created_at timestamptz not null default now(),
  unique (snapshot_date, sku)
);

comment on table public.sirup_stock_av is 'Snapshot laporan SIRUP StockAvCabang per tanggal; stok_intransit = kiriman pusat yang belum diterima cabang.';

create index if not exists sirup_stock_av_date_idx on public.sirup_stock_av (snapshot_date);

alter table public.sirup_stock_av enable row level security;
drop policy if exists scm_access_only on public.sirup_stock_av;
create policy scm_access_only on public.sirup_stock_av as restrictive for all to authenticated
  using ((select public.is_scm_user())) with check ((select public.is_scm_user()));
