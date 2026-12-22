import 'leaflet/dist/leaflet.css';
import { useEffect, useState } from 'react';
import { CircleMarker, MapContainer, Popup, TileLayer } from 'react-leaflet';
import { supabase } from '../lib/supabase';

interface Point {
  id: string;
  name: string;
  municipality: string | null;
  region_code: string | null;
  lat: number;
  lng: number;
  score: number | null;
  is_opportunity: boolean;
}

// Entities the signed-in user may see, from the entity_map_points view (RLS applies).
export function OpportunityMap({ height = 600 }: { height?: number }) {
  const [points, setPoints] = useState<Point[]>([]);

  useEffect(() => {
    supabase
      .from('entity_map_points')
      .select('*')
      .limit(5000)
      .then(({ data }) => setPoints((data as Point[]) ?? []));
  }, []);

  return (
    <MapContainer center={[52.35, 5.4]} zoom={7} style={{ height, width: '100%' }}>
      <TileLayer
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
        url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
      />
      {points.map((p) => (
        <CircleMarker key={p.id} center={[p.lat, p.lng]} radius={5}
          pathOptions={{ color: p.is_opportunity ? '#2f9e44' : '#868e96' }}>
          <Popup>
            <strong>{p.name}</strong><br />
            {p.municipality} · {p.region_code}<br />
            Score: {p.score ?? 'not scored'}
          </Popup>
        </CircleMarker>
      ))}
    </MapContainer>
  );
}
