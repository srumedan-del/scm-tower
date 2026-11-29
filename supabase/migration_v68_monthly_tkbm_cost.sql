-- v68: realisasi biaya TKBM/SPSI bulanan (customer yang membayar TKBM flat per bulan).
-- Diinput manual di Shipment Cost; boleh ditautkan ke satu PSS atau tanpa PSS.
-- Terpisah dari biaya per PSS agar total biaya per shipment tidak terdistorsi.

create table if not exists public.monthly_tkbm_cost (
  id bigint generated always as identity primary key,
  period date not null check (extract(day from period) = 1),
  customer_code text,
  customer_name text not null,
  amount numeric not null check (amount > 0),
  shipment_id bigint references public.shipment_tracking(id) on delete set null,
  pss_no text,
  invoice_no text,
  payment_date date,
  notes text,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.monthly_tkbm_cost is 'Biaya TKBM/SPSI bulanan per customer (manual). period = tanggal 1 bulan biaya.';
comment on column public.monthly_tkbm_cost.shipment_id is 'PSS acuan (opsional). Biaya tidak ditambahkan ke total biaya PSS tersebut.';

create index if not exists monthly_tkbm_cost_period_idx on public.monthly_tkbm_cost (period);

alter table public.monthly_tkbm_cost enable row level security;
drop policy if exists scm_access_only on public.monthly_tkbm_cost;
create policy scm_access_only on public.monthly_tkbm_cost as restrictive for all to authenticated
  using ((select public.is_scm_user())) with check ((select public.is_scm_user()));
