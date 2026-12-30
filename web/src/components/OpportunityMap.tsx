import 'leaflet/dist/leaflet.css';
import { Text } from '@mantine/core';
import { latLngBounds } from 'leaflet';
import { useEffect, useMemo, useRef } from 'react';
import { CircleMarker, MapContainer, Popup, TileLayer, useMap } from 'react-leaflet';
import type { CircleMarker as LeafletCircle } from 'leaflet';
import { ScoreBreakdown } from './opportunities/ScoreBreakdown';
import type { RankedEntity } from './opportunities/types';

export const OPPORTUNITY_COLOR = '#2f9e44';
export const OTHER_COLOR = '#868e96';

/** Zooms to the points when the filtered set changes, not on every selection. */
function FitToPoints({ points }: { points: RankedEntity[] }) {
  const map = useMap();
  const key = points.map((p) => p.id).join(',');
  useEffect(() => {
    if (points.length === 0) return;
    map.fitBounds(latLngBounds(points.map((p) => [p.lat, p.lng])), { padding: [30, 30], maxZoom: 13 });
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

function FlyToSelected({ point }: { point: RankedEntity | undefined }) {
  const map = useMap();
  useEffect(() => {
    if (point) map.flyTo([point.lat, point.lng], Math.max(map.getZoom(), 11), { duration: 0.6 });
  }, [point?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

export function OpportunityMap({ points, selectedId, onSelect, height = 520 }: {
  points: RankedEntity[];
  selectedId?: string | null;
  onSelect?: (id: string) => void;
  height?: number;
}) {
  const markers = useRef(new Map<string, LeafletCircle>());
  const selected = useMemo(() => points.find((p) => p.id === selectedId), [points, selectedId]);
  // Draw opportunities last, so they sit on top
  const ordered = useMemo(
    () => [...points].sort((a, b) => Number(a.is_opportunity) - Number(b.is_opportunity)), [points]);

  useEffect(() => {
    if (selectedId) markers.current.get(selectedId)?.openPopup();
  }, [selectedId]);

  return (
    <MapContainer center={[52.35, 5.4]} zoom={7} style={{ height, width: '100%', zIndex: 0 }} preferCanvas>
      <TileLayer
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
        url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
      />
      <FitToPoints points={points} />
      <FlyToSelected point={selected} />
      {ordered.map((p) => (
        <CircleMarker key={p.id} center={[p.lat, p.lng]}
          radius={p.id === selectedId ? 9 : 5}
          ref={(m) => { if (m) markers.current.set(p.id, m); else markers.current.delete(p.id); }}
          eventHandlers={{ click: () => onSelect?.(p.id) }}
          pathOptions={{
            color: p.id === selectedId ? '#1c7ed6' : p.is_opportunity ? OPPORTUNITY_COLOR : OTHER_COLOR,
            fillOpacity: 0.7,
            weight: p.id === selectedId ? 3 : 1,
          }}>
          <Popup minWidth={260}>
            <Text fw={600}>#{p.rank_overall} {p.name}</Text>
            <Text size="xs" c="dimmed">{[p.municipality, p.region_name].filter(Boolean).join(' · ')}</Text>
            <Text size="sm" my={4}>Score <b>{p.score ?? '—'}</b>{p.is_opportunity ? ' · opportunity' : ''}</Text>
            <ScoreBreakdown breakdown={p.score_breakdown} />
          </Popup>
        </CircleMarker>
      ))}
    </MapContainer>
  );
}
