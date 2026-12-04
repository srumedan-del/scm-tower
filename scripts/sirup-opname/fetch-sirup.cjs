#!/usr/bin/env node
/**
 * Ambil stok SIRUP "Stok Gudang" lokasi MDN-PAR (cabang Medan, semua kategori, tanpa saring) dan simpan:
 *   - CSV lengkap di PC lokal (SIRUP_LOCAL_DIR, bawaan D:/sirup), satu folder per hari download, arsip permanen;
 *   - semua baris ke Supabase sirup_stock_row (hanya SIRUP_KEEP_DAYS hari terakhir, bawaan 30);
 *   - ringkasan + baris opname (Dialyzer/Blood Tubing Set MDN-PAR-CON) ke sirup_stock_snapshot.
 * Perawatan: baris lebih lama dari KEEP_DAYS dipastikan ada arsip CSV-nya di PC sebelum dihapus dari Supabase,
 * dan data opname di-backup harian ke D:/sirup/backup (simpan SIRUP_BACKUP_KEEP file terakhir).
 * Snapshot TIDAK membuat sesi opname; sesi dibuat pengguna lewat Stock Opname → Buat Opname.
 *
 *   node fetch-sirup.cjs            -> simpan snapshot hari ini (WIB); Sabtu dan Minggu dilewati
 *   node fetch-sirup.cjs --force    -> tetap ambil walau akhir pekan
 *   node fetch-sirup.cjs --dry-run  -> hanya tampilkan hasil saringan, tidak menyimpan
 *   node fetch-sirup.cjs --debug    -> tampilkan urutan redirect dan simpan halaman hasil filter
 *   node fetch-sirup.cjs --stockav-only -> hanya ambil Stock Availability Cabang (intransit) untuk Forecast
 *   ... --seed="C:/.../StockAvCabang.xls"  -> tambah daftar SKU dari ekspor manual (sekali saja; berikutnya ikut dari snapshot)
 *
 * Setelah Stok Gudang, skrip juga mengambil laporan "Stock Availability Cabang" (StockAvCabang, lokasi MDN)
 * ke tabel sirup_stock_av: stok, intransit, dan rata-rata penjualan per SKU. SIRUP mewajibkan daftar SKU,
 * jadi dikirim gabungan kode dari stok SIRUP, master SKU, penerimaan sejak Jun 2026, dan snapshot sebelumnya.
 *
 * Kredensial SIRUP ada di scripts/sirup-opname/.env (lihat .env.example), diisi sendiri
 * oleh pemilik akun. Koneksi Supabase dibaca dari .env.local di root proyek.
 * Logika saringan sama dengan lib/stock-opname.ts; ubah keduanya bersamaan.
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..', '..')
const LOG_FILE = path.join(__dirname, 'fetch-sirup.log')
const DRY_RUN = process.argv.includes('--dry-run')
const FORCE = process.argv.includes('--force')
const DEBUG = process.argv.includes('--debug')
const STOCKAV_ONLY = process.argv.includes('--stockav-only')
const argValue = name => process.argv.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3)

const CATEGORIES = new Set(['HOLOW FIBER / DIALYZER', 'BLOOD TUBING SET'])
const BINCODE = 'MDN-PAR-CON'

function log(message) {
  const line = `[${new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })}] ${message}`
  console.log(line)
  try { fs.appendFileSync(LOG_FILE, line + '\n') } catch { /* log opsional */ }
}

function readEnv(file) {
  if (!fs.existsSync(file)) return {}
  return Object.fromEntries(fs.readFileSync(file, 'utf8').split(/\r?\n/)
    .filter(line => line.includes('=') && !line.trim().startsWith('#'))
    .map(line => { const i = line.indexOf('='); return [line.slice(0, i).trim(), line.slice(i + 1).trim().replace(/^"|"$/g, '')] }))
}

const env = { ...readEnv(path.join(ROOT, '.env.local')), ...readEnv(path.join(__dirname, '.env')) }
const SIRUP_BASE = (env.SIRUP_BASE_URL || 'https://datawh.sinarrodautama.co.id/sirup').replace(/\/$/, '')
const STOCK_PATH = env.SIRUP_STOCK_PATH || '/reportnav/stokgudang?idm=379&idm_enc=cFJ6NS9VWGU0SHhxWTRXdHdJMm1jUT09'
const CABANG = argValue('cabang') || env.SIRUP_CABANG || 'CAB01-MDN'
const LOCCODE = argValue('loccode') || env.SIRUP_LOCCODE || 'MDN-PAR'
const LOCAL_DIR = env.SIRUP_LOCAL_DIR || 'D:/sirup'
const KEEP_DAYS = Number(env.SIRUP_KEEP_DAYS || 30)
const BACKUP_KEEP = Number(env.SIRUP_BACKUP_KEEP || 90) // jumlah file backup opname harian yang disimpan di D:/sirup/backup
const SUPABASE_URL = env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_KEY = env.SUPABASE_SERVICE_ROLE_KEY

// ── HTTP dengan cookie sesi ──────────────────────────────────────────────────
const cookies = new Map()
function storeCookies(response) {
  for (const header of response.headers.getSetCookie?.() ?? []) {
    const [pair] = header.split(';')
    const i = pair.indexOf('=')
    if (i > 0) cookies.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim())
  }
}
async function request(url, options = {}, redirects = 0) {
  const response = await fetch(url, {
    ...options,
    redirect: 'manual',
    headers: { 'User-Agent': 'SCM-Tower-Opname/1.0', Cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join('; '), ...(options.headers || {}) },
  })
  storeCookies(response)
  if (DEBUG) console.log(`  ${options.method || 'GET'} ${url.replace(/idm_enc=[^&]+/, 'idm_enc=…')} -> ${response.status}${response.headers.get('location') ? ` (ke ${response.headers.get('location').replace(/idm_enc=[^&]+/, 'idm_enc=…')})` : ''} | cookie: ${[...cookies.keys()].join(', ')}`)
  const location = response.headers.get('location')
  if (location && response.status >= 300 && response.status < 400 && redirects < 5) {
    return request(new URL(location, url).toString(), { method: 'GET' }, redirects + 1)
  }
  return { response, url, text: await response.text() }
}
const csrfOf = html => html.match(/name="_csrf"\s+value="([^"]+)"/)?.[1] ?? html.match(/name="csrf-token"\s+content="([^"]+)"/)?.[1] ?? ''
const form = data => new URLSearchParams(data).toString()

// ── Parsing tabel #idtabel ───────────────────────────────────────────────────
const decode = text => text.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#039;/g, "'").replace(/\s+/g, ' ').trim()
function tableRows(html) {
  const start = html.search(/<table[^>]*id=["']idtabel["']/i)
  if (start < 0) return null
  const end = html.indexOf('</table>', start)
  const table = html.slice(start, end < 0 ? undefined : end)
  return [...table.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].map(m => [...m[1].matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)].map(c => decode(c[1])))
}
const parseQty = text => {
  const t = String(text ?? '').trim()
  if (/^-?\d{1,3}(\.\d{3})+$/.test(t)) return Number(t.replace(/\./g, ''))
  const n = Number(t.replace(/\./g, '').replace(',', '.'))
  return Number.isFinite(n) ? n : 0
}
const parseExpiry = text => {
  const m = String(text ?? '').match(/^(\d{4})-(\d{2})-(\d{2})/)
  return m && Number(m[1]) >= 1900 ? `${m[1]}-${m[2]}-${m[3]}` : null
}
function extractLines(rows) {
  const headerIndex = rows.findIndex(r => r.some(c => c.toUpperCase() === 'KATEGORI PRODUK') && r.some(c => c.toUpperCase() === 'QUANTITY'))
  if (headerIndex < 0) throw new Error('Header tabel SIRUP tidak dikenali')
  const header = rows[headerIndex].map(c => c.toUpperCase())
  const col = name => header.indexOf(name)
  const idx = { kategori: col('KATEGORI PRODUK'), no_item: col('NO ITEM'), nama: col('NAMA ITEM'), serial: col('SERIAL NO'), lot: col('LOT NO'), ed: col('EXPIRATION DATE'), bin: col('BINCODE'), qty: col('QUANTITY') }
  const data = rows.slice(headerIndex + 1).filter(r => r[idx.no_item])
  const lines = data
    .filter(r => CATEGORIES.has(String(r[idx.kategori]).toUpperCase()) && String(r[idx.bin]).toUpperCase() === BINCODE)
    .map(r => ({
      bincode: BINCODE,
      kategori: String(r[idx.kategori]).toUpperCase(),
      no_item: r[idx.no_item],
      nama_item: r[idx.nama] ?? '',
      serial_no: r[idx.serial] || null,
      lot_no: String(r[idx.lot] ?? '').replace(/\.+$/, '') || null,
      expiration_date: parseExpiry(r[idx.ed]),
      qty_system: parseQty(r[idx.qty]),
    }))
    .filter(line => line.qty_system > 0)
    .sort((a, b) => a.kategori.localeCompare(b.kategori) || a.no_item.localeCompare(b.no_item) ||
      String(a.expiration_date ?? '').localeCompare(String(b.expiration_date ?? '')) || String(a.lot_no ?? '').localeCompare(String(b.lot_no ?? '')))
  return { lines, totalRows: data.length }
}

/** Semua baris tabel SIRUP tanpa saringan, sebagai objek per kolom. */
function allRows(rows) {
  const headerIndex = rows.findIndex(r => r.some(c => c.toUpperCase() === 'KATEGORI PRODUK') && r.some(c => c.toUpperCase() === 'QUANTITY'))
  const header = rows[headerIndex].map(c => c.toUpperCase())
  const col = name => header.indexOf(name)
  const get = (r, name) => { const i = col(name); return i < 0 ? null : (r[i] || null) }
  return rows.slice(headerIndex + 1).filter(r => get(r, 'NO ITEM')).map(r => ({
    kategori: get(r, 'KATEGORI PRODUK'),
    no_item: get(r, 'NO ITEM'),
    nama_item: get(r, 'NAMA ITEM'),
    serial_no: get(r, 'SERIAL NO'),
    lot_no: get(r, 'LOT NO') ? String(get(r, 'LOT NO')).replace(/\.+$/, '') : null,
    expiration_date: parseExpiry(get(r, 'EXPIRATION DATE')),
    cabang: get(r, 'CABANG'),
    loccode: get(r, 'LOCODE') ?? get(r, 'LOCCODE'),
    lokasi: get(r, 'LOKASI'),
    bincode: get(r, 'BINCODE'),
    rumah_sakit: get(r, 'RUMAH SAKIT'),
    qty: parseQty(get(r, 'QUANTITY')),
  }))
}

function writeLocalCsv(today, stock) {
  // Satu folder per hari download: D:/sirup/2026-11-14/stok-sirup-2026-11-14.csv
  const dir = path.join(LOCAL_DIR, today)
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `stok-sirup-${today}.csv`)
  const columns = ['kategori', 'no_item', 'nama_item', 'serial_no', 'lot_no', 'expiration_date', 'cabang', 'loccode', 'lokasi', 'bincode', 'rumah_sakit', 'qty']
  const cell = value => { const text = value == null ? '' : String(value); return /[",\n;]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text }
  const body = [columns.join(','), ...stock.map(row => columns.map(c => cell(row[c])).join(','))].join('\r\n')
  fs.writeFileSync(file, '﻿' + body, 'utf8') // BOM agar Excel membaca UTF-8
  return file
}

// ── Supabase REST ────────────────────────────────────────────────────────────
async function supabase(pathAndQuery, options = {}) {
  const response = await fetch(`${SUPABASE_URL}/rest/v1/${pathAndQuery}`, {
    ...options,
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json', ...(options.headers || {}) },
  })
  const body = await response.text()
  if (!response.ok) throw new Error(`Supabase ${response.status}: ${body.slice(0, 300)}`)
  return body ? JSON.parse(body) : null
}

/** Login SIRUP lalu pilih role (bawaan 407 = SCM Medan) dan client; sesi disimpan di cookie jar. */
async function login() {
  if (!env.SIRUP_USERNAME || !env.SIRUP_PASSWORD) throw new Error('SIRUP_USERNAME dan SIRUP_PASSWORD belum diisi di scripts/sirup-opname/.env')
  // 1. Login
  const loginPage = await request(`${SIRUP_BASE}/site/login`)
  const loginResult = await request(`${SIRUP_BASE}/site/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form({ _csrf: csrfOf(loginPage.text), 'LoginForm[username]': env.SIRUP_USERNAME, 'LoginForm[password]': env.SIRUP_PASSWORD, 'LoginForm[rememberMe]': '0', 'login-button': '' }),
  })
  if (/LoginForm\[password\]/.test(loginResult.text)) throw new Error('Login SIRUP gagal. Periksa username dan password di .env')
  log('Login SIRUP berhasil')

  // 1b. Pilih role dan client (halaman /site/akses setelah login). Tanpa ini semua menu "Akses Ditolak".
  if (/name="role"/.test(loginResult.text)) {
    const role = env.SIRUP_ROLE || '407' // 407 = SCM Medan
    const client = env.SIRUP_CLIENT || '1' // 1 = Sinar Roda Utama
    const roles = [...loginResult.text.matchAll(/<option value="(\d+)"[^>]*>([^<]+)</g)].map(m => ({ value: m[1], label: m[2].trim() }))
    if (!roles.some(r => r.value === role)) throw new Error(`Role ${role} tidak tersedia untuk akun ini. Pilihan: ${roles.map(r => `${r.value}=${r.label}`).join(', ')}`)
    const aksesResult = await request(loginResult.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form({ _csrf: csrfOf(loginResult.text), role, client, 'login-button': '' }),
    })
    if (/name="role"/.test(aksesResult.text)) throw new Error('Gagal memilih role di SIRUP')
    log(`Role SIRUP: ${roles.find(r => r.value === role)?.label ?? role}`)
  }

}

async function main() {
  if (!env.SIRUP_USERNAME || !env.SIRUP_PASSWORD) throw new Error('SIRUP_USERNAME dan SIRUP_PASSWORD belum diisi di scripts/sirup-opname/.env')
  if (!DRY_RUN && (!SUPABASE_URL || !SERVICE_KEY)) throw new Error('Koneksi Supabase (.env.local) tidak ditemukan')
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date())
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay()

  if (!FORCE && (weekday === 0 || weekday === 6)) { log(`${today} akhir pekan, tidak mengambil stok.`); return }

  await login()
  if (STOCKAV_ONLY) { await fetchStockAv(today); return }

  // 2. Filter Stok Gudang: CAB01-MDN / MDN-PAR / semua kategori
  const stockUrl = `${SIRUP_BASE}${STOCK_PATH}`
  const stockPage = await request(stockUrl)
  const result = await request(stockUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form({ _csrf: csrfOf(stockPage.text), cabang: CABANG, loccode: LOCCODE, tglawal: '', tglakhir: '', lot: '', serno: '', tglawal2: '', kat: 'All', tombol: 'filter' }),
  })
  if (DEBUG) { const file = path.join(require('os').tmpdir(), 'sirup-stok-last.html'); fs.writeFileSync(file, result.text); console.log(`  Halaman hasil filter disimpan di ${file}`) }
  const rows = tableRows(result.text)
  if (!rows) throw new Error('Tabel stok tidak ditemukan di halaman SIRUP (format halaman mungkin berubah)')
  const { lines, totalRows } = extractLines(rows)
  log(`Tabel SIRUP ${CABANG}/${LOCCODE}: ${totalRows} baris (${Math.round(result.text.length / 1024)} KB HTML), ${lines.length} lot opname (Dialyzer + Blood Tubing Set, ${BINCODE})`)
  if (!lines.length) throw new Error('Tidak ada baris opname setelah disaring')

  if (DRY_RUN) {
    for (const line of lines) console.log(`  ${line.kategori.padEnd(24)} ${line.no_item.padEnd(14)} ${String(line.lot_no).padEnd(12)} ${line.expiration_date} ${line.qty_system}`)
    return
  }

  const stock = allRows(rows)

  // 3. Arsip lengkap di PC lokal
  const localFile = writeLocalCsv(today, stock)
  log(`CSV lengkap disimpan: ${localFile} (${stock.length} baris)`)

  // 4. Ringkasan + baris opname (ditimpa bila dijalankan lagi di hari yang sama)
  await supabase('sirup_stock_snapshot?on_conflict=snapshot_date', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates' },
    body: JSON.stringify({ snapshot_date: today, taken_at: new Date().toISOString(), total_rows: totalRows, cabang: CABANG, loccode: LOCCODE, local_file: localFile, source_note: `SIRUP Stok Gudang ${CABANG}/${LOCCODE} (${totalRows} baris)`, lines }),
  })

  // 5. Semua baris stok ke Supabase, lalu buang yang lebih lama dari KEEP_DAYS hari
  await supabase(`sirup_stock_row?snapshot_date=eq.${today}`, { method: 'DELETE' })
  for (let i = 0; i < stock.length; i += 1000) {
    await supabase('sirup_stock_row', { method: 'POST', body: JSON.stringify(stock.slice(i, i + 1000).map(row => ({ ...row, snapshot_date: today }))) })
  }
  log(`Snapshot stok ${today} disimpan: ${stock.length} baris stok, ${lines.length} lot opname.`)

  // 6. Rawat penyimpanan: arsipkan ke D:\sirup sebelum membersihkan Supabase, lalu backup data opname
  await maintainStorage(today)

  // 7. Stock Availability Cabang (intransit) untuk Forecast; gagal di sini tidak membatalkan snapshot opname.
  try { await fetchStockAv(today) } catch (error) { log(`StockAvCabang GAGAL: ${error.message}`) }
}

// ── Stock Availability Cabang (StockAvCabang) ────────────────────────────────
const STOCKAV_LOKASI = env.SIRUP_STOCKAV_LOKASI || 'MDN'
const STOCKAV_BATCH = 250 // pencarian SKU di form SIRUP (getsku) rusak (404), jadi daftar SKU disusun sendiri

function htmlRows(text) {
  return [...text.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].map(m => [...m[1].matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)].map(c => decode(c[1])))
}

/** Baris StockAvCabang dari file ekspor (tabel HTML) menjadi objek kolom tabel sirup_stock_av. */
function parseStockAv(text) {
  const rows = htmlRows(text)
  const norm = c => String(c).toUpperCase().replace(/\s+/g, '')
  const headerIndex = rows.findIndex(r => r.some(c => norm(c) === 'SKU') && r.some(c => norm(c) === 'STOKINTRANSIT'))
  if (headerIndex < 0) return []
  const header = rows[headerIndex].map(c => c.toUpperCase().replace(/\s+/g, ''))
  const get = (r, name) => { const i = header.indexOf(name); return i < 0 ? null : r[i] }
  const num = v => { const n = Number(String(v ?? '').replace(/,/g, '')); return Number.isFinite(n) ? n : 0 }
  return rows.slice(headerIndex + 1).filter(r => get(r, 'SKU')).map(r => ({
    cab: get(r, 'CAB'),
    sku: String(get(r, 'SKU')).trim().toUpperCase(),
    prod_name: get(r, 'PRODNAME'),
    prod_kat: get(r, 'PRODKAT'),
    stok_ng: num(get(r, 'STOKNG')),
    stok_ed: num(get(r, 'STOKED')),
    stok_consumable: num(get(r, 'STOKCONSUMABLE')),
    stok_intransit: num(get(r, 'STOKINTRANSIT')),
    stok_total: num(get(r, 'STOKTOTAL')),
    avg_sales_3: num(get(r, 'AVGSALES3BLN')),
    avg_sales_6: num(get(r, 'AVGSALES6BLN')),
    avg_sales_12: num(get(r, 'AVGSALES12BLN')),
  }))
}

/** Daftar SKU yang dikirim ke SIRUP (laporan menolak permintaan tanpa SKU). */
async function stockAvSkus() {
  const codes = new Set()
  const add = rows => rows.forEach(r => { const v = String(Object.values(r)[0] ?? '').trim().toUpperCase(); if (v && !v.startsWith('BIA-')) codes.add(v) })
  const [latest] = await supabase('sirup_stock_row?select=snapshot_date&order=snapshot_date.desc&limit=1')
  if (latest) add(await supabaseAll(`sirup_stock_row?select=no_item&snapshot_date=eq.${latest.snapshot_date}`))
  add(await supabaseAll('master_sku?select=sku_code'))
  add(await supabaseAll('receiving_detail?select=item_no&posting_date=gte.2026-06-01'))
  const yearAgo = new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10)
  add(await supabaseAll(`outbound_detail?select=item_no&is_sale=eq.true&posting_date=gte.${yearAgo}`))
  try { add(await supabaseAll('sirup_stock_av?select=sku')) } catch { /* tabel belum ada */ }
  // --seed=<file StockAvCabang.xls> menambah SKU dari ekspor manual (mis. kode SIRUP yang belum ada di master).
  const seed = argValue('seed')
  if (seed) parseStockAv(fs.readFileSync(seed, 'utf8')).forEach(r => codes.add(r.sku))
  return [...codes].sort()
}

async function fetchStockAv(today) {
  const home = await request(`${SIRUP_BASE}/`)
  const href = home.text.match(/href="([^"]*forecast\/stokcabangnew[^"]*)"/)?.[1]
  if (!href) throw new Error('Menu Stock Availability Cabang tidak ditemukan untuk role ini')
  const url = new URL(href.replace(/&amp;/g, '&'), SIRUP_BASE).toString()
  const page = await request(url)
  const kategori = (() => {
    const start = page.text.indexOf('name="kat[]"')
    if (start < 0) return []
    return [...page.text.slice(start, page.text.indexOf('</select>', start)).matchAll(/<option value="([^"]*)"/g)].map(o => decode(o[1])).filter(Boolean)
  })()
  const skus = await stockAvSkus()
  const bySku = new Map()
  let raw = ''
  for (let i = 0; i < skus.length; i += STOCKAV_BATCH) {
    const params = [['_csrf', csrfOf(page.text)], ['lokasi[]', STOCKAV_LOKASI], ...kategori.map(k => ['kat[]', k]), ...skus.slice(i, i + STOCKAV_BATCH).map(s => ['noitem[]', s]), ['tombol', 'exportexcel']]
    const result = await request(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params).toString() })
    if (result.response.status !== 200 || /Database Exception/.test(result.text)) throw new Error(`Ekspor StockAvCabang ditolak SIRUP (HTTP ${result.response.status})`)
    raw += result.text
    for (const row of parseStockAv(result.text)) bySku.set(row.sku, row)
  }
  const rows = [...bySku.values()]
  if (!rows.length) throw new Error('Ekspor StockAvCabang kosong')

  const dir = path.join(LOCAL_DIR, today)
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `StockAvCabang-${today}.xls`)
  fs.writeFileSync(file, raw)
  const transit = rows.filter(r => r.stok_intransit > 0)
  log(`StockAvCabang ${STOCKAV_LOKASI}: ${rows.length} SKU dari ${skus.length} kode dikirim, ${transit.length} SKU intransit (${transit.reduce((s, r) => s + r.stok_intransit, 0)} qty). Arsip: ${file}`)
  if (DRY_RUN) return

  await supabase(`sirup_stock_av?snapshot_date=eq.${today}`, { method: 'DELETE' })
  const records = rows.map(r => ({ ...r, snapshot_date: today, source_file: path.basename(file), uploaded_by: 'sirup-07.00' }))
  for (let i = 0; i < records.length; i += 500) {
    await supabase('sirup_stock_av', { method: 'POST', body: JSON.stringify(records.slice(i, i + 500)) })
  }
  log(`StockAvCabang ${today} disimpan ke Supabase (${records.length} SKU).`)
}

/** Ambil semua baris (melewati batas 1000 baris per permintaan Supabase). */
async function supabaseAll(pathAndQuery, pageSize = 1000) {
  const all = []
  for (let from = 0; ; from += pageSize) {
    const page = await supabase(pathAndQuery, { headers: { Range: `${from}-${from + pageSize - 1}` } })
    all.push(...page)
    if (page.length < pageSize) return all
  }
}

async function supabaseCount(table) {
  const response = await fetch(`${SUPABASE_URL}/rest/v1/${table}?select=*`, {
    method: 'HEAD',
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Prefer: 'count=exact', Range: '0-0' },
  })
  return Number(response.headers.get('content-range')?.split('/')[1] ?? NaN)
}

async function maintainStorage(today) {
  // a. Baris stok lebih lama dari KEEP_DAYS hari: pastikan CSV-nya ada di PC, baru hapus dari Supabase.
  const cutoff = new Date(Date.parse(`${today}T00:00:00Z`) - KEEP_DAYS * 86_400_000).toISOString().slice(0, 10)
  const oldDates = [...new Set((await supabaseAll(`sirup_stock_row?select=snapshot_date&snapshot_date=lt.${cutoff}&order=snapshot_date`)).map(r => r.snapshot_date))]
  for (const date of oldDates) {
    const csv = path.join(LOCAL_DIR, date, `stok-sirup-${date}.csv`)
    if (!fs.existsSync(csv)) {
      const rows = await supabaseAll(`sirup_stock_row?select=kategori,no_item,nama_item,serial_no,lot_no,expiration_date,cabang,loccode,lokasi,bincode,rumah_sakit,qty&snapshot_date=eq.${date}&order=id`)
      writeLocalCsv(date, rows.map(r => ({ ...r, qty: Number(r.qty) })))
      log(`Arsip ${date} belum ada di PC, diekspor dari Supabase (${rows.length} baris)`)
    }
    await supabase(`sirup_stock_row?snapshot_date=eq.${date}`, { method: 'DELETE' })
  }
  if (oldDates.length) log(`Supabase dibersihkan: baris stok ${oldDates.join(', ')} (lebih dari ${KEEP_DAYS} hari; arsip ada di ${LOCAL_DIR})`)

  // b. Backup data opname dan snapshot ke D:\sirup\backup (satu file per hari, simpan BACKUP_KEEP file terakhir).
  const backupDir = path.join(LOCAL_DIR, 'backup')
  fs.mkdirSync(backupDir, { recursive: true })
  const tables = ['stock_opname_session', 'stock_opname_line', 'stock_opname_settings', 'sirup_stock_snapshot']
  const backup = { created_at: new Date().toISOString(), tables: {} }
  for (const table of tables) backup.tables[table] = await supabaseAll(`${table}?select=*&order=id`)
  const backupFile = path.join(backupDir, `scm-opname-${today}.json`)
  fs.writeFileSync(backupFile, JSON.stringify(backup))
  const backups = fs.readdirSync(backupDir).filter(f => /^scm-opname-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort()
  for (const file of backups.slice(0, Math.max(0, backups.length - BACKUP_KEEP))) fs.unlinkSync(path.join(backupDir, file))
  log(`Backup opname: ${backupFile} (${tables.map(t => `${t} ${backup.tables[t].length}`).join(', ')})`)

  // c. Catat pemakaian Supabase untuk tabel stok dan opname.
  const counts = await Promise.all(['sirup_stock_row', 'sirup_stock_snapshot', 'stock_opname_session', 'stock_opname_line'].map(async t => `${t} ${await supabaseCount(t)}`))
  log(`Jumlah baris di Supabase: ${counts.join(', ')}`)
}

module.exports = { parseStockAv, fetchStockAv, tableRows, extractLines, allRows, writeLocalCsv, maintainStorage, login, request, csrfOf, form, SIRUP_BASE }

if (require.main === module) {
  main().catch(error => { log(`GAGAL: ${error.message}`); process.exitCode = 1 })
}
