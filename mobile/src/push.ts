import * as Notifications from 'expo-notifications'
import * as TaskManager from 'expo-task-manager'
import Constants from 'expo-constants'
import { Platform } from 'react-native'
import { apiPost } from './api'
import { getKv, setKv } from './db'
import { pollPing } from './ping'
import { flushAllLocations, resumeTracking } from './tracker'

const PUSH_TASK = 'driver-ping-push'
const TOKEN_KEY = 'push_token_sent'
const DAY_MS = 24 * 3_600_000

/**
 * Push data-only dari server saat admin menekan Ping: bangunkan aplikasi, hidupkan lagi pelacakan bila mati,
 * kirim titik tertunda, lalu jawab ping. Berjalan juga saat aplikasi di background (bukan saat dihentikan paksa).
 */
TaskManager.defineTask(PUSH_TASK, async () => {
  try {
    const tripNo = getKv<string>('tracking_trip')
    if (tripNo) await resumeTracking(tripNo)
    await flushAllLocations()
    await pollPing(null, true)
    return Notifications.BackgroundNotificationTaskResult.NewData
  } catch {
    return Notifications.BackgroundNotificationTaskResult.Failed
  }
})
void Notifications.registerTaskAsync(PUSH_TASK).catch(() => { /* push opsional */ })

/** Daftarkan token push HP ke server (sekali sehari atau saat berubah). Gagal diam-diam bila Firebase belum dikonfigurasi. */
export async function registerPushToken() {
  if (Platform.OS !== 'android') return
  try {
    const sent = getKv<{ token: string; at: number }>(TOKEN_KEY)
    if (sent && Date.now() - sent.at < DAY_MS) return
    await Notifications.setNotificationChannelAsync('default', { name: 'Umum', importance: Notifications.AndroidImportance.DEFAULT })
    const permission = await Notifications.getPermissionsAsync()
    if (!permission.granted && !(await Notifications.requestPermissionsAsync()).granted) return
    const projectId = Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId
    const { data: token } = await Notifications.getExpoPushTokenAsync(projectId ? { projectId } : undefined)
    await apiPost('push-token', { token })
    setKv(TOKEN_KEY, { token, at: Date.now() })
  } catch {
    // Belum ada Firebase/izin: pelacakan dan ping lewat polling tetap jalan.
  }
}
