import {
  Anchor, Alert, Badge, Button, Divider, Drawer, Group, Image, Loader, Select, Stack, Table, Text, Textarea, Title,
} from '@mantine/core';
import { useEffect, useState } from 'react';
import { casePageUrl, qrUrl, supabase } from '../../lib/supabase';
import { StatusHistory } from './StatusHistory';
import { CASE_STATUSES, CASE_STATUS_COLOR, INQUIRY_STATUS_COLOR } from './statuses';


interface CaseDetail {
  id: string;
  case_number: string;
  public_slug: string;
  qr_path: string | null;
  status: string;
  name: string;
  address: string | null;
  municipality: string | null;
  region_name: string | null;
  partner_name: string | null;
  score: number | null;
}

interface CaseInquiry { id: string; name: string; status: string; created_at: string }

/** One case: details, QR code, its inquiries, status change with a note, history. */
export function CaseDrawer({ id, onClose, onChanged, onOpenInquiry }: {
  id: string | null;
  onClose: () => void;
  onChanged: () => void;
  onOpenInquiry?: (id: string) => void;
}) {
  const [row, setRow] = useState<CaseDetail | null>(null);
  const [inquiries, setInquiries] = useState<CaseInquiry[]>([]);
  const [status, setStatus] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!id) return;
    supabase.from('case_overview').select('*').eq('id', id).maybeSingle().then(({ data }) => {
      const r = data as CaseDetail | null;
      setRow(r);
      setStatus(r?.status ?? null);
    });
    supabase.from('inquiries').select('id, name, status, created_at').eq('case_id', id)
      .order('created_at', { ascending: false })
      .then(({ data }) => setInquiries((data as CaseInquiry[] | null) ?? []));
  }, [id, version]);

  const saveStatus = async () => {
    if (!row || !status) return;
    setSaving(true); setError(null);
    const { error: e } = await supabase.rpc('update_case_status', { p_id: row.id, p_status: status, p_note: note || null });
    setSaving(false);
    if (e) { setError(e.message); return; }
    setNote(''); setVersion((v) => v + 1); onChanged();
  };

  return (
    <Drawer opened={!!id} onClose={onClose} position="right" size="lg" title={<Title order={4}>Case</Title>}>
      {!row || row.id !== id ? <Loader /> : (
        <Stack>
          <Group justify="space-between" align="flex-start">
            <div>
              <Anchor href={casePageUrl(row.public_slug)} target="_blank" fw={600}>{row.case_number}</Anchor>
              <Text>{row.name}</Text>
              <Text size="sm" c="dimmed">{[row.address, row.municipality].filter(Boolean).join(', ')}</Text>
            </div>
            {row.qr_path && (
              <Anchor href={qrUrl(row.qr_path)} download={`${row.case_number}.svg`} target="_blank">
                <Image src={qrUrl(row.qr_path)} w={88} h={88} alt={`QR ${row.case_number}`} />
              </Anchor>
            )}
          </Group>
          <Group gap="xs">
            <Badge color={CASE_STATUS_COLOR[row.status] ?? 'gray'} variant="light">{row.status}</Badge>
            {row.score !== null && <Badge variant="outline">score {row.score}</Badge>}
            {row.region_name && <Badge variant="outline">{row.region_name}</Badge>}
          </Group>

          <Divider label={`Inquiries (${inquiries.length})`} labelPosition="left" />
          {inquiries.length === 0 ? <Text size="sm" c="dimmed">No inquiries yet.</Text> : (
            <Table>
              <Table.Tbody>
                {inquiries.map((i) => (
                  <Table.Tr key={i.id} style={{ cursor: onOpenInquiry ? 'pointer' : undefined }}
                    onClick={() => onOpenInquiry?.(i.id)}>
                    <Table.Td>{i.name}</Table.Td>
                    <Table.Td>{new Date(i.created_at).toLocaleDateString()}</Table.Td>
                    <Table.Td><Badge color={INQUIRY_STATUS_COLOR[i.status] ?? 'gray'} variant="light">{i.status}</Badge></Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          )}

          <Divider label="Update" labelPosition="left" />
          <Textarea label="Note (optional)" autosize minRows={2} maxLength={4000}
            value={note} onChange={(e) => setNote(e.currentTarget.value)} />
          <Group align="flex-end">
            <Select label="Status" data={CASE_STATUSES} value={status} onChange={setStatus} w={180} />
            <Button onClick={saveStatus} loading={saving} disabled={!status || status === row.status}>Save status</Button>
          </Group>
          {error && <Alert color="red">{error}</Alert>}

          <Divider label="History" labelPosition="left" />
          <StatusHistory table="cases" id={row.id} version={version} />
        </Stack>
      )}
    </Drawer>
  );
}
