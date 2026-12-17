import { decodeDriverSession, encodeDriverSession, type DriverSession } from '@/lib/driverAuth'
import {
  DriverAccessError, DriverInputError, assertTripDriver, recordAppVersion, authenticateDriver, changeDefaultPin, changeDriverPin, checkEndTripLocation, finishTrip,
  answerPing, getTripClosingSummary, pollPing, savePushToken, getTripCostDetails, isDriverActive, listDriverTripHistory, listDriverTrips, pinLockedMessage, recordExpense, recordFuel, saveLocations,
  startTrip, storeDriverImage, submitFailedDelivery, submitPod, updateDeliverySequence,
} from '@/lib/driver-service'

type Context = { params: Promise<{ action: string }> }

const json = (body: unknown, status = 200) => Response.json(body, { status })

/** Koordinat HP yang dikirim bersama End Trip (opsional). */
function positionFrom(body: any) {
  const latitude = Number(body?.latitude)
  const longitude = Number(body?.longitude)
  return body?.latitude != null && body?.longitude != null && Number.isFinite(latitude) && Number.isFinite(longitude) ? { latitude, longitude } : null
}

async function requireSession(request: Request): Promise<DriverSession> {
  const token = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '')
  const session = decodeDriverSession(token)
  if (!session || !(await isDriverActive(session.id))) {
    throw new DriverAccessError('Sesi berakhir, silakan login ulang')
  }
  // Catat versi aplikasi (aplikasi lama tanpa header dianggap "< 1.1.0"); kegagalan tidak menghentikan permintaan.
  try { await recordAppVersion(session.id, request.headers.get('x-app-version')) } catch { /* opsional */ }
  return session
}

function toResponse(error: unknown) {
  if (error instanceof DriverInputError) return json({ error: error.message }, 400)
  if (error instanceof DriverAccessError) {
    return json({ error: error.message }, error.message.startsWith('Sesi') ? 401 : 403)
  }
  console.error('[api/driver]', error)
  return json({ error: 'Terjadi kesalahan pada server' }, 500)
}

export async function GET(request: Request, context: Context) {
  try {
    const { action } = await context.params
    const session = await requireSession(request)
    if (action === 'trips') return json({ trips: await listDriverTrips(session.id) })
    if (action === 'history') return json({ trips: await listDriverTripHistory(session.id) })
    if (action === 'summary') {
      const tripNo = new URL(request.url).searchParams.get('trip_id') ?? ''
      return json({ summary: await getTripClosingSummary(session.id, tripNo) })
    }
    if (action === 'costs') {
      const tripNo = new URL(request.url).searchParams.get('trip_id') ?? ''
      return json(await getTripCostDetails(session.id, tripNo))
    }
    return json({ error: 'Tidak ditemukan' }, 404)
  } catch (error) {
    return toResponse(error)
  }
}

export async function POST(request: Request, context: Context) {
  try {
    const { action } = await context.params

    if (action === 'login') {
      const { username, pin } = await request.json()
      const result = await authenticateDriver(String(username ?? ''), String(pin ?? ''))
      if (result.status === 'ok') return json({ token: encodeDriverSession(result.session), driver: result.session })
      if (result.status === 'must_change_pin') return json({ mustChangePin: true })
      if (result.status === 'inactive') return json({ error: 'Akun driver ini sedang dinonaktifkan' }, 403)
      if (result.status === 'locked') return json({ error: pinLockedMessage(result.minutes) }, 429)
      return json({ error: 'Username atau PIN salah' }, 401)
    }

    if (action === 'change-pin') {
      const { username, pin, newPin } = await request.json()
      const session = await changeDefaultPin(String(username ?? ''), String(pin ?? ''), String(newPin ?? ''))
      return json({ token: encodeDriverSession(session), driver: session })
    }

    const session = await requireSession(request)

    if (action === 'upload') {
      const form = await request.formData()
      const file = form.get('file')
      if (!(file instanceof File)) throw new DriverInputError('File foto tidak ditemukan')
      // Sebagian klien tidak mengirim tipe file; foto dari aplikasi selalu JPEG.
      const untyped = !file.type || file.type === 'application/octet-stream'
      const contentType = untyped ? (/\.png$/i.test(file.name) ? 'image/png' : 'image/jpeg') : file.type
      const takenAt = form.get('taken_at')
      const path = await storeDriverImage(new Uint8Array(await file.arrayBuffer()), contentType, session.id, typeof takenAt === 'string' ? takenAt : null)
      return json({ path })
    }

    const body = await request.json()
    if (action === 'pin') {
      await changeDriverPin(session.id, String(body.currentPin ?? ''), String(body.newPin ?? ''))
      return json({ ok: true })
    }
    switch (action) {
      case 'trip-start':
        return json(await startTrip(session.id, String(body.trip_id), body.odometer_start == null ? null : Number(body.odometer_start)))
      case 'trip-finish':
        return json({ summary: await finishTrip(session.id, String(body.trip_id), body.odometer_end == null ? null : Number(body.odometer_end), positionFrom(body)) })
      case 'trip-finish-check':
        // Aplikasi bisa memanggil ini untuk menonaktifkan tombol End Trip saat di luar radius gudang.
        await assertTripDriver(String(body.trip_id), session.id, 'mengakhiri trip')
        return json(await checkEndTripLocation(session.id, String(body.trip_id), positionFrom(body)))
      case 'fuel':
        await recordFuel(session.id, body)
        return json({ ok: true })
      case 'expense':
        await recordExpense(session.id, body)
        return json({ ok: true })
      case 'pod':
        await submitPod(session.id, session.driver_name, body)
        return json({ ok: true })
      case 'failed':
        await submitFailedDelivery(session.id, body)
        return json({ ok: true })
      case 'locations':
        await saveLocations(session.id, Array.isArray(body.points) ? body.points : [])
        return json({ ok: true })
      case 'push-token': {
        const token = String(body.token ?? '').slice(0, 200)
        if (!/^Expo(nent)?PushToken\[.+\]$/.test(token)) return json({ error: 'Token tidak valid' }, 400)
        await savePushToken(session.id, token)
        return json({ ok: true })
      }
      case 'ping-poll':
        return json(await pollPing(session.id, body.status ?? null))
      case 'ping-reply':
        await answerPing(session.id, body)
        return json({ ok: true })
      case 'sequence':
        await updateDeliverySequence(session.id, Array.isArray(body.updates) ? body.updates : [])
        return json({ ok: true })
      default:
        return json({ error: 'Tidak ditemukan' }, 404)
    }
  } catch (error) {
    return toResponse(error)
  }
}
