-- Periode biaya Shipment Cost = saat admin pertama kali menyimpan biaya (keputusan owner, Des 2026).
-- Baris yang biayanya belum diinput tetap mengikuti document_date.

ALTER TABLE public.shipment_tracking ADD COLUMN IF NOT EXISTS cost_entered_at timestamptz;
CREATE INDEX IF NOT EXISTS shipment_tracking_cost_entered_at_idx ON public.shipment_tracking (cost_entered_at);

-- View: kolom baru ditambahkan di akhir (CREATE OR REPLACE VIEW hanya boleh menambah di akhir).
CREATE OR REPLACE VIEW public.vw_shipment_tms AS
 SELECT st.id, st.source_type, st.pss_no, st.crossdocking_id, st.outbound_header_id, st.trip_id,
    st.transporter_id, st.vehicle_id, st.driver_id, st.helper_id, st.route_id, st.customer_code,
    st.customer_name, st.destination_address, st.destination_city, st.dk_lk, st.document_date,
    st.promised_delivery_date, st.status, st.dispatch_time, st.delivery_time, st.is_on_time,
    st.weight_kg, st.cost_model, st.payment_voucher_no, st.bbm_liter, st.bbm_rupiah,
    st.bongkar_muat_cost, st.hotel_cost, st.uang_makan_driver, st.uang_makan_helper, st.toll_cost,
    st.parkir_cost, st.kirim_paket_cost, st.misc_cost, st.misc_cost_notes, st.no_resi,
    st.invoice_no_eksternal, st.total_biaya_eksternal, st.biaya_trucking, st.biaya_tkbm,
    st.invoice_value, st.total_biaya, st.cost_ratio, st.notes, st.created_by, st.created_at,
    st.updated_at,
    mt.name AS transporter_name, mt.type AS transporter_type, mt.service_model AS transporter_service_model,
    mv.vehicle_no, mv.vehicle_type, md.driver_name, mh.driver_name AS helper_name, mr.route_code,
    st.cost_entered_at
   FROM shipment_tracking st
     LEFT JOIN master_transporter mt ON mt.id = st.transporter_id
     LEFT JOIN transport_fleet mv ON mv.id = st.vehicle_id
     LEFT JOIN master_driver md ON md.id = st.driver_id
     LEFT JOIN master_driver mh ON mh.id = st.helper_id
     LEFT JOIN routes mr ON mr.id = st.route_id;

-- Data lama (sejak Nov 2026) yang sudah punya biaya: waktu input tidak tercatat, jadi dipakai
-- perkiraan paling awal = waktu terkirim terakhir di trip itu (atau berangkat / tanggal dokumen).
WITH base AS (
  SELECT id, COALESCE(trip_id, 'ROW-' || id) AS grp, COALESCE(total_biaya, 0) AS tb,
         COALESCE(delivery_time, dispatch_time, (document_date::timestamp AT TIME ZONE 'Asia/Jakarta')) AS t
  FROM public.shipment_tracking
  WHERE document_date >= '2026-11-01'
), grp AS (
  SELECT grp, SUM(tb) AS tb, MAX(t) AS stamp FROM base GROUP BY grp
)
UPDATE public.shipment_tracking st
SET cost_entered_at = g.stamp
FROM base b JOIN grp g USING (grp)
WHERE st.id = b.id AND g.tb > 0 AND st.cost_entered_at IS NULL;
