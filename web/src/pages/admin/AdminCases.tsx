import {
  Alert, Anchor, Badge, Button, Group, Image, Loader, Pagination, Select, Stack, Table, Text, TextInput, Title,
} from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { useCallback, useEffect, useState } from 'react';
import { CaseDrawer } from '../../components/work/CaseDrawer';
import { CASE_STATUSES, CASE_STATUS_COLOR } from '../../components/work/statuses';
import { InquiryDrawer } from '../../components/work/InquiryDrawer';
import { casePageUrl, qrUrl, supabase } from '../../lib/supabase';

interface CaseRow {
  id: string;
  case_number: string;
  public_slug: string;
  qr_path: string | null;
  status: string;
  created_at: string;
  name: string;
  municipality: string | null;
  region_code: string | null;
  partner_name: string | null;
  score: number | null;
  inquiry_count: number;
}

const PAGE = 25;
const COLUMNS = 'id, case_number, public_slug, qr_path, status, created_at, name, municipality, '
  + 'region_code, partner_name, score, inquiry_count';

/** Digital cases (AUT-03), shared by the admin and partner screens. RLS decides which rows show. */
export function CaseList({ admin = false }: { admin?: boolean }) {
  const [rows, setRows] = useState<CaseRow[] | null>(null);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [query] = useDebouncedValue(search, 300);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [openCase, setOpenCase] = useState<string | null>(null);
  const [openInquiry, setOpenInquiry] = useState<string | null>(null);

  const load = useCallback(async () => {
    let q = supabase.from('case_overview').select(COLUMNS, { count: 'exact' })
      .order('case_number').range((page - 1) * PAGE, page * PAGE - 1);
    const term = query.trim().replace(/[\\%_,()]/g, (c) => `\\${c}`);
    if (term) q = q.or(`case_number.ilike.%${term}%,name.ilike.%${term}%,municipality.ilike.%${term}%`);
    if (status) q = q.eq('status', status);
    const { data, count, error: e } = await q;
    if (e) setError(e.message);
    setRows((data as CaseRow[] | null) ?? []);
    setTotal(count ?? 0);
  }, [page, query, status]);

  useEffect(() => { load(); }, [load]);

  const regenerate = async () => {
    setBusy(true);
    const { error: e } = await supabase.rpc('regenerate_qr_codes');
    setBusy(false);
    if (e) setError(e.message);
    else setNotice('QR codes are being redrawn. Reload in a minute.');
  };

  return (
    <Stack>
      <Group justify="space-between">
        <Group>
          <TextInput placeholder="Search case number, name, municipality" w={320} value={search}
            onChange={(e) => { setSearch(e.currentTarget.value); setPage(1); }} />
          <Select placeholder="All statuses" clearable w={170} data={CASE_STATUSES} value={status}
            onChange={(v) => { setStatus(v); setPage(1); }} />
        </Group>
        <Group>
          <Text size="sm" c="dimmed">{total} cases</Text>
          {admin && <Button variant="light" loading={busy} onClick={regenerate}>Regenerate QR codes</Button>}
        </Group>
      </Group>
      {error && <Alert color="red" withCloseButton onClose={() => setError(null)}>{error}</Alert>}
      {notice && <Alert color="blue" withCloseButton onClose={() => setNotice(null)}>{notice}</Alert>}
      {rows === null ? <Loader /> : (
        <Table striped highlightOnHover>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>QR</Table.Th>
              <Table.Th>Case</Table.Th>
              <Table.Th>Entity</Table.Th>
              <Table.Th>Region</Table.Th>
              {admin && <Table.Th>Partner</Table.Th>}
              <Table.Th>Score</Table.Th>
              <Table.Th>Inquiries</Table.Th>
              <Table.Th>Status</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {rows.map((c) => (
              <Table.Tr key={c.id} style={{ cursor: 'pointer' }} onClick={() => setOpenCase(c.id)}>
                <Table.Td>
                  {c.qr_path
                    ? <Anchor href={qrUrl(c.qr_path)} download={`${c.case_number}.svg`} target="_blank"
                        onClick={(e) => e.stopPropagation()}>
                        <Image src={qrUrl(c.qr_path)} w={44} h={44} alt={`QR ${c.case_number}`} />
                      </Anchor>
                    : <Text size="xs" c="dimmed">pending</Text>}
                </Table.Td>
                <Table.Td>
                  <Anchor href={casePageUrl(c.public_slug)} target="_blank" onClick={(e) => e.stopPropagation()}>
                    {c.case_number}
                  </Anchor>
                </Table.Td>
                <Table.Td>
                  <Text size="sm">{c.name}</Text>
                  <Text size="xs" c="dimmed">{c.municipality}</Text>
                </Table.Td>
                <Table.Td>{c.region_code ?? '-'}</Table.Td>
                {admin && <Table.Td>{c.partner_name ?? <Badge color="orange">none</Badge>}</Table.Td>}
                <Table.Td>{c.score ?? '-'}</Table.Td>
                <Table.Td>{c.inquiry_count}</Table.Td>
                <Table.Td><Badge color={CASE_STATUS_COLOR[c.status] ?? 'gray'} variant="light">{c.status}</Badge></Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}
      {total > PAGE && <Pagination total={Math.ceil(total / PAGE)} value={page} onChange={setPage} />}
      <CaseDrawer id={openCase} onClose={() => setOpenCase(null)} onChanged={load} onOpenInquiry={setOpenInquiry} />
      <InquiryDrawer id={openInquiry} admin={admin} onClose={() => setOpenInquiry(null)} onChanged={load} />
    </Stack>
  );
}

export function AdminCases() {
  return (
    <Stack>
      <div>
        <Title order={3}>Digital cases</Title>
        <Text c="dimmed" size="sm">
          Created automatically for every opportunity (AUT-03). Each case has its own page and QR code.
        </Text>
      </div>
      <CaseList admin />
    </Stack>
  );
}
