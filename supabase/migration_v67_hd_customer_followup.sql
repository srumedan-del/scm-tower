-- v67: Monitor Stok HD menampilkan kontak PIC lengkap (nama, jabatan, HP) dan catatan follow up SP
-- dari file "Monitoring SP" tim SCM.

alter table public.customers
  add column if not exists pic_title text,
  add column if not exists hd_follow_up text,
  add column if not exists hd_follow_up_at date;

comment on column public.customers.pic_title is 'Jabatan PIC penerima di customer, mis. Pengadaan, Ka. Farmasi.';
comment on column public.customers.hd_follow_up is 'Catatan follow up SP/pesanan HD terbaru, mis. "tgl 26 Nov buka SP = 300 set".';
comment on column public.customers.hd_follow_up_at is 'Tanggal catatan follow up HD dibuat.';
