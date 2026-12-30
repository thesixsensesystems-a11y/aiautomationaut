import 'leaflet/dist/leaflet.css';
import {
  Alert, Button, Checkbox, Stack, Text, TextInput, Textarea,
} from '@mantine/core';
import { useState, type FormEvent } from 'react';
import { CircleMarker, MapContainer, TileLayer, useMapEvents } from 'react-leaflet';
import { supabase } from '../../lib/supabase';

export interface ConsentText { id: string; version: number; body: string }

type Point = { lat: number; lng: number };

function ClickToPick({ onPick }: { onPick: (p: Point) => void }) {
  useMapEvents({ click: (e) => onPick({ lat: e.latlng.lat, lng: e.latlng.lng }) });
  return null;
}

/**
 * The inquiry form for the website and the QR pages. With caseSlug the inquiry
 * belongs to that case; without it the visitor picks a location on the map,
 * which decides the partner (AUT-04).
 */
export function InquiryForm({ caseSlug, consent }: { caseSlug?: string; consent: ConsentText | null }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [message, setMessage] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [trap, setTrap] = useState(''); // hidden field: people leave it empty, bots fill it
  const [point, setPoint] = useState<Point | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  const withLocation = !caseSlug;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (trap) { setSent(true); return; }
    if (!consent) { setError('The consent text is not available; please try again later.'); return; }
    if (withLocation && !point && !address.trim()) {
      setError('Please pick your location on the map or enter your address.');
      return;
    }
    setSending(true);
    const { error: rpcError } = await supabase.rpc('submit_inquiry', {
      p_name: name,
      p_email: email,
      p_consent_text_id: agreed ? consent.id : null,
      p_case_slug: caseSlug ?? null,
      p_phone: phone || null,
      p_message: message || null,
      p_address: address || null,
      p_lat: point?.lat ?? null,
      p_lng: point?.lng ?? null,
    });
    setSending(false);
    if (rpcError) setError(rpcError.message);
    else setSent(true);
  };

  if (sent) {
    return (
      <Alert color="green" title="Thank you">
        We have received your inquiry. A partner in your region will contact you soon.
      </Alert>
    );
  }

  return (
    <form onSubmit={submit}>
      <Stack gap="sm">
        <TextInput label="Name" required value={name} onChange={(e) => setName(e.currentTarget.value)} maxLength={200} />
        <TextInput label="Email" type="email" required value={email}
          onChange={(e) => setEmail(e.currentTarget.value)} maxLength={254} />
        <TextInput label="Phone" value={phone} onChange={(e) => setPhone(e.currentTarget.value)} maxLength={40} />
        <TextInput label="Address" value={address} onChange={(e) => setAddress(e.currentTarget.value)} maxLength={300} />
        {withLocation && (
          <div>
            <Text size="sm" fw={500} mb={4}>Your location</Text>
            <Text size="xs" c="dimmed" mb={6}>
              Click the map at your address. {point ? `Picked: ${point.lat.toFixed(4)}, ${point.lng.toFixed(4)}` : ''}
            </Text>
            <MapContainer center={[52.35, 5.4]} zoom={7} style={{ height: 280, width: '100%', zIndex: 0 }}>
              <TileLayer
                attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
                url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
              />
              <ClickToPick onPick={setPoint} />
              {point && <CircleMarker center={[point.lat, point.lng]} radius={8} pathOptions={{ color: '#1c7ed6' }} />}
            </MapContainer>
          </div>
        )}
        <Textarea label="Message" autosize minRows={3} value={message}
          onChange={(e) => setMessage(e.currentTarget.value)} maxLength={4000} />
        <input type="text" name="website" tabIndex={-1} autoComplete="off" value={trap}
          onChange={(e) => setTrap(e.currentTarget.value)}
          style={{ position: 'absolute', left: '-10000px' }} aria-hidden="true" />
        {consent && (
          <Checkbox checked={agreed} onChange={(e) => setAgreed(e.currentTarget.checked)} required
            label={<Text size="sm">{consent.body}</Text>} />
        )}
        {error && <Alert color="red">{error}</Alert>}
        <Button type="submit" loading={sending} disabled={!agreed}>Send inquiry</Button>
      </Stack>
    </form>
  );
}
