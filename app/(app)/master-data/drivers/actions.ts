'use server'

import { supabaseAdmin } from '@/lib/supabaseAdmin'
import { DEFAULT_DRIVER_PIN, hashPin, isDefaultPin, isValidNewPin } from '@/lib/driverAuth'
import { requireAuthenticatedUser } from '@/lib/requireUser'

export type DriverRow = {
  id: number
  driver_code: string
  driver_name: string
  role: 'Driver' | 'Helper'
  sim_no: string | null
  phone: string | null
  is_active: boolean
  notes: string | null
  username?: string | null
  /** Hanya dikirim saat admin mengganti PIN; nilai tersimpan tidak pernah dikembalikan ke browser. */
  pin?: string | null
  pin_is_default?: boolean
  /** Versi aplikasi Android terakhir yang dipakai (migrasi v58). */
  app_version?: string | null
  app_seen_at?: string | null
}

export async function getDrivers() {
  await requireAuthenticatedUser()
  const { data, error } = await supabaseAdmin
    .from('master_driver')
    .select('*')
    .order('driver_name')
  if (error) throw error
  return (data ?? []).map(({ pin, ...driver }) => ({
    ...driver,
    pin: null,
    pin_is_default: isDefaultPin(pin),
  })) as DriverRow[]
}

export async function getNextDriverCode(role: 'Driver' | 'Helper'): Promise<string> {
  await requireAuthenticatedUser()
  const prefix = role === 'Driver' ? 'DRV-' : 'HLP-'
  const { data, error } = await supabaseAdmin
    .from('master_driver')
    .select('driver_code')
    .ilike('driver_code', `${prefix}%`)

  if (error) {
    console.error('Error fetching driver codes:', error)
    return `${prefix}001`
  }

  let maxNum = 0
  for (const row of data ?? []) {
    const code = String(row.driver_code ?? '').trim().toUpperCase()
    if (code.startsWith(prefix)) {
      const numPart = code.slice(prefix.length).replace(/[^0-9]/g, '')
      const n = parseInt(numPart, 10)
      if (!isNaN(n) && n > maxNum) {
        maxNum = n
      }
    }
  }

  const nextNum = maxNum + 1
  return `${prefix}${String(nextNum).padStart(3, '0')}`
}

export type UpsertDriverResult = { ok: true } | { ok: false; error: string }

/**
 * Hasil dikembalikan sebagai nilai (bukan throw) karena pesan error dari Server Action
 * disamarkan di production (React error #441), sehingga admin tidak bisa membaca penyebabnya.
 *
 * Driver baru otomatis memakai PIN default 123456; driver wajib menggantinya saat login pertama
 * (lihat authenticateDriver di lib/driver-service). `reset_pin` mengembalikan PIN ke default.
 */
export async function upsertDriver(driver: Partial<DriverRow> & { id?: number; reset_pin?: boolean }): Promise<UpsertDriverResult> {
  await requireAuthenticatedUser()
  try {
    // Versi aplikasi diisi oleh aplikasi driver sendiri, bukan dari form admin.
    const { id, pin, reset_pin, pin_is_default: _pinIsDefault, app_version: _appVersion, app_seen_at: _appSeenAt, ...payload } = driver

    const username = payload.username?.trim().toLowerCase() || null
    if (username && !/^[a-z0-9._@-]+$/.test(username)) {
      return { ok: false, error: 'Username hanya boleh huruf kecil, angka, titik, garis bawah, strip, dan @.' }
    }
    payload.username = username

    if (username) {
      let dupQuery = supabaseAdmin.from('master_driver').select('driver_code, driver_name').eq('username', username).limit(1)
      if (id) dupQuery = dupQuery.neq('id', id)
      const { data: dup, error: dupError } = await dupQuery
      if (dupError) return { ok: false, error: dupError.message }
      if (dup?.length) return { ok: false, error: `Username "${username}" sudah dipakai ${dup[0].driver_code} (${dup[0].driver_name}). Gunakan username lain.` }
    }

    const newPin = pin?.trim()
    if (reset_pin) {
      Object.assign(payload, { pin: DEFAULT_DRIVER_PIN, pin_failed_attempts: 0, pin_locked_until: null })
    } else if (newPin) {
      if (!isValidNewPin(newPin)) return { ok: false, error: 'PIN harus 6 angka dan tidak boleh 123456' }
      // PIN baru dari admin sekaligus membuka kunci percobaan PIN driver.
      Object.assign(payload, { pin: hashPin(newPin), pin_failed_attempts: 0, pin_locked_until: null })
    } else if (!id) {
      Object.assign(payload, { pin: DEFAULT_DRIVER_PIN })
    }

    if (!id && (!payload.driver_code || !payload.driver_code.trim())) {
      payload.driver_code = await getNextDriverCode(payload.role ?? 'Driver')
    }

    const { error } = id
      ? await supabaseAdmin.from('master_driver').update(payload).eq('id', id)
      : await supabaseAdmin.from('master_driver').insert(payload)
    if (error) {
      if (error.code === '23505') {
        if (error.message.includes('driver_code')) return { ok: false, error: `Kode ${payload.driver_code} sudah dipakai. Klik tombol refresh pada kolom kode.` }
        if (error.message.includes('username')) return { ok: false, error: `Username "${username}" sudah dipakai. Gunakan username lain.` }
      }
      return { ok: false, error: error.message }
    }
    return { ok: true }
  } catch (e: any) {
    return { ok: false, error: e?.message ?? 'Gagal menyimpan data kru' }
  }
}

export async function deleteDriver(id: number) {
  await requireAuthenticatedUser()
  const { error } = await supabaseAdmin.from('master_driver').delete().eq('id', id)
  if (error) throw error
}
