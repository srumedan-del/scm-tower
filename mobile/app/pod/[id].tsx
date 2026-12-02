import { useEffect, useState } from 'react'
import { Alert, StyleSheet, Text } from 'react-native'
import { useLocalSearchParams, useRouter } from 'expo-router'
import { enqueue } from '../../src/queue'
import { currentPosition, distanceMeters } from '../../src/tracker'
import { LAST_STOP_MESSAGE, LAST_STOP_TITLE, findStop, isLastOpenStop } from '../../src/trips'
import { Button, Card, ChoiceRow, ErrorText, Field, Notice, PhotoField, PhotoListField, Screen, notifySaved } from '../../src/ui'
import { colors } from '../../src/theme'

const RECEIVER_TYPES = ['Gudang Farmasi', 'Bagian Logistik', 'Perawat', 'Satpam', 'Lainnya']
const FAR_FROM_CUSTOMER_METERS = 500
const MAX_EXTRA_PHOTOS = 4

export default function PodScreen() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const router = useRouter()
  const found = findStop(Number(id))
  const [name, setName] = useState('')
  const [receiverType, setReceiverType] = useState(RECEIVER_TYPES[0])
  const [notes, setNotes] = useState('')
  const [photo, setPhoto] = useState('')
  const [extraPhotos, setExtraPhotos] = useState<string[]>([])
  const [position, setPosition] = useState<{ lat: number; lng: number } | null>(null)
  const [error, setError] = useState('')

  useEffect(() => { void currentPosition().then(setPosition) }, [])

  if (!found) return <Screen><Text>Pengiriman tidak ditemukan.</Text></Screen>
  const { stop, trip } = found

  const target = stop.target_lat != null && stop.target_lng != null ? { lat: stop.target_lat, lng: stop.target_lng } : null
  const distance = position && target ? distanceMeters(position, target) : null

  function submit() {
    if (!photo) return setError('Ambil foto bukti terima (Surat Jalan yang sudah ditandatangani)')
    if (!name.trim()) return setError('Nama penerima wajib diisi')
    enqueue('pod', `POD ${stop.reference_no}`, {
      shipment_id: stop.id,
      recipient_name: name.trim(),
      receiver_type: receiverType,
      notes,
      photo_url: photo,
      extra_photo_urls: extraPhotos.length ? extraPhotos : undefined,
      distance_meters: distance ?? undefined,
      lat: position?.lat,
      lng: position?.lng,
      received_at: new Date().toISOString(),
    })
    notifySaved(`POD ${stop.reference_no} tersimpan`)
    if (isLastOpenStop(trip, stop.id)) {
      // Hanya pengingat: driver belum tentu di SPBU, jadi tidak langsung membuka form BBM.
      Alert.alert(
        LAST_STOP_TITLE,
        LAST_STOP_MESSAGE,
        [{ text: 'Mengerti', onPress: () => router.back() }],
        { cancelable: true, onDismiss: () => router.back() },
      )
      return
    }
    router.back()
  }

  return (
    <Screen footer={<><Text style={styles.step}>{photo && name.trim() ? 'Siap disimpan' : `Lengkapi: ${[!photo && 'foto', !name.trim() && 'nama penerima'].filter(Boolean).join(' dan ')}`}</Text><Button label="Simpan Bukti Terima" onPress={submit} /></>}>
      <Card>
        <Text style={styles.title}>{stop.customer_name}</Text>
        <Text style={styles.meta}>{stop.reference_no}</Text>
      </Card>
      {distance != null && distance > FAR_FROM_CUSTOMER_METERS && (
        <Notice tone="warning">Posisi Anda sekitar {distance.toLocaleString('id-ID')} m dari lokasi customer. Pastikan tujuan sudah benar.</Notice>
      )}
      <PhotoField label="1. Foto Surat Jalan yang sudah ditandatangani" value={photo} onChange={setPhoto} />
      <PhotoListField label="Foto tambahan (opsional)" hint="Mis. foto barang, kondisi kemasan, atau serah terima." values={extraPhotos} onChange={setExtraPhotos} max={MAX_EXTRA_PHOTOS} />
      <Field label="2. Nama penerima" value={name} onChangeText={setName} autoCapitalize="words" placeholder="Nama sesuai tanda tangan" />
      <ChoiceRow label="3. Bagian penerima" options={RECEIVER_TYPES} value={receiverType} onChange={setReceiverType} />
      <Field label="Catatan (opsional)" value={notes} onChangeText={setNotes} multiline placeholder="Mis. kemasan penyok, diterima sebagian" />
      {error ? <ErrorText>{error}</ErrorText> : null}
    </Screen>
  )
}

const styles = StyleSheet.create({
  title: { fontSize: 17, fontWeight: '700', color: colors.text },
  meta: { fontSize: 14, color: colors.textSoft },
  step: { fontSize: 13, color: colors.textSoft, textAlign: 'center' },
})
