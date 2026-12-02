-- v69: nomor voucher pembayaran untuk biaya TKBM/SPSI bulanan (sama seperti payment_voucher_no di biaya PSS).
alter table public.monthly_tkbm_cost
  add column if not exists payment_voucher_no text;

comment on column public.monthly_tkbm_cost.payment_voucher_no is 'No. voucher pembayaran, mis. K-MDN-B-2611-003.';
