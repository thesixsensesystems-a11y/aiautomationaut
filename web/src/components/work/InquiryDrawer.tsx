import {
  Alert, Anchor, Badge, Button, Divider, Drawer, Group, Loader, Select, Stack, Table, Text, Textarea, Title,
} from '@mantine/core';
import { useEffect, useState } from 'react';
import { casePageUrl, supabase } from '../../lib/supabase';
import { StatusHistory } from './StatusHistory';
import { INQUIRY_STATUS_COLOR } from './statuses';

// a partner moves an inquiry forward; 'new' only exists before assignment
const SETTABLE = ['assigned', 'contacted', 'converted', 'rejected'];

interface InquiryDetail {
  id: string;
  created_at: string;
  status: string;
  source: string;
  name: string;
  email: string;
  phone: string | null;
  message: string | null;
  address: string | null;
  case_number: string | null;
  public_slug: string | null;
  region_name: string | null;
  partner_id: string | null;
  partner_name: string | null;
}

/** One inquiry: details, status change with a note, history. Admins can also reassign. */
export function InquiryDrawer({ id, admin = false, onClose, onChanged }: {
  id: string | null;
  admin?: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [row, setRow] = useState<InquiryDetail | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [partners, setPartners] = useState<{ value: string; label: string }[]>([]);
  const [partner, setPartner] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!id) return;
    supabase.from('inquiry_overview').select('*').eq('id', id).maybeSingle().then(({ data }) => {
      const r = data as InquiryDetail | null;
      setRow(r);
      setStatus(r?.status ?? null);
      setPartner(r?.partner_id ?? null);
    });
  }, [id, version]);

  useEffect(() => {
    if (!admin) return;
    supabase.from('partners').select('id, name, regions(code)').eq('active', true).order('name').then(({ data }) =>
      setPartners(((data ?? []) as unknown as { id: string; name: string; regions: { code: string } | null }[])
        .map((p) => ({ value: p.id, label: `${p.name}${p.regions ? ` (${p.regions.code})` : ''}` }))));
  }, [admin]);

  const changed = () => { setNote(''); setVersion((v) => v + 1); onChanged(); };

  const saveStatus = async () => {
    if (!row || !status) return;
    setSaving(true); setError(null);
    const { error: e } = await supabase.rpc('update_inquiry_status', { p_id: row.id, p_status: status, p_note: note || null });
    setSaving(false);
    if (e) setError(e.message); else changed();
  };

  const reassign = async () => {
    if (!row || !partner) return;
    setSaving(true); setError(null);
    const { error: e } = await supabase.rpc('reassign_inquiry', { p_id: row.id, p_partner_id: partner, p_note: note || null });
    setSaving(false);
    if (e) setError(e.message); else changed();
  };

  return (
    <Drawer opened={!!id} onClose={onClose} position="right" size="lg" title={<Title order={4}>Inquiry</Title>}>
      {!row || row.id !== id ? <Loader /> : (
        <Stack>
          <Group justify="space-between">
            <div>
              <Text fw={600}>{row.name}</Text>
              <Text size="sm" c="dimmed">
                {new Date(row.created_at).toLocaleString()} · {row.source === 'qr_page' ? 'QR page' : 'Website'}
              </Text>
            </div>
            <Badge color={INQUIRY_STATUS_COLOR[row.status] ?? 'gray'} variant="light">{row.status}</Badge>
          </Group>
          <Table>
            <Table.Tbody>
              <Table.Tr><Table.Th w={120}>Email</Table.Th><Table.Td><Anchor href={`mailto:${row.email}`}>{row.email}</Anchor></Table.Td></Table.Tr>
              {row.phone && <Table.Tr><Table.Th>Phone</Table.Th><Table.Td><Anchor href={`tel:${row.phone}`}>{row.phone}</Anchor></Table.Td></Table.Tr>}
              {row.address && <Table.Tr><Table.Th>Address</Table.Th><Table.Td>{row.address}</Table.Td></Table.Tr>}
              {row.public_slug && (
                <Table.Tr><Table.Th>Case</Table.Th><Table.Td>
                  <Anchor href={casePageUrl(row.public_slug)} target="_blank">{row.case_number}</Anchor>
                </Table.Td></Table.Tr>
              )}
              <Table.Tr><Table.Th>Region</Table.Th><Table.Td>{row.region_name ?? '–'}</Table.Td></Table.Tr>
              {admin && <Table.Tr><Table.Th>Partner</Table.Th><Table.Td>{row.partner_name ?? <Badge color="orange">unassigned</Badge>}</Table.Td></Table.Tr>}
            </Table.Tbody>
          </Table>
          {row.message && <Alert variant="light" title="Message">{row.message}</Alert>}

          <Divider label="Update" labelPosition="left" />
          <Textarea label="Note (optional)" autosize minRows={2} maxLength={4000}
            value={note} onChange={(e) => setNote(e.currentTarget.value)} />
          <Group align="flex-end">
            <Select label="Status" data={SETTABLE} value={status} onChange={setStatus} w={180} />
            <Button onClick={saveStatus} loading={saving} disabled={!status || status === row.status}>Save status</Button>
          </Group>
          {admin && (
            <Group align="flex-end">
              <Select label="Assign to partner" searchable data={partners} value={partner} onChange={setPartner} w={260} />
              <Button variant="light" onClick={reassign} loading={saving}
                disabled={!partner || partner === row.partner_id}>Reassign</Button>
            </Group>
          )}
          {error && <Alert color="red">{error}</Alert>}

          <Divider label="History" labelPosition="left" />
          <StatusHistory table="inquiries" id={row.id} version={version} />
        </Stack>
      )}
    </Drawer>
  );
}
