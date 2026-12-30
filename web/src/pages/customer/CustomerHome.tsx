import {
  Alert, Anchor, Badge, Button, Card, Group, Loader, SimpleGrid, Stack, Table, Text, TextInput, Title,
} from '@mantine/core';
import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../../auth/AuthProvider';
import { CRITERION_LABEL } from '../../components/opportunities/types';
import { casePageUrl, supabase } from '../../lib/supabase';

interface MyCase {
  id: string;
  status: string;
  created_at: string;
  case_number: string | null;
  public_slug: string | null;
  entity_name: string;
  address: string | null;
  postal_code: string | null;
  municipality: string | null;
  unit_name: string | null;
  unit_attributes: Record<string, unknown> | null;
  partner_name: string | null;
  partner_email: string | null;
  proposal_status: string | null;
  proposal_version: number | null;
  document_count: number;
}

const STATUS_LABEL: Record<string, string> = {
  open: 'Open', proposal_sent: 'Proposal sent', accepted: 'Accepted', financing: 'Financing', closed: 'Closed',
};

/** Accepts a case code or the full page / QR link and returns the code. */
const slugFrom = (text: string) => text.trim().replace(/^.*\/c\//, '').replace(/[/?#].*$/, '');

function Profile() {
  const { profile } = useAuth();
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [saved, setSaved] = useState<string | null>(null);

  useEffect(() => {
    if (!profile) return;
    supabase.from('profiles').select('full_name, phone').eq('id', profile.id).single().then(({ data }) => {
      setFullName(data?.full_name ?? '');
      setPhone(data?.phone ?? '');
    });
  }, [profile]);

  const save = async () => {
    const { error } = await supabase.from('profiles').update({ full_name: fullName, phone }).eq('id', profile!.id);
    setSaved(error ? error.message : 'Saved');
  };

  return (
    <Card withBorder>
      <Title order={4} mb="sm">My details</Title>
      <Stack gap="xs">
        <Text size="sm" c="dimmed">{profile?.email}</Text>
        <TextInput label="Full name" value={fullName} onChange={(e) => { setFullName(e.currentTarget.value); setSaved(null); }} />
        <TextInput label="Phone" value={phone} onChange={(e) => { setPhone(e.currentTarget.value); setSaved(null); }} />
        <Group>
          <Button variant="light" onClick={save}>Save</Button>
          {saved && <Text size="sm" c={saved === 'Saved' ? 'green' : 'red'}>{saved}</Text>}
        </Group>
      </Stack>
    </Card>
  );
}

export function CustomerHome() {
  const navigate = useNavigate();
  const [rows, setRows] = useState<MyCase[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState('');

  useEffect(() => {
    // only the signed-in customer's own cases
    supabase.rpc('my_cases').then(({ data, error: e }) => {
      if (e) setError(e.message);
      setRows((data as MyCase[] | null) ?? []);
    });
  }, []);

  return (
    <Stack>
      <Title order={2}>My cases</Title>
      {error && <Alert color="red">{error}</Alert>}
      {rows === null ? <Loader /> : rows.length === 0 ? (
        <Text c="dimmed">No cases yet. Open the page of your building (from its QR code) and register your unit.</Text>
      ) : (
        <SimpleGrid cols={{ base: 1, md: 2 }}>
          {rows.map((c) => {
            const attrs = Object.entries(c.unit_attributes ?? {}).filter(([k]) => k in CRITERION_LABEL);
            return (
              <Card key={c.id} withBorder>
                <Group justify="space-between" align="flex-start">
                  <div>
                    <Text fw={600}>{c.unit_name}</Text>
                    <Text size="sm">{c.entity_name}</Text>
                    <Text size="sm" c="dimmed">{[c.address, c.postal_code, c.municipality].filter(Boolean).join(', ')}</Text>
                  </div>
                  <Badge variant="light">{STATUS_LABEL[c.status] ?? c.status}</Badge>
                </Group>
                {attrs.length > 0 && (
                  <Table mt="sm">
                    <Table.Tbody>
                      {attrs.map(([k, v]) => (
                        <Table.Tr key={k}><Table.Th w={180}>{CRITERION_LABEL[k]}</Table.Th><Table.Td>{String(v)}</Table.Td></Table.Tr>
                      ))}
                    </Table.Tbody>
                  </Table>
                )}
                <Stack gap={2} mt="sm">
                  <Text size="sm">
                    Your partner: {c.partner_name ?? 'being assigned'}
                    {c.partner_email && <> · <Anchor href={`mailto:${c.partner_email}`}>{c.partner_email}</Anchor></>}
                  </Text>
                  <Text size="xs" c="dimmed">
                    {c.public_slug
                      ? <Anchor href={casePageUrl(c.public_slug)} target="_blank" size="xs">{c.case_number}</Anchor>
                      : c.case_number}
                    {' · registered '}{new Date(c.created_at).toLocaleDateString()}
                  </Text>
                  <Group mt="xs" justify="space-between">
                    <Text size="sm">
                      {c.proposal_status === 'sent' ? <Badge color="blue">Proposal v{c.proposal_version} waiting for you</Badge>
                        : c.proposal_status === 'accepted' ? <Badge color="green">Proposal v{c.proposal_version} accepted</Badge>
                        : <Text span size="sm" c="dimmed">Proposal in preparation</Text>}
                      {c.document_count > 0 && <Text span size="xs" c="dimmed"> · {c.document_count} document(s)</Text>}
                    </Text>
                    <Button component={Link} to={`/customer/cases/${c.id}`} size="xs">Open</Button>
                  </Group>
                </Stack>
              </Card>
            );
          })}
        </SimpleGrid>
      )}
      <SimpleGrid cols={{ base: 1, md: 2 }}>
        <Card withBorder>
          <Title order={4} mb="sm">Add another unit</Title>
          <Stack gap="xs">
            <TextInput label="Case code or page link" placeholder="from the QR code of the building"
              value={code} onChange={(e) => setCode(e.currentTarget.value)} />
            <Button variant="light" disabled={!slugFrom(code)}
              onClick={() => navigate(`/register?case=${encodeURIComponent(slugFrom(code))}`)}>Continue</Button>
          </Stack>
        </Card>
        <Profile />
      </SimpleGrid>
    </Stack>
  );
}
