'use client'

import { useEffect, useState } from 'react'
import { CircleMarker, MapContainer, Polyline, TileLayer, Tooltip, useMap, useMapEvents } from 'react-leaflet'
import 'leaflet/dist/leaflet.css'

export type RoutePoint = { latitude: number; longitude: number; recorded_at: string }
export type RouteDestination = { name: string; latitude: number; longitude: number; done: boolean }
/** Rentang waktu ketika HP tidak mengirim lokasi (dihitung dari titik GPS asli). */
export type RouteGap = { from: string; to: string }

const wibTime = (value: string) => new Date(value).toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit' })

/**
 * Pecah jalur menjadi bagian tersambung (garis penuh) dan bagian tanpa data GPS (garis putus-putus),
 * supaya garis lurus antar dua titik yang berjauhan tidak terbaca sebagai jalan yang dilalui.
 */
function splitByGaps(points: RoutePoint[], gaps: RouteGap[]) {
  const solid: [number, number][][] = []
  const missing: { positions: [number, number][]; label: string }[] = []
  let current: [number, number][] = []
  const position = (point: RoutePoint) => [point.latitude, point.longitude] as [number, number]
  points.forEach((point, index) => {
    if (index === 0) { current.push(position(point)); return }
    const prev = points[index - 1]
    const fromAt = new Date(prev.recorded_at).getTime()
    const toAt = new Date(point.recorded_at).getTime()
    const gap = gaps.find(item => new Date(item.from).getTime() >= fromAt && new Date(item.to).getTime() <= toAt)
    if (gap) {
      if (current.length > 1) solid.push(current)
      const minutes = Math.round((new Date(gap.to).getTime() - new Date(gap.from).getTime()) / 60_000)
      missing.push({ positions: [position(prev), position(point)], label: `Tidak ada data GPS ${wibTime(gap.from)}–${wibTime(gap.to)} (${minutes} menit)` })
      current = [position(point)]
    } else {
      current.push(position(point))
    }
  })
  if (current.length > 1) solid.push(current)
  return { solid, missing }
}

const MEDAN: [number, number] = [3.5952, 98.6722]

// Tampilan jauh: peta dasar polos tanpa tulisan (Esri, tanpa API key).
// Saat di-zoom dekat: peta OpenStreetMap lengkap dengan nama jalan.
const PLAIN_TILES = 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}'
const PLAIN_ATTRIBUTION = 'Tiles &copy; Esri'
const STREET_TILES = 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png'
const STREET_ATTRIBUTION = '&copy; OpenStreetMap contributors'
const STREET_NAMES_MIN_ZOOM = 15

function BaseTiles() {
  const map = useMap()
  const [zoom, setZoom] = useState(map.getZoom())
  useMapEvents({ zoomend: () => setZoom(map.getZoom()) })
  return zoom >= STREET_NAMES_MIN_ZOOM
    ? <TileLayer key="street" attribution={STREET_ATTRIBUTION} url={STREET_TILES} />
    : <TileLayer key="plain" attribution={PLAIN_ATTRIBUTION} url={PLAIN_TILES} maxNativeZoom={16} />
}

/** Sesuaikan tampilan hanya saat trip berganti atau data pertama tiba, agar geseran admin tidak direset tiap refresh. */
function FitToRoute({ fitKey, positions }: { fitKey: string; positions: [number, number][] }) {
  const map = useMap()
  useEffect(() => {
    if (!positions.length) return
    // Tampilan awal di bawah STREET_NAMES_MIN_ZOOM agar belum ada nama jalan.
    if (positions.length === 1) map.setView(positions[0], STREET_NAMES_MIN_ZOOM - 1)
    else map.fitBounds(positions, { padding: [32, 32], maxZoom: STREET_NAMES_MIN_ZOOM - 1 })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey])
  return null
}

export default function TripRouteMap({ tripId, points, destinations, speedKmh, gaps = [], className = 'h-[420px]' }: {
  className?: string
  gaps?: RouteGap[]
  speedKmh?: number
  tripId: string
  points: RoutePoint[]
  destinations: RouteDestination[]
}) {
  const path = points.map(point => [point.latitude, point.longitude] as [number, number])
  const current = path[path.length - 1]
  const { solid, missing } = splitByGaps(points, gaps)
  const all = [...path, ...destinations.map(destination => [destination.latitude, destination.longitude] as [number, number])]

  return (
    <MapContainer center={current ?? MEDAN} zoom={13} scrollWheelZoom className={`${className} w-full rounded-xl`} style={{ isolation: 'isolate', zIndex: 0 }}>
      <BaseTiles />
      <FitToRoute fitKey={`${tripId}:${path.length > 0}:${destinations.length}`} positions={all} />

      {solid.map((segment, index) => (
        <Polyline key={`solid-${index}`} positions={segment} pathOptions={{ color: '#C96442', weight: 4, opacity: 0.85 }} />
      ))}
      {missing.map((segment, index) => (
        <Polyline key={`gap-${index}`} positions={segment.positions} pathOptions={{ color: '#64748B', weight: 3, opacity: 0.8, dashArray: '6 8' }}>
          <Tooltip sticky>{segment.label}</Tooltip>
        </Polyline>
      ))}
      {path.slice(0, -1).map((position, index) => (
        <CircleMarker key={index} center={position} radius={3} pathOptions={{ color: '#C96442', fillColor: '#ffffff', fillOpacity: 1, weight: 1.5 }}>
          <Tooltip>{new Date(points[index].recorded_at).toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta' })}</Tooltip>
        </CircleMarker>
      ))}

      {destinations.map(destination => (
        <CircleMarker
          key={destination.name}
          center={[destination.latitude, destination.longitude]}
          radius={8}
          pathOptions={{ color: destination.done ? '#1F8A5B' : '#8C4127', fillColor: destination.done ? '#46A171' : '#D9805F', fillOpacity: 0.9, weight: 2 }}
        >
          <Tooltip>{destination.name}{destination.done ? ' (selesai)' : ''}</Tooltip>
        </CircleMarker>
      ))}

      {current && (
        <CircleMarker center={current} radius={10} pathOptions={{ color: '#ffffff', fillColor: '#C8372D', fillOpacity: 1, weight: 3 }}>
          <Tooltip permanent direction="top" offset={[0, -10]}>
            Posisi driver · {new Date(points[points.length - 1].recorded_at).toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta' })}
            {speedKmh != null ? ` · ${speedKmh} km/jam` : ''}
          </Tooltip>
        </CircleMarker>
      )}
    </MapContainer>
  )
}
