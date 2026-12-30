import { Alert, Anchor, Badge, Group, Loader, Pagination, Select, Stack, Table, Text, Title } from '@mantine/core';
import { useCallback, useEffect, useState } from 'react';
import { InquiryDrawer } from '../../components/work/InquiryDrawer';
import { INQUIRY_STATUS_COLOR } from '../../components/work/statuses';
import { casePageUrl, supabase } from '../../lib/supabase';

interface InquiryRow {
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
  region_code: string | null;
  partner_name: string | null;
}

const PAGE = 25;
const STATUS_COLOR = INQUIRY_STATUS_COLOR;

/** Website and QR-page inquiries (AUT-04). RLS decides which rows show. */
export function InquiryList({ admin = false }: { admin?: boolean }) {
  const [rows, setRows] = useState<InquiryRow[] | null>(null);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  const load = useCallback(async () => {
    let q = supabase.from('inquiry_overview')
      .select('id, created_at, status, source, name, email, phone, message, address, case_number, '
        + 'public_slug, region_code, partner_name', { count: 'exact' })
      .order('created_at', { ascending: false }).range((page - 1) * PAGE, page * PAGE - 1);
    if (status) q = q.eq('status', status);
    const { data, count, error: e } = await q;
    if (e) setError(e.message);
    setRows((data as InquiryRow[] | null) ?? []);
    setTotal(count ?? 0);
  }, [page, status]);

  useEffect(() => { load(); }, [load]);

  return (
    <Stack>
      <Group justify="space-between">
        <Select placeholder="All statuses" clearable w={200} value={status}
          data={Object.keys(STATUS_COLOR)} onChange={(v) => { setStatus(v); setPage(1); }} />
        <Group>
          <Text size="sm" c="dimmed">{total} inquiries</Text>
          <Anchor href="/inquiry" target="_blank" size="sm">Open the website form</Anchor>
        </Group>
      </Group>
      {error && <Alert color="red">{error}</Alert>}
      {rows === null ? <Loader /> : (
        <Table striped>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Received</Table.Th>
              <Table.Th>From</Table.Th>
              <Table.Th>Case</Table.Th>
              <Table.Th>Region</Table.Th>
              {admin && <Table.Th>Partner</Table.Th>}
              <Table.Th>Status</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {rows.map((i) => (
              <Table.Tr key={i.id} style={{ cursor: 'pointer' }} onClick={() => setOpenId(i.id)}>
                <Table.Td>
                  <Text size="sm">{new Date(i.created_at).toLocaleString()}</Text>
                  <Text size="xs" c="dimmed">{i.source === 'qr_page' ? 'QR page' : 'Website'}</Text>
                </Table.Td>
                <Table.Td>
                  <Text size="sm">{i.name}</Text>
                  <Text size="xs" c="dimmed">{i.email}{i.phone ? ` · ${i.phone}` : ''}</Text>
                  {i.message && <Text size="xs" lineClamp={2}>{i.message}</Text>}
                </Table.Td>
                <Table.Td>
                  {i.public_slug
                    ? <Anchor href={casePageUrl(i.public_slug)} target="_blank" size="sm"
                        onClick={(e) => e.stopPropagation()}>{i.case_number}</Anchor>
                    : <Text size="xs" c="dimmed">{i.address ?? '-'}</Text>}
                </Table.Td>
                <Table.Td>{i.region_code ?? '-'}</Table.Td>
                {admin && <Table.Td>{i.partner_name ?? <Badge color="orange">unassigned</Badge>}</Table.Td>}
                <Table.Td><Badge color={STATUS_COLOR[i.status] ?? 'gray'} variant="light">{i.status}</Badge></Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}
      {total > PAGE && <Pagination total={Math.ceil(total / PAGE)} value={page} onChange={setPage} />}
      <InquiryDrawer id={openId} admin={admin} onClose={() => setOpenId(null)} onChanged={load} />
    </Stack>
  );
}

export function AdminInquiries() {
  return (
    <Stack>
      <div>
        <Title order={3}>Inquiries</Title>
        <Text c="dimmed" size="sm">
          Every inquiry is assigned automatically (AUT-04): to the case's partner, or to the partner of the
          region that contains the visitor's location. Unassigned ones become an admin task.
        </Text>
      </div>
      <InquiryList admin />
    </Stack>
  );
}
