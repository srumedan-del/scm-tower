import { wibToday } from '@/lib/wib-time'
import { supabaseAdmin as supabase } from "@/lib/supabaseAdmin";
import PssDetailModal from "@/components/outbound/PssDetailModal";
import { NavSyncButton } from "@/components/shared/NavSyncButton";
import { AddCustomerToMasterButton } from "@/components/outbound/AddCustomerToMasterButton";
import { getChargeOnlyPss } from "@/lib/charge-only-pss";
import OutboundFilter from "@/components/outbound/OutboundFilter";
import { Suspense } from "react";
import { parseWib } from "@/lib/wib-time";
import { addWorkingDaysAt } from "@/lib/sla";
import { cookies } from "next/headers";
import {
  DATA_START_DATE,
  MONTH_COOKIE,
  carryOverLabel,
  isMonth,
  nextMonthStart,
} from "@/lib/data-period";

export const dynamic = "force-dynamic";

async function getAvailableMonths() {
  const { data } = await supabase
    .from("outbound_header")
    .select("document_date")
    .not("document_date", "is", null)
    .order("document_date", { ascending: true })
    .limit(1);

  const minDate = data?.[0]?.document_date;
  const minDateNorm = minDate ?? "2026-01";
  const [minYear, minMonth] = minDateNorm.slice(0, 7).split("-").map(Number);

  const now = new Date();
  const maxYear = now.getFullYear();
  const maxMonth = now.getMonth() + 1;

  const months: string[] = [];
  for (let y = minYear; y <= maxYear; y++) {
    const startM = y === minYear ? minMonth : 1;
    const endM = y === maxYear ? maxMonth : 12;
    for (let m = startM; m <= endM; m++) {
      months.push(`${y}-${String(m).padStart(2, "0")}`);
    }
  }
  return months.sort().reverse();
}

function outboundQuery(customer: string) {
  let query = supabase
    .from("outbound_header")
    .select(
      "id, pss_no, shipment_no, document_date, document_created_at, order_no, " +
        "customer_no, customer_name, " +
        "delivery_delay_days, is_late",
    )
    .order("document_date", { ascending: false })
    .order("pss_no", { ascending: false });
  if (customer) query = query.ilike("customer_name", `%${customer}%`);
  return query;
}

/** Status yang berarti PSS sudah selesai; selain ini PSS bulan lalu ikut tampil sebagai carry-over. */
const DONE_STATUSES = new Set(["Delivered", "Closed"]);

async function getOutboundHeaders(months: string[], customer: string) {
  // Tanpa pilihan bulan ("Semua") = sejak DATA_START_DATE; data sebelumnya hanya lewat bulan Arsip.
  const query = months.length > 0
    ? outboundQuery(customer).or(
        months
          .map((m) => `and(document_date.gte.${m}-01,document_date.lt.${nextMonthStart(m)})`)
          .join(","),
      )
    : outboundQuery(customer).gte("document_date", DATA_START_DATE);

  // Carry-over: PSS sejak DATA_START_DATE sampai sebelum bulan terpilih paling awal yang belum selesai.
  const earliest = [...months].sort()[0];
  const carryTo = earliest && `${earliest}-01` > DATA_START_DATE ? `${earliest}-01` : null;
  const [{ data }, { data: carryData }, { data: doneData }] = await Promise.all([
    query.limit(500),
    carryTo
      ? outboundQuery(customer).gte("document_date", DATA_START_DATE).lt("document_date", carryTo).limit(3000)
      : Promise.resolve({ data: [] }),
    // PSS yang sudah diterima customer dibuang dulu agar daftar carry-over tetap kecil.
    carryTo
      ? supabase.from("shipment_tracking").select("pss_no").in("status", [...DONE_STATUSES])
          .gte("document_date", DATA_START_DATE).lt("document_date", carryTo).limit(5000)
      : Promise.resolve({ data: [] }),
  ]);
  const donePss = new Set(((doneData ?? []) as any[]).map((row) => String(row.pss_no ?? "").trim()));
  const mainIds = new Set((data ?? []).map((row: any) => row.id));
  const carryIds = new Set<number>();
  for (const row of (carryData ?? []) as any[]) {
    if (mainIds.has(row.id) || donePss.has(String(row.pss_no ?? row.shipment_no ?? "").trim())) continue;
    carryIds.add(row.id);
  }
  const rows = [
    ...((carryData ?? []) as any[]).filter((row) => carryIds.has(row.id)),
    ...((data ?? []) as any[]),
  ] as unknown as Array<{
    customer_no: string | null;
    document_created_at: string | null;
    [key: string]: any;
  }>;
  const customerCodes = [
    ...new Set(rows.map((row) => row.customer_no).filter(Boolean)),
  ];
  const regionByCustomer = new Map<string, string>();
  const knownCustomers = new Set<string>();

  if (customerCodes.length) {
    const { data: customers } = await supabase
      .from("customers")
      .select("customer_code, dk_lk")
      .in("customer_code", customerCodes);

    for (const item of customers ?? []) {
      if (item.customer_code) knownCustomers.add(item.customer_code);
      if (item.customer_code && item.dk_lk)
        regionByCustomer.set(item.customer_code, item.dk_lk);
    }
  }

  const pssNos = [
    ...new Set(
      rows
        .map((r) => String(r.pss_no ?? r.shipment_no ?? "").trim())
        .filter(Boolean),
    ),
  ];
  const trackingByPss = new Map<string, { status: string; trip_id: string | null; dispatch_time: string | null; delivery_time: string | null }>();

  if (pssNos.length) {
    const { data: trackings } = await supabase
      .from("shipment_tracking")
      .select("pss_no, status, trip_id, dispatch_time, delivery_time")
      .in("pss_no", pssNos);

    for (const t of trackings ?? []) {
      if (t.pss_no) {
        // Pengiriman pengganti lebih relevan daripada percobaan yang gagal.
        if (t.status === "Failed Delivery" && trackingByPss.has(String(t.pss_no).trim())) continue;
        trackingByPss.set(String(t.pss_no).trim(), {
          status: t.status,
          trip_id: t.trip_id ?? null,
          dispatch_time: t.dispatch_time ?? null,
          delivery_time: t.delivery_time ?? null,
        });
      }
    }
  }

  return rows.map((row) => {
    const region = row.customer_no
      ? regionByCustomer.get(row.customer_no)
      : null;
    const targetLeadTimeDays = region === "DK" ? 1 : region === "LK" ? 5 : null;
    // document_created_at = jam WIB dari NAV tanpa zona waktu; dibaca sebagai WIB (lib/wib-time).
    const createdAt = parseWib(row.document_created_at || row.document_date)?.getTime() ?? NaN;
    // MTA dalam hari kerja (Sabtu dan Minggu libur di Sinar Roda): DK 1, LK 5 hari kerja, jam tetap.
    const mta =
      targetLeadTimeDays !== null && Number.isFinite(createdAt)
        ? addWorkingDaysAt(new Date(createdAt), targetLeadTimeDays).toISOString()
        : null;

    const pssKey = String(row.pss_no ?? row.shipment_no ?? "").trim();
    const tracking = trackingByPss.get(pssKey);
    const status = tracking?.status ?? "Belum Dikirim";

    return {
      ...row,
      carry_over: carryIds.has(row.id),
      dk_lk: region,
      // Kode customer ada tapi belum terdaftar di master: MTA tidak bisa dihitung.
      missing_master: Boolean(row.customer_no) && !knownCustomers.has(String(row.customer_no)),
      target_lead_time_days: targetLeadTimeDays,
      mta,
      status,
      trip_id: tracking?.trip_id ?? null,
      dispatch_time: tracking?.dispatch_time ?? null,
      delivery_time: status === "Delivered" ? tracking?.delivery_time ?? null : null,
    };
  }).filter((row) => !row.carry_over || !DONE_STATUSES.has(row.status));
}

function monthsBetween(from: string, to: string) {
  const out: string[] = [];
  for (let m = from; m <= to && out.length < 24; m = nextMonthStart(m).slice(0, 7)) out.push(m);
  return out;
}

function formatDateTime(value: string | null, includeTime = true) {
  const date = parseWib(value);
  if (!date) return "-";
  const parts = new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    ...(includeTime
      ? { hour: "2-digit", minute: "2-digit", hour12: false }
      : {}),
    timeZone: "Asia/Jakarta",
  }).formatToParts(date);
  const get = (type: string) =>
    parts.find((part) => part.type === type)?.value ?? "";
  const day = get("day");
  const month = get("month");
  const year = get("year");
  return includeTime
    ? `${day}/${month}/${year}, ${get("hour")}:${get("minute")}`
    : `${day}/${month}/${year}`;
}

export default async function OutboundPage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string | string[]; customer?: string }>;
}) {
  const sp = await searchParams;
  const availableMonths = await getAvailableMonths();
  const currentMonthStr = wibToday().slice(0, 7);
  const defaultMonth = availableMonths.includes(currentMonthStr)
    ? currentMonthStr
    : (availableMonths[0] ?? currentMonthStr);

  // Tanpa ?month= pakai pilihan bulan terakhir dari halaman lain (cookie sesi), lalu bulan berjalan.
  const remembered = (await cookies()).get(MONTH_COOKIE)?.value ?? "";
  const rememberedMonths = remembered === "all"
    ? []
    : remembered.split("~").filter(isMonth);
  const rawMonth = sp.month;
  let months: string[] = [];
  if (rawMonth === undefined && remembered && (remembered === "all" || rememberedMonths.length)) {
    months = rememberedMonths.length === 2 && rememberedMonths[0] !== rememberedMonths[1]
      ? monthsBetween(rememberedMonths[0], rememberedMonths[1])
      : rememberedMonths.slice(0, 1);
  } else if (rawMonth === undefined) {
    months = [defaultMonth];
  } else if (rawMonth === "all") {
    months = [];
  } else if (typeof rawMonth === "string") {
    months = rawMonth.split(",").filter(Boolean);
  } else if (Array.isArray(rawMonth)) {
    months = rawMonth.filter(Boolean);
  }

  const customer =
    typeof sp.customer === "string" ? sp.customer.trim().slice(0, 100) : "";

  const allRows = await getOutboundHeaders(months, customer);
  // PSS ongkos kirim (hanya item biaya BIA-...) bukan tugas pengiriman: disembunyikan, cukup disebut di keterangan.
  const chargeOnly = await getChargeOnlyPss(supabase, allRows.map((r: any) => String(r.pss_no ?? r.shipment_no ?? "")));
  const rows = allRows.filter((r: any) => !chargeOnly.has(String(r.pss_no ?? r.shipment_no ?? "").trim()));
  const missingCustomers = [
    ...new Map(
      rows
        .filter((r: any) => r.missing_master)
        .map((r: any) => [String(r.customer_no), String(r.customer_name ?? r.customer_no)]),
    ).values(),
  ];

  return (
    <div className="space-y-4">
      <header className="flex items-center justify-between gap-4">
        <h1 className="text-3xl font-bold">Outbound</h1>
        <div className="flex items-center gap-3">
          <Suspense>
            <OutboundFilter months={availableMonths} defaultMonth={defaultMonth} activeMonths={rawMonth === undefined ? months : undefined} />
          </Suspense>
          <NavSyncButton />

        </div>
      </header>

      {missingCustomers.length > 0 && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-900">
          <strong>{missingCustomers.length} customer belum terdaftar di master Customer</strong>, jadi MTA-nya belum bisa dihitung:{" "}
          {missingCustomers.join(", ")}. Klik <strong>Tambah ke master</strong> di kolom MTA untuk melengkapinya.
        </div>
      )}


      <div className="receiving-table-scroll data-list-scroll max-h-[calc(100vh-7.5rem)] overflow-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
        <table className="w-full min-w-[1100px] whitespace-nowrap text-sm">
          <colgroup>
            <col className="w-[13%]" />
            <col className="w-[10%]" />
            <col className="w-[10%]" />
            <col className="w-[24%]" />
            <col className="w-[11%]" />
            <col className="w-[11%]" />
            <col className="w-[11%]" />
            <col className="w-[10%]" />
          </colgroup>
          <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-50">
            <tr>
              <th className="px-4 py-3 text-left text-sm font-bold uppercase tracking-wider text-slate-800 whitespace-nowrap">
                DOCUMENT DATE TIME
              </th>
              <th className="px-4 py-3 text-left text-sm font-bold uppercase tracking-wider text-slate-800 whitespace-nowrap">
                PSS NO
              </th>
              <th className="px-4 py-3 text-left text-sm font-bold uppercase tracking-wider text-slate-800 whitespace-nowrap">
                ORDER NO
              </th>
              <th className="px-4 py-3 text-left text-sm font-bold uppercase tracking-wider text-slate-800 whitespace-nowrap">
                CUSTOMER NAME
              </th>
              <th className="px-4 py-3 text-left text-sm font-bold uppercase tracking-wider text-slate-800 whitespace-nowrap">
                MTA
              </th>
              <th className="px-4 py-3 text-left text-sm font-bold uppercase tracking-wider text-slate-800 whitespace-nowrap">
                KIRIM
              </th>
              <th className="px-4 py-3 text-left text-sm font-bold uppercase tracking-wider text-slate-800 whitespace-nowrap">
                TERIMA
              </th>
              <th className="px-4 py-3 text-left text-sm font-bold uppercase tracking-wider text-slate-800 whitespace-nowrap">
                STATUS
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((r: any) => {
              const pssNo = String(r.pss_no ?? r.shipment_no ?? "-");



              return (
                <tr key={r.id} className="group border-t border-gray-100 transition-colors hover:bg-slate-50">
                  <td className="px-4 py-3 text-sm font-medium text-slate-600">
                    {r.document_created_at
                      ? formatDateTime(r.document_created_at, true)
                      : r.document_date
                        ? formatDateTime(r.document_date, false)
                        : "-"}
                    {r.carry_over && (
                      <span
                        className="ml-2 inline-block rounded-md bg-amber-100 px-1.5 py-0.5 align-middle text-[11px] font-bold text-amber-800"
                        title="PSS bulan sebelumnya yang belum diterima customer, tetap ditampilkan agar tidak terlewat"
                      >
                        {carryOverLabel(r.document_date)}
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-sm font-medium text-slate-600">
                    <PssDetailModal pssNo={pssNo} />
                  </td>
                  <td className="px-4 py-3 text-sm font-medium text-slate-600">
                    {String(r.order_no ?? "-").toUpperCase()}
                  </td>
                  <td className="px-4 py-3 text-sm font-medium text-slate-600">
                    <div className="truncate font-medium text-text" title={String(r.customer_name ?? "")}>
                      {String(r.customer_name ?? "-")}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-sm font-medium text-slate-600">
                    {r.missing_master
                      ? <AddCustomerToMasterButton customerCode={String(r.customer_no)} customerName={r.customer_name ?? null} />
                      : formatDateTime(r.mta)}
                  </td>
                  <td className="px-4 py-3 text-sm font-medium text-slate-600">
                    {/* Waktu keluar gudang (Mulai Trip). */}
                    {formatDateTime(r.dispatch_time)}
                  </td>
                  <td
                    className={`px-4 py-3 text-sm font-semibold ${
                      !r.delivery_time
                        ? "font-medium text-slate-600"
                        : r.mta && new Date(r.delivery_time) > new Date(r.mta)
                          ? "text-red-600"
                          : "text-green-700"
                    }`}
                    title={r.delivery_time && r.mta ? (new Date(r.delivery_time) > new Date(r.mta) ? "Diterima setelah MTA (terlambat)" : "Diterima sebelum MTA") : undefined}
                  >
                    {/* Waktu diterima customer (POD); hijau sebelum MTA, merah terlambat. */}
                    {formatDateTime(r.delivery_time)}
                  </td>
                  <td className="px-4 py-3 text-sm font-medium text-slate-600">
                    <span
                      className={`inline-block rounded-md px-2.5 py-0.5 text-xs font-bold ${
                        r.status === "Delivered"
                          ? "bg-green-100 text-green-700"
                          : r.status === "In Transit"
                            ? "bg-orange-100 text-orange-700"
                            : r.status === "Dispatched"
                              ? "bg-blue-100 text-blue-700"
                              : r.status === "Draft"
                                ? "bg-amber-100 text-amber-700"
                                : "bg-slate-100 text-slate-600"
                      }`}
                    >
                      {r.status || "Belum Dikirim"}
                    </span>
                  </td>
                </tr>
              );
            })}
            {rows.length === 0 && (
              <tr>
                <td colSpan={7} className="px-4 py-3 text-sm font-medium text-slate-600">
                  {customer
                    ? "TIDAK ADA DATA UNTUK CUSTOMER YANG DICARI"
                    : months.length > 0
                      ? "TIDAK ADA DATA UNTUK BULAN YANG DIPILIH"
                      : "BELUM ADA DATA OUTBOUND"}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
