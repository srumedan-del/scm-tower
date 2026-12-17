-- Ping lokasi: admin meminta HP driver mengirim lokasi terakhir; status HP dilaporkan aplikasi.
create table if not exists public.driver_ping_request (
  id bigserial primary key,
  driver_id bigint not null references public.master_driver(id) on delete cascade,
  trip_id text,
  requested_by text,
  requested_at timestamptz not null default now(),
  fulfilled_at timestamptz,
  latitude double precision,
  longitude double precision,
  accuracy_m real,
  position_at timestamptz,
  battery_pct int,
  issues text
);
create index if not exists driver_ping_request_driver_idx on public.driver_ping_request (driver_id, requested_at desc);
create index if not exists driver_ping_request_trip_idx on public.driver_ping_request (trip_id, requested_at desc);
alter table public.driver_ping_request enable row level security;

alter table public.master_driver add column if not exists device_status jsonb;
alter table public.master_driver add column if not exists device_status_at timestamptz;
alter table public.master_driver add column if not exists push_token text;
