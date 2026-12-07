/**
 * Ambil data NAV (PSS, PTR, ILE) lewat web client NAV dan masukkan ke SCM Tower,
 * sama seperti upload manual di menu Outbound dan Receiving.
 *
 *   npx tsx scripts/nav-sync/nav-sync.ts               ambil 7 hari terakhir dan simpan ke SCM Tower
 *   npx tsx scripts/nav-sync/nav-sync.ts --dry-run     ambil dan hitung baris baru, tidak menyimpan
 *   npx tsx scripts/nav-sync/nav-sync.ts --probe       buka tiap halaman, catat judul/kolom + screenshot, tanpa unduh
 *   npx tsx scripts/nav-sync/nav-sync.ts --setup       buka jendela NAV (profil script) untuk mengatur kolom satu kali
 *   opsi: --days=14  --only=pss,ptr,ile,poga  --headed (tampilkan jendela Chrome)  --windows-auth
 *         --run-id=N  jalankan permintaan "Update dari NAV" nomor N (dipakai nav-sync-watch.ts)
 * Setiap sinkronisasi sungguhan dicatat di tabel nav_sync_run (migrasi v56) agar terlihat di SCM Tower.
 * Bila sinkronisasi lain sedang berjalan, proses ini dilewati (profil Chrome tidak bisa dipakai berdua).
 *
 * Akun NAV diisi sendiri oleh pemiliknya di scripts/nav-sync/.env (lihat .env.example).
 * Tampilan kolom NAV (Personalize) tersimpan di browser, jadi script memakai profil Chrome tetap
 * di scripts/nav-sync/.chrome-profile; atur kolomnya sekali lewat --setup.
 * Koneksi Supabase dibaca dari .env.local di root proyek.
 * Urutan wajib: PSS Header dan PTR Header dulu, lalu ILE (detail butuh header).
 */
import fs from 'fs'
import path from 'path'
import { createClient } from '@supabase/supabase-js'
import * as XLSX from 'xlsx'
import { chromium, type Frame, type Page } from 'playwright-core'
import { findNavHeaderRowIndex, formatError, normalizeKey } from '../../lib/nav-import/parse'
import { FREIGHT_VENDORS, mapFreightPos } from '../../lib/freight-po'
import { DATA_START_MONTH } from '../../lib/data-period'
import { ingestIle, ingestPssHeader, ingestPtrHeader, type StepResult } from '../../lib/nav-import/pipeline'

const ROOT = path.resolve(__dirname, '..', '..')
const LOG_FILE = path.join(__dirname, 'nav-sync.log')
const args = process.argv.slice(2)
const flag = (name: string) => args.includes(`--${name}`)
const option = (name: string) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3)

function readEnv(file: string): Record<string, string> {
  if (!fs.existsSync(file)) return {}
  return Object.fromEntries(fs.readFileSync(file, 'utf8').split(/\r?\n/)
    .filter((line) => line.includes('=') && !line.trim().startsWith('#'))
    .map((line) => { const i = line.indexOf('='); return [line.slice(0, i).trim(), line.slice(i + 1).trim().replace(/^"|"$/g, '')] }))
}
const env = { ...readEnv(path.join(ROOT, '.env.local')), ...readEnv(path.join(__dirname, '.env')) }

const DRY_RUN = flag('dry-run')
const PROBE = flag('probe')
const SETUP = flag('setup')
const PROFILE_DIR = path.join(__dirname, '.chrome-profile')
const DAYS = Number(option('days') ?? env.NAV_DAYS ?? 7)
const BASE = (env.NAV_BASE_URL || 'http://10.10.20.166:8080/dynamicsnav110/WebClient/').replace(/\/?$/, '/')
const COMPANY = env.NAV_COMPANY || 'PT. SINAR RODA UTAMA'
const ARCHIVE = env.NAV_ARCHIVE_DIR || 'D:/nav'
// --doc=PSS-2611-2186: ambil ILE satu dokumen saja, tanpa filter tanggal/lokasi (untuk menelusuri detail yang hilang).
const DOC = option('doc')?.trim().toUpperCase() || null
const ONLY = new Set(DOC ? ['ile'] : (option('only') ?? 'pss,ptr,ile,poga').split(',').map((s) => s.trim().toLowerCase()))

// Halaman NAV dan field tanggal untuk filter. Bisa diganti lewat .env bila nomor halaman berbeda.
// Hanya gudang Medan (SCM Tower berisi lokasi MDN-PAR saja): PSS & ILE per Location Code, PTR per Transfer-to Code.
const LOCATION = env.NAV_LOCATION || 'MDN-PAR'
const SOURCES = [
  // PSS dibuka lewat menu "Posted Documents Sales": hanya di konteks menu itu kolom Document Date dan PROJECT tampil
  // (dibuka langsung lewat alamat, kolom itu tidak ada). Filter dipasang lewat dialog filter kolom NAV.
  { key: 'pss', label: 'PSS Header (Posted Sales Shipments)', page: env.NAV_PAGE_PSS || '142', dateField: 'Document Date', locationField: 'Location Code', menu: 'Posted Documents Sales' },
  { key: 'ptr', label: 'PTR Header (Posted Transfer Receipts)', page: env.NAV_PAGE_PTR || '5753', dateField: 'Posting Date', locationField: 'Transfer-to Code', menu: null },
  { key: 'ile', label: 'ILE (Item Ledger Entries)', page: env.NAV_PAGE_ILE || '38', dateField: 'Posting Date', locationField: 'Location Code', menu: null },
] as const
type Source = (typeof SOURCES)[number]

function log(message: string) {
  const line = `[${new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })}] ${message}`
  console.log(line)
  try { fs.appendFileSync(LOG_FILE, line + '\n') } catch { /* log opsional */ }
}

const jakartaDate = (offsetDays = 0) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date(Date.now() + offsetDays * 86400000))
/** Format tanggal filter NAV sesuai tampilan web client (bulan/tanggal/tahun). */
const navDate = (iso: string) => { const [y, m, d] = iso.split('-'); return `${m}/${d}/${y}` }

/** Dokumen yang sedang diambil per nomor (--doc, atau susulan PSS tanpa detail); null = filter tanggal + lokasi. */
let docFilter: string | null = DOC

function pageUrl(page: string, dateField: string, locationField: string, from: string, to: string) {
  const filter = docFilter
    ? `'Document No.' IS '${docFilter}'`
    : `'${dateField}' IS '${navDate(from)}..${navDate(to)}' AND '${locationField}' IS '${LOCATION}'`
  return `${BASE}?company=${encodeURIComponent(COMPANY)}&page=${page}&filter=${encodeURIComponent(filter)}`
}

/**
 * Tunggu daftar NAV selesai dimuat. Isi web client NAV 2018 berada di iframe (?runinframe=1);
 * kembalikan frame itu karena semua tombol dan kolom ada di dalamnya.
 */
async function waitForList(page: Page): Promise<Frame> {
  await page.waitForLoadState('domcontentloaded')
  await page.waitForFunction(() => /- Microsoft Dynamics NAV$/.test(document.title) && !/^Microsoft Dynamics NAV$/.test(document.title), null, { timeout: 90_000 })
  let frame: Frame | undefined
  for (let i = 0; i < 60 && !frame; i++) {
    frame = page.frames().find((f) => f.url().includes('runinframe=1'))
    if (!frame) await page.waitForTimeout(500)
  }
  if (!frame) throw new Error('Frame isi NAV (runinframe) tidak ditemukan')
  await frame.locator('.ribbon-container.loaded:not([aria-hidden="true"])').first().waitFor({ state: 'visible', timeout: 60_000 })
  await page.waitForTimeout(1500)
  return frame
}

/** Tombol "Open in Excel" ada di grup Page pada tab ribbon HOME; buka tab HOME bila belum terlihat. */
async function openInExcelButton(frame: Frame) {
  const button = frame.locator('a.ms-cui-ctl-large', { hasText: /Open in\s*Excel/i }).first()
  if (await button.isVisible().catch(() => false)) return button
  await frame.locator('li.ms-cui-tt[title="Home"] a.ms-cui-tt-a').first().click()
  await button.waitFor({ state: 'visible', timeout: 20_000 })
  return button
}

/** Buka halaman lewat menu navigasi role center (mis. "Posted Documents Sales"). */
async function openViaMenu(page: Page, menuTitle: string, expectedTitle: RegExp): Promise<Frame> {
  await page.goto(`${BASE}?company=${encodeURIComponent(COMPANY)}`, { waitUntil: 'domcontentloaded', timeout: 90_000 })
  const home = await waitForList(page)
  const found = await home.evaluate((title) => {
    const el = [...document.querySelectorAll('a')].find((a) => (a as HTMLElement).title === title) as HTMLElement | undefined
    el?.click()
    return Boolean(el)
  }, menuTitle)
  if (!found) throw new Error(`Menu "${menuTitle}" tidak ditemukan di NAV`)
  await page.waitForFunction((source) => new RegExp(source).test(document.title), expectedTitle.source, { timeout: 90_000 })
  return waitForList(page)
}

/** Filter kolom lewat NAV: klik kanan judul kolom → Filter... → isi nilai → OK. */
async function filterColumn(page: Page, frame: Frame, column: string, value: string) {
  const header = frame.locator(`th[abbr="${column}"]`).first()
  await header.waitFor({ state: 'visible', timeout: 30_000 })
  await header.click({ button: 'right' })
  await frame.locator('[role="menuitem"]', { hasText: /^Filter/ }).first().click()
  const dialog = frame.locator('[role="dialog"]').last()
  const input = dialog.locator('input').first()
  await input.waitFor({ state: 'visible', timeout: 15_000 })
  await input.fill(value)
  await dialog.getByRole('button', { name: 'OK' }).click()
  await dialog.waitFor({ state: 'hidden', timeout: 30_000 }).catch(() => {})
  await page.waitForTimeout(2500)
}

/** Buka halaman sumber dengan filter tanggal + lokasi; kembalikan frame isinya. */
async function openSource(page: Page, source: Source, from: string, to: string): Promise<Frame> {
  if (!source.menu) {
    await page.goto(pageUrl(source.page, source.dateField, source.locationField, from, to), { waitUntil: 'domcontentloaded', timeout: 90_000 })
    return waitForList(page)
  }
  const frame = await openViaMenu(page, source.menu, /Posted Sales Shipments/)
  await filterColumn(page, frame, source.dateField, `${navDate(from)}..${navDate(to)}`)
  await filterColumn(page, frame, source.locationField, LOCATION)
  return frame
}

async function probe(page: Page, frame: Frame, source: (typeof SOURCES)[number], dir: string) {
  const title = await page.title()
  const headers = await frame.locator('th').allInnerTexts().catch(() => [])
  const excel = await openInExcelButton(frame).then(() => 'ada').catch(() => 'TIDAK ditemukan')
  const shot = path.join(dir, `probe-${source.key}.png`)
  await page.screenshot({ path: shot, fullPage: false }).catch(() => {})
  log(`[probe] ${source.label}: judul "${title}" | tombol Open in Excel ${excel} | kolom: ${headers.map((h) => h.replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 30).join(' | ')}`)
  log(`[probe] screenshot: ${shot}`)
}

async function download(page: Page, frame: Frame, source: { key: string }, dir: string) {
  const button = await openInExcelButton(frame)
  const [file] = await Promise.all([page.waitForEvent('download', { timeout: 120_000 }), button.click()])
  const target = path.join(dir, docFilter ? `${source.key}-${docFilter}.xlsx` : `${source.key}-${jakartaDate()}.xlsx`)
  await file.saveAs(target)
  return target
}

/**
 * Buang baris lokasi lain (pengaman bila filter lokasi di alamat NAV tidak diterapkan).
 * Saat mengambil per dokumen, baris tanpa lokasi juga disimpan: item biaya/non-stok (mis. BIA-...) tidak punya lokasi.
 */
function keepLocation(rows: Record<string, any>[], locationField: string) {
  const locationKey = normalizeKey(locationField)
  return rows.filter((row) => {
    const entry = Object.entries(row).find(([k]) => normalizeKey(k) === locationKey)
    const value = String(entry?.[1] ?? '').trim().toUpperCase()
    return !entry || value === LOCATION || (docFilter != null && value === '')
  })
}

function readRows(file: string): Record<string, any>[] {
  const workbook = XLSX.read(fs.readFileSync(file), { type: 'buffer' })
  const sheet = workbook.Sheets[workbook.SheetNames[0]]
  const asArrays = XLSX.utils.sheet_to_json(sheet, { defval: null, header: 1 }) as unknown[][]
  return XLSX.utils.sheet_to_json(sheet, { defval: null, range: findNavHeaderRowIndex(asArrays) }) as Record<string, any>[]
}

// ── Riwayat sinkronisasi (nav_sync_run) ─────────────────────────────────────
type Db = ReturnType<typeof createClient<any>>
let run: { db: Db; id: number } | null = null
const report: string[] = []
/** Catat ke log dan ke ringkasan yang tampil di SCM Tower. */
function note(message: string) { log(message); report.push(message.trim()) }

async function finishRun(status: 'done' | 'failed', error?: string) {
  if (!run) return
  await run.db.from('nav_sync_run').update({
    status, finished_at: new Date().toISOString(), summary: report.join('\n') || null, error: error ?? null,
  }).eq('id', run.id)
  run = null
}

const summary = (r?: StepResult) => (r ? `${r.inserted} baru${DRY_RUN ? ' (uji coba)' : ''}, ${r.skipped} dilewati dari ${r.total}${r.note ? ` · ${r.note}` : ''}` : '-')

async function main() {
  if (!env.NAV_USERNAME || !env.NAV_PASSWORD) {
    if (!flag('windows-auth')) throw new Error('NAV_USERNAME dan NAV_PASSWORD belum diisi di scripts/nav-sync/.env (atau pakai --windows-auth)')
  }
  if (!PROBE && (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY)) throw new Error('Koneksi Supabase (.env.local) tidak ditemukan')

  const db = PROBE ? null : createClient<any>(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } })

  // Sinkronisasi sungguhan dicatat di nav_sync_run; satu proses saja dalam satu waktu.
  if (db && !DRY_RUN && !SETUP) {
    const runId = Number(option('run-id') ?? 0) || null
    const since = new Date(Date.now() - 30 * 60_000).toISOString()
    const { data: busy, error: busyError } = await db.from('nav_sync_run').select('id').eq('status', 'running').gte('started_at', since).limit(1)
    if (busyError) log(`Peringatan: riwayat sinkronisasi tidak bisa dibaca (${busyError.message}). Jalankan migrasi v56.`)
    else if (busy?.length && busy[0].id !== runId) {
      log(`Sinkronisasi lain (#${busy[0].id}) sedang berjalan. Proses ini dilewati.`)
      return
    } else if (runId) {
      await db.from('nav_sync_run').update({ status: 'running', started_at: new Date().toISOString() }).eq('id', runId)
      run = { db, id: runId }
    } else {
      const { data: created } = await db.from('nav_sync_run')
        .insert({ trigger: 'schedule', status: 'running', requested_by: 'Jadwal otomatis', started_at: new Date().toISOString() })
        .select('id').single()
      if (created) run = { db, id: Number(created.id) }
    }
  }

  const to = jakartaDate()
  const from = jakartaDate(-(DAYS - 1))
  const dir = path.join(ARCHIVE, to)
  fs.mkdirSync(dir, { recursive: true })
  log(`Mulai ${PROBE ? 'probe' : DRY_RUN ? 'uji coba' : 'sinkronisasi'} NAV: ${from} s/d ${to} (${[...ONLY].join(', ')})`)

  // Profil Chrome tetap: pengaturan kolom NAV (Personalize) disimpan di browser dan dipakai lagi tiap jalan.
  const launch = () => chromium.launchPersistentContext(PROFILE_DIR, {
    channel: 'chrome',
    headless: !(flag('headed') || SETUP),
    acceptDownloads: true,
    viewport: SETUP ? null : { width: 1600, height: 900 },
    // --windows-auth: pakai login Windows yang sedang aktif (tanpa username/password di .env).
    args: flag('windows-auth') ? [`--auth-server-allowlist=${new URL(BASE).hostname}`] : [],
    ...(flag('windows-auth') ? {} : { httpCredentials: { username: env.NAV_USERNAME!, password: env.NAV_PASSWORD! } }),
  })
  // PC kantor (RAM 4 GB) kadang terlalu sibuk sehingga Chrome tidak sempat terbuka (18 Nov 16:00):
  // tunggu sebentar lalu coba sekali lagi sebelum menyerah.
  let context: Awaited<ReturnType<typeof launch>>
  try {
    context = await launch()
  } catch (error) {
    const firstLine = String((error as Error)?.message ?? error).split(/\r?\n/)[0]
    log(`Chrome gagal terbuka (${firstLine}), mencoba lagi dalam 60 detik`)
    await new Promise(resolve => setTimeout(resolve, 60_000))
    context = await launch()
  }
  const browser = { close: () => context.close() }
  const page = context.pages()[0] ?? await context.newPage()

  if (SETUP) {
    // Buka halaman yang dipakai script; pemilik akun menambah kolom lewat Personalize lalu menutup jendela.
    for (const source of SOURCES.filter((s) => ONLY.has(s.key))) {
      const tab = source.key === SOURCES.find((s) => ONLY.has(s.key))!.key ? page : await context.newPage()
      await tab.goto(`${BASE}?company=${encodeURIComponent(COMPANY)}&page=${source.page}`, { waitUntil: 'domcontentloaded' })
    }
    log('Mode setup: atur kolom di jendela Chrome yang terbuka (Personalize), lalu tutup jendelanya.')
    await new Promise<void>((resolve) => context.on('close', () => resolve()))
    log('Mode setup selesai.')
    return
  }

  let failed = false
  // Header yang gagal diambil: bagian ILE yang bergantung padanya dilewati (PSS → Outbound, PTR → Receiving).
  const skipIle = new Set<'outbound' | 'receiving'>()
  try {
    for (const source of SOURCES) {
      if (!ONLY.has(source.key)) continue
      try {
        // NAV kadang lambat/menu belum siap: coba ulang sekali dengan membuka halaman dari awal.
        let frame: Frame
        try {
          frame = await openSource(page, source, from, to)
        } catch (error) {
          log(`${source.label}: percobaan pertama gagal (${formatError(error).split('\n')[0]}), mencoba lagi`)
          await page.waitForTimeout(5000)
          frame = await openSource(page, source, from, to)
        }
        if (PROBE) { await probe(page, frame, source, dir); continue }

        const file = await download(page, frame, source, dir)
        const downloaded = readRows(file)
        // Pengaman bila filter lokasi di alamat NAV tidak diterapkan: buang baris lokasi lain.
        const rows = keepLocation(downloaded, source.locationField)
        log(`${source.label}: ${downloaded.length} baris diunduh, ${rows.length} baris ${LOCATION} → ${file}`)
        if (DOC) {
          // Tampilkan apa yang ada di NAV untuk dokumen ini, termasuk lokasi/tanggal yang tersaring.
          for (const row of downloaded.slice(0, 30)) {
            const pick = (key: string) => String(Object.entries(row).find(([k]) => normalizeKey(k) === normalizeKey(key))?.[1] ?? '')
            log(`  ${pick('Posting Date')} | ${pick('Document Type')} | ${pick('Item No.')} | lokasi ${pick('Location Code')} | qty ${pick('Quantity')} | entry ${pick('Entry No.')}`)
          }
        }
        const name = path.basename(file)
        if (source.key === 'pss') note(`PSS Header: ${summary(await ingestPssHeader(db!, rows, name, { dryRun: DRY_RUN }))}`)
        if (source.key === 'ptr') note(`PTR Header: ${summary(await ingestPtrHeader(db!, rows, name, { dryRun: DRY_RUN }))}`)
        if (source.key === 'ile') {
          const result = await ingestIle(db!, rows, name, { dryRun: DRY_RUN, skip: [...skipIle] })
          note(`ILE → Receiving: ${skipIle.has('receiving') ? 'dilewati (PTR Header gagal)' : summary(result.receiving)}`)
          note(`ILE → Outbound: ${skipIle.has('outbound') ? 'dilewati (PSS Header gagal)' : summary(result.outbound)}`)
          note(`ILE → PTS crossdocking: ${summary(result.pts)}`)
          for (const error of result.errors) { failed = true; note(`GAGAL ${error}`) }
        }
      } catch (error) {
        failed = true
        const shot = path.join(dir, `error-${source.key}.png`)
        await page.screenshot({ path: shot }).catch(() => {})
        log(`GAGAL ${source.label}: ${formatError(error)} (screenshot: ${shot})`)
        report.push(`GAGAL ${source.label}: ${formatError(error).split('\n')[0]}`)
        // Header gagal: detail yang bergantung padanya tidak diambil dulu (akan masuk di sinkron berikutnya).
        if (source.key === 'pss') skipIle.add('outbound')
        if (source.key === 'ptr') skipIle.add('receiving')
      }
    }

    // Susulan: PSS MDN-PAR yang belum punya detail (mis. hanya berisi item biaya tanpa lokasi) diambil per dokumen.
    if (!DOC && !PROBE && db && ONLY.has('ile') && !skipIle.has('outbound')) {
      try { await fillMissingPssDetails(page, db, from, to, dir) } catch (error) { log(`Peringatan susulan detail PSS: ${formatError(error)}`) }
    }

    // POGA ekspedisi untuk Rekapan PQ Ekspedisi; gagal di sini tidak memengaruhi PSS/PTR/ILE.
    if (!DOC && !PROBE && db && ONLY.has('poga')) {
      try {
        await syncFreightPo(page, db, from, dir)
      } catch (error) {
        failed = true
        await page.screenshot({ path: path.join(dir, 'error-poga.png') }).catch(() => {})
        note(`GAGAL POGA ekspedisi: ${formatError(error).split('\n')[0]}`)
      }
    }
  } finally {
    await browser.close()
  }
  if (!PROBE && db) {
    try { await noteMissingCustomers(db, from) } catch (error) { log(`Peringatan cek customer: ${formatError(error)}`) }
  }
  log(failed ? 'Selesai dengan kegagalan. Data bisa di-upload manual seperti biasa.' : 'Selesai.')
  await finishRun(failed ? 'failed' : 'done', failed ? 'Sebagian data gagal diambil' : undefined)
  if (failed) process.exitCode = 1
}

/** Bulan nomor dokumen NAV ("2611") dari 2 bulan sebelum `from` s/d bulan ini; PA/penerimaan bisa menyusul. */
function pogaMonths(from: string) {
  const [y, m] = from.split('-').map(Number)
  const end = jakartaDate().slice(0, 7)
  const months: string[] = []
  for (let i = -2; ; i++) {
    const month = new Date(Date.UTC(y, m - 1 + i, 1)).toISOString().slice(0, 7)
    if (month > end) return months
    if (month >= DATA_START_MONTH) months.push(month.slice(2, 4) + month.slice(5, 7))
  }
}

/** Purchase Orders, Purchase Lines, dan Posted Purchase Receipts vendor trucking → tabel freight_po. */
async function syncFreightPo(page: Page, db: Db, from: string, dir: string) {
  if (!DRY_RUN) {
    const { error } = await db.from('freight_po').select('poga_no').limit(1)
    if (error) { log(`POGA ekspedisi dilewati: ${error.message} (jalankan migrasi v73)`); return }
  }
  const numbers = pogaMonths(from).map((month) => `POGA-${month}*`).join('|')
  const vendors = FREIGHT_VENDORS.map((vendor) => vendor.code).join('|')
  const fetchList = async (key: string, navPage: string, numberField: string) => {
    const filter = `'${numberField}' IS '${numbers}' AND 'Buy-from Vendor No.' IS '${vendors}'`
    const open = async () => {
      await page.goto(`${BASE}?company=${encodeURIComponent(COMPANY)}&page=${navPage}&filter=${encodeURIComponent(filter)}`, { waitUntil: 'domcontentloaded', timeout: 90_000 })
      return waitForList(page)
    }
    const frame = await open().catch(async () => { await page.waitForTimeout(5000); return open() })
    const rows = readRows(await download(page, frame, { key }, dir))
    log(`${key}: ${rows.length} baris diunduh`)
    return rows
  }
  const orders = await fetchList('poga', env.NAV_PAGE_PO || '9307', 'No.')
  const lines = await fetchList('poga-lines', env.NAV_PAGE_PO_LINES || '518', 'Document No.')
  const receipts = await fetchList('poga-ppr', env.NAV_PAGE_PPR || '145', 'Order No.')
  // Vendor bisa melayani cabang lain: hanya lokasi Medan (atau kosong) yang disimpan.
  const pos = mapFreightPos(orders, lines, receipts).filter((po) => !po.location_code || po.location_code === LOCATION)
  if (DRY_RUN) {
    for (const po of pos) log(`  ${JSON.stringify(po)}`)
  } else if (pos.length) {
    // Hanya kolom NAV yang dikirim, jadi isian user (PA, SPAB, trip) tidak tertimpa.
    const { error } = await db.from('freight_po').upsert(pos.map((po) => ({ ...po, synced_at: new Date().toISOString() })), { onConflict: 'poga_no' })
    if (error) throw new Error(error.message)
  }
  note(`POGA ekspedisi: ${pos.length} ${DRY_RUN ? 'terbaca (uji coba)' : 'diperbarui'}`)
}

const MAX_FILL_DOCS = 10

async function fillMissingPssDetails(page: Page, db: ReturnType<typeof createClient<any>>, from: string, to: string, dir: string) {
  const { data: headers } = await db.from('outbound_header').select('pss_no').gte('document_date', from).not('pss_no', 'is', null)
  const pssNos = [...new Set((headers ?? []).map((row: any) => String(row.pss_no).trim()))]
  if (!pssNos.length) return
  const { data: details } = await db.from('outbound_detail').select('document_no').in('document_no', pssNos)
  const withDetail = new Set((details ?? []).map((row: any) => String(row.document_no).trim()))
  const missing = pssNos.filter((no) => !withDetail.has(no)).slice(0, MAX_FILL_DOCS)
  if (!missing.length) return

  const ile = SOURCES.find((source) => source.key === 'ile')!
  const filled: string[] = []
  const empty: string[] = []
  for (const pss of missing) {
    docFilter = pss
    try {
      const frame = await openSource(page, ile, from, to)
      const file = await download(page, frame, ile, dir)
      const rows = keepLocation(readRows(file), ile.locationField)
      const result = await ingestIle(db, rows, path.basename(file), { dryRun: DRY_RUN })
      if ((result.outbound?.inserted ?? 0) > 0) filled.push(pss)
      else empty.push(pss)
    } catch (error) {
      log(`Susulan ${pss} gagal: ${formatError(error).split('\n')[0]}`)
    } finally {
      docFilter = null
    }
  }
  if (filled.length) note(`Detail PSS susulan (item tanpa lokasi): ${filled.join(', ')}`)
  if (empty.length) log(`PSS tanpa ILE di NAV: ${empty.join(', ')}`)
}

/** PSS dengan kode customer yang belum ada di master Customer (MTA tidak bisa dihitung). */
async function noteMissingCustomers(db: ReturnType<typeof createClient<any>>, from: string) {
  const { data: rows } = await db.from('outbound_header').select('customer_no, customer_name').gte('document_date', from).not('customer_no', 'is', null)
  const names = new Map<string, string>()
  for (const row of rows ?? []) names.set(String(row.customer_no), String(row.customer_name ?? row.customer_no))
  if (!names.size) return
  const { data: known } = await db.from('customers').select('customer_code').in('customer_code', [...names.keys()])
  for (const row of known ?? []) names.delete(String(row.customer_code))
  if (names.size) note(`Customer belum di master: ${[...names.values()].join(', ')}`)
}

main().catch(async (error) => {
  log(`GAGAL: ${formatError(error)}`)
  await finishRun('failed', formatError(error).slice(0, 500)).catch(() => {})
  process.exitCode = 1
})
