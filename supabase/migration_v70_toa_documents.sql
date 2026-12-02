-- v70: dokumen TOA (transfer mesin ke customer) diinput manual dan dikirim lewat trip seperti Crossdocking.
-- Disimpan di crossdocking_header/detail dengan doc_kind = 'TOA' agar alur Shipment, Trip, POD, biaya,
-- dan SPAB langsung berlaku. crossdocking_no dan pss_no = nomor TOA (mis. TOA-MDN-2611-0008).
alter table public.crossdocking_header
  add column if not exists doc_kind text not null default 'Crossdocking';

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'crossdocking_header_doc_kind_check') then
    alter table public.crossdocking_header
      add constraint crossdocking_header_doc_kind_check check (doc_kind in ('Crossdocking', 'TOA'));
  end if;
end $$;

create index if not exists crossdocking_header_doc_kind_idx on public.crossdocking_header (doc_kind) where doc_kind <> 'Crossdocking';

comment on column public.crossdocking_header.doc_kind is 'Crossdocking = kiriman dari HQ via Medan; TOA = transfer mesin ke customer (input manual).';
