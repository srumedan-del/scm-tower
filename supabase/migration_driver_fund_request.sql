-- Pengajuan dana driver per trip (uang jalan: BBM, tol, uang makan, hotel, parkir, TKBM).
create table if not exists public.driver_fund_request (
  id bigint generated always as identity primary key,
  request_no text not null unique,
  request_date date not null default (now() at time zone 'Asia/Jakarta')::date,
  trip_no text not null,
  driver_id bigint references public.master_driver(id) on delete set null,
  helper_id bigint references public.master_driver(id) on delete set null,
  vehicle_no text,
  dk_lk text,
  destinations text,
  bbm_amount numeric not null default 0,
  toll_amount numeric not null default 0,
  meal_driver_amount numeric not null default 0,
  meal_helper_amount numeric not null default 0,
  hotel_amount numeric not null default 0,
  parking_amount numeric not null default 0,
  tkbm_amount numeric not null default 0,
  other_amount numeric not null default 0,
  other_notes text,
  total_amount numeric generated always as (
    bbm_amount + toll_amount + meal_driver_amount + meal_helper_amount + hotel_amount + parking_amount + tkbm_amount + other_amount
  ) stored,
  payment_method text not null default 'Tunai' check (payment_method in ('Tunai', 'Transfer')),
  bank_name text,
  bank_account_holder text,
  bank_account_no text,
  estimate_basis text,
  status text not null default 'Diajukan' check (status in ('Diajukan', 'Disetujui', 'Dicairkan', 'Ditolak')),
  notes text,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists driver_fund_request_trip_idx on public.driver_fund_request (trip_no);
create index if not exists driver_fund_request_date_idx on public.driver_fund_request (request_date desc);
alter table public.driver_fund_request enable row level security;
