import { useEffect, useState } from 'react'
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native'
import { useLocalSearchParams, useRouter } from 'expo-router'
import Ionicons from '@expo/vector-icons/Ionicons'
import { useTrips } from '../../src/hooks'
import { enqueue } from '../../src/queue'
import { resumeTracking, startTracking } from '../../src/tracker'
import { TrackingSetupCard } from '../../src/TrackingSetupCard'
import { promptTrackingSetup } from '../../src/device-check'
import { dropPoints, isHelperTrip, isStopDone, nextStop, planDistance, vehicleLabel, type DropPoint, type Stop } from '../../src/trips'
import { ActionTile, Button, Card, ErrorText, Field, InfoRow, Notice, ProgressBar, Screen, SectionTitle, StatusPill, notifySaved } from '../../src/ui'
import { colors, radius } from '../../src/theme'

function StopRow({ stop, index, isNext, isLast, onPress }: { stop: Stop; index: number; isNext: boolean; isLast: boolean; onPress: () => void }) {
  const done = isStopDone(stop)
  const failed = stop.status === 'Failed Delivery'
  const dotStyle = done ? (failed ? styles.dotFailed : styles.dotDone) : isNext ? styles.dotNext : styles.dotTodo
  return (
    <View style={styles.stopRow}>
      <View style={styles.rail}>
        <View style={[styles.dot, dotStyle]}>
          {done
            ? <Ionicons name={failed ? 'close' : 'checkmark'} size={14} color="#FFFFFF" />
            : <Text style={[styles.dotText, isNext && styles.dotTextNext]}>{index + 1}</Text>}
        </View>
        {!isLast ? <View style={[styles.line, done && styles.lineDone]} /> : null}
      </View>
      <Pressable
        accessibilityRole="button"
        onPress={onPress}
        style={({ pressed }) => [styles.stopCard, isNext && styles.stopCardNext, pressed && styles.stopCardPressed]}
      >
        {isNext ? <Text style={styles.nextLabel}>Tujuan berikutnya</Text> : null}
        <Text style={styles.stopName}>{stop.customer_name ?? '-'}</Text>
        <Text style={styles.meta}>{stop.reference_no} · {stop.destination_city ?? '-'}</Text>
        <View style={styles.stopFooter}>
          <StatusPill status={stop.status} />
          <Ionicons name="chevron-forward" size={18} color={colors.textSoft} />
        </View>
      </Pressable>
    </View>
  )
}

/** Sebelum trip dimulai: satu kartu per titik tujuan, bisa dinaikkan/diturunkan. */
function DropPointRow({ point, index, total, onMove }: { point: DropPoint; index: number; total: number; onMove: (delta: -1 | 1) => void }) {
  return (
    <View style={styles.stopRow}>
      <View style={styles.rail}>
        <View style={[styles.dot, styles.dotTodo]}><Text style={styles.dotText}>{index + 1}</Text></View>
        {index < total - 1 ? <View style={styles.line} /> : null}
      </View>
      <View style={[styles.stopCard, styles.dropCard]}>
        <View style={styles.dropBody}>
          <Text style={styles.stopName}>{point.customer_name ?? '-'}</Text>
          <Text style={styles.meta}>{point.destination_city ?? '-'} · {point.stops.length} PSS/SJ</Text>
          <Text style={styles.refs}>{point.stops.map(stop => stop.reference_no).join(', ')}</Text>
        </View>
        <View style={styles.moveButtons}>
          <Pressable accessibilityLabel="Naikkan urutan" disabled={index === 0} onPress={() => onMove(-1)} style={[styles.moveButton, index === 0 && styles.moveDisabled]}>
            <Ionicons name="chevron-up" size={22} color={colors.navy} />
          </Pressable>
          <Pressable accessibilityLabel="Turunkan urutan" disabled={index === total - 1} onPress={() => onMove(1)} style={[styles.moveButton, index === total - 1 && styles.moveDisabled]}>
            <Ionicons name="chevron-down" size={22} color={colors.navy} />
          </Pressable>
        </View>
      </View>
    </View>
  )
}

export default function TripScreen() {
  const { tripNo } = useLocalSearchParams<{ tripNo: string }>()
  const router = useRouter()
  const { trips } = useTrips()
  const trip = trips.find(row => row.trip_no === tripNo)
  const [odometer, setOdometer] = useState('')
  const [error, setError] = useState('')
  // Urutan titik tujuan yang diatur driver sebelum mulai (key drop point).
  const [order, setOrder] = useState<string[] | null>(null)

  // Driver membuka trip yang berjalan: hidupkan lagi pelacakan bila Android sempat menghentikannya.
  const resumeFor = trip?.started_at && !isHelperTrip(trip) ? trip.trip_no : null
  useEffect(() => { if (resumeFor) void resumeTracking(resumeFor) }, [resumeFor])

  if (!trip) return <Screen><Text style={styles.meta}>Trip tidak ditemukan.</Text></Screen>

  const basePoints = dropPoints(trip.stops)
  const points = order
    ? [...basePoints].sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key))
    : basePoints

  function move(index: number, delta: -1 | 1) {
    const keys = points.map(point => point.key)
    const target = index + delta
    if (target < 0 || target >= keys.length) return
    ;[keys[index], keys[target]] = [keys[target], keys[index]]
    setOrder(keys)
  }

  function start() {
    const value = parseInt(odometer, 10)
    if (!Number.isInteger(value) || value < 0) return setError('Isi KM awal sesuai odometer kendaraan')
    setError('')
    const lastKm = trip?.last_odometer
    if (lastKm != null && value < lastKm) {
      Alert.alert(
        'KM lebih kecil dari KM terakhir',
        `KM terakhir kendaraan ini ${lastKm.toLocaleString('id-ID')}, yang diisi ${value.toLocaleString('id-ID')}. Pastikan angkanya benar.`,
        [{ text: 'Periksa Lagi', style: 'cancel' }, { text: 'Tetap Mulai', onPress: () => showPlan(value) }],
      )
      return
    }
    showPlan(value)
  }

  /** Pop-up rencana trip: jumlah PSS/SJ, drop point, perkiraan jarak, dan urutannya. */
  function showPlan(value: number) {
    const plan = planDistance(points)
    const route = points.map((point, index) => `${index + 1}. ${point.customer_name ?? '-'} (${point.stops.length} PSS/SJ)`).join('\n')
    const missing = plan.missing ? `\n(${plan.missing} titik belum punya koordinat, tidak ikut dihitung)` : ''
    Alert.alert(
      'Rencana trip',
      `${trip!.stops.length} PSS/SJ · ${points.length} drop point\nPerkiraan jarak: ±${plan.km.toLocaleString('id-ID')} km (gudang → tujuan → gudang)${missing}\n\nUrutan:\n${route}`,
      [{ text: 'Ubah Urutan', style: 'cancel' }, { text: 'Mulai Trip', onPress: () => void beginTrip(value) }],
    )
  }

  async function beginTrip(value: number) {
    // Simpan urutan pengiriman pilihan driver sebelum trip dimulai.
    const flat = points.flatMap(point => point.stops)
    if (flat.some((stop, index) => stop.id !== trip!.stops[index]?.id)) {
      enqueue('sequence', `Urutan tujuan ${tripNo}`, { trip_id: tripNo, updates: flat.map((stop, index) => ({ id: stop.id, delivery_sequence: index + 1 })) })
    }
    enqueue('trip-start', `Mulai trip ${tripNo}`, { trip_id: tripNo, odometer_start: value })
    notifySaved('Trip dimulai. Hati-hati di jalan.')
    await startTracking(tripNo)
    // Izin lokasi, GPS, dan pembatasan baterai: tawarkan membuka pengaturannya langsung.
    // Jika izin baru diberikan, pelacakan dilanjutkan otomatis saat driver kembali ke beranda.
    await promptTrackingSetup('Agar admin bisa memantau trip saat layar mati atau aplikasi lain dibuka:')
  }

  const started = Boolean(trip.started_at)
  // Helper: lihat trip, isi POD dan biaya; Start/End Trip dan urutan tujuan oleh driver.
  const helper = isHelperTrip(trip)
  const next = nextStop(trip)
  const done = trip.stops.filter(isStopDone).length
  const allDone = !next
  const vehicle = vehicleLabel(trip)
  const encodedTrip = encodeURIComponent(tripNo)

  const footer = helper ? (
    started && next ? <Button label={`Ke Tujuan Berikutnya: ${next.customer_name ?? next.reference_no}`} onPress={() => router.push(`/stop/${next.id}`)} /> : null
  ) : !started ? (
    <>
      <Field label="KM awal (odometer)" value={odometer} onChangeText={setOdometer} keyboardType="number-pad" placeholder={trip.last_odometer != null ? `Minimal ${trip.last_odometer.toLocaleString('id-ID')}` : 'Contoh 125430'} />
      {error ? <ErrorText>{error}</ErrorText> : null}
      <Button label="Mulai Trip" onPress={start} />
    </>
  ) : allDone ? (
    <Button label="Tutup Trip & Isi KM Akhir" onPress={() => router.push(`/finish/${encodedTrip}`)} />
  ) : (
    <Button label={`Ke Tujuan Berikutnya: ${next.customer_name ?? next.reference_no}`} onPress={() => router.push(`/stop/${next.id}`)} />
  )

  return (
    <Screen footer={footer}>
      <View style={styles.hero}>
        <View style={styles.heroTop}>
          <Text style={styles.heroTrip}>{tripNo}</Text>
          <Text style={styles.heroState}>{!started ? 'Belum dimulai' : allDone ? 'Semua tujuan selesai' : 'Berjalan'}</Text>
        </View>
        <ProgressBar done={done} total={trip.stops.length} light />
        <Text style={styles.heroMeta}>{done} dari {trip.stops.length} tujuan selesai</Text>
      </View>

      <Card>
        <InfoRow icon="car-outline" label="Kendaraan" value={vehicle ?? 'Belum ditentukan admin'} />
        {trip.odometer_start != null ? <InfoRow icon="speedometer-outline" label="KM awal" value={`${trip.odometer_start.toLocaleString('id-ID')} KM`} /> : null}
        {!started && trip.last_odometer != null ? <InfoRow icon="speedometer-outline" label="KM terakhir" value={`${trip.last_odometer.toLocaleString('id-ID')} KM`} /> : null}
      </Card>

      {helper && !started && <Notice>Anda helper di trip ini. Tunggu driver memulai trip; setelah itu Anda bisa mengisi POD, gagal kirim, dan biaya.</Notice>}
      {helper && started && allDone && <Notice tone="success">Semua tujuan selesai. Driver akan menutup trip dengan KM akhir di gudang SRU.</Notice>}
      {!helper && !started && <Notice>Atur urutan tujuan dengan tombol panah, periksa kendaraan dan muatan, lalu isi KM awal untuk memulai trip.</Notice>}
      {!helper && started && <TrackingSetupCard />}
      {!helper && started && allDone && <Notice tone="success">Semua tujuan selesai. Mampir ke SPBU terakhir untuk isi BBM dan tekan Catat BBM di SPBU, lalu kembali ke gudang SRU dan tutup trip dengan KM akhir.</Notice>}

      {started && (
        <View style={styles.actions}>
          <ActionTile icon="scan-outline" label="Scan SJ" onPress={() => router.push(`/scan?tripNo=${encodedTrip}`)} />
          <ActionTile icon="water-outline" label="Catat BBM" onPress={() => router.push(`/fuel?tripNo=${encodedTrip}`)} />
          <ActionTile icon="receipt-outline" label="Biaya Lain" onPress={() => router.push(`/expense?tripNo=${encodedTrip}`)} />
        </View>
      )}

      <SectionTitle hint={started ? 'Ketuk untuk detail' : `${points.length} drop point · ${trip.stops.length} PSS/SJ`}>Urutan pengiriman</SectionTitle>
      {!started && !helper ? (
        <View>
          {points.map((point, index) => (
            <DropPointRow key={point.key} point={point} index={index} total={points.length} onMove={delta => move(index, delta)} />
          ))}
        </View>
      ) : <View>
        {trip.stops.map((stop, index) => (
          <StopRow
            key={stop.id}
            stop={stop}
            index={index}
            isNext={started && stop.id === next?.id}
            isLast={index === trip.stops.length - 1}
            onPress={() => router.push(`/stop/${stop.id}`)}
          />
        ))}
      </View>}
    </Screen>
  )
}

const styles = StyleSheet.create({
  hero: { backgroundColor: colors.midnight, borderRadius: radius.lg, padding: 16, gap: 10 },
  heroTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  heroTrip: { fontSize: 18, fontWeight: '800', color: '#FFFFFF' },
  heroState: { fontSize: 13, fontWeight: '700', color: colors.gold },
  heroMeta: { fontSize: 13, color: colors.goldLight },
  actions: { flexDirection: 'row', gap: 10 },
  meta: { fontSize: 14, color: colors.textSoft },
  stopRow: { flexDirection: 'row', gap: 12 },
  rail: { width: 28, alignItems: 'center' },
  dot: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center', marginTop: 14 },
  dotTodo: { backgroundColor: colors.surface, borderWidth: 2, borderColor: colors.border },
  dotNext: { backgroundColor: colors.gold },
  dotDone: { backgroundColor: colors.success },
  dotFailed: { backgroundColor: colors.danger },
  dotText: { fontSize: 13, fontWeight: '700', color: colors.textSoft },
  dotTextNext: { color: colors.midnight },
  line: { flex: 1, width: 2, backgroundColor: colors.border, marginTop: 2 },
  lineDone: { backgroundColor: colors.success },
  stopCard: { flex: 1, backgroundColor: colors.surface, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: 14, gap: 4, marginBottom: 10 },
  stopCardNext: { borderColor: colors.gold, borderWidth: 2 },
  stopCardPressed: { opacity: 0.85 },
  nextLabel: { fontSize: 11, fontWeight: '800', color: colors.goldDark, textTransform: 'uppercase' },
  stopName: { fontSize: 16, fontWeight: '700', color: colors.text },
  stopFooter: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 4 },
  dropCard: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  dropBody: { flex: 1, gap: 4 },
  refs: { fontSize: 12, color: colors.textSoft },
  moveButtons: { gap: 6 },
  moveButton: { width: 40, height: 40, borderRadius: radius.sm, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surface },
  moveDisabled: { opacity: 0.3 },
})
