import { Alert, Anchor, Badge, Loader, Pagination, Stack, Table, Text, Title } from '@mantine/core';
import { useCallback, useEffect, useState } from 'react';
import { CustomerCaseDrawer } from '../../components/proposals/CustomerCaseDrawer';
import { CUSTOMER_CASE_STATUS_LABEL } from '../../components/proposals/types';
import { casePageUrl, supabase } from '../../lib/supabase';

interface Row {
  id: string;
  status: string;
  created_at: string;
  customer_name: string | null;
  customer_email: string | null;
  customer_phone: string | null;
  entity_name: string;
  municipality: string | null;
  unit_name: string | null;
  case_number: string | null;
  public_slug: string | null;
  partner_name: string | null;
  customers_in_entity: number;
}

const PAGE = 25;

/** Customer cases (AUT-05). RLS: a partner sees its own, the admin all. */
export function CustomerCaseList({ admin = false }: { admin?: boolean }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, count, error: e } = await supabase.from('customer_case_overview').select('*', { count: 'exact' })
      .order('created_at', { ascending: false }).range((page - 1) * PAGE, page * PAGE - 1);
    if (e) setError(e.message);
    setRows((data as Row[] | null) ?? []);
    setTotal(count ?? 0);
  }, [page]);

  useEffect(() => { load(); }, [load]);

  return (
    <Stack>
      <Text size="sm" c="dimmed">{total} customer cases · click one to make or send a proposal</Text>
      {error && <Alert color="red">{error}</Alert>}
      {rows === null ? <Loader /> : rows.length === 0 ? <Text c="dimmed" size="sm">No customers yet.</Text> : (
        <Table striped>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Customer</Table.Th>
              <Table.Th>Building and unit</Table.Th>
              <Table.Th>Case</Table.Th>
              {admin && <Table.Th>Partner</Table.Th>}
              <Table.Th>Status</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {rows.map((r) => (
              <Table.Tr key={r.id} style={{ cursor: 'pointer' }} onClick={() => setOpen(r.id)}>
                <Table.Td>
                  <Text size="sm">{r.customer_name ?? r.customer_email}</Text>
                  <Text size="xs" c="dimmed">
                    {r.customer_email && <Anchor href={`mailto:${r.customer_email}`} size="xs" onClick={(e) => e.stopPropagation()}>{r.customer_email}</Anchor>}
                    {r.customer_phone ? ` · ${r.customer_phone}` : ''}
                  </Text>
                </Table.Td>
                <Table.Td>
                  <Text size="sm">{r.unit_name}</Text>
                  <Text size="xs" c="dimmed">{r.entity_name}{r.municipality ? `, ${r.municipality}` : ''}</Text>
                  {r.customers_in_entity > 1 && (
                    <Badge size="xs" variant="outline">{r.customers_in_entity} customers in this building</Badge>
                  )}
                </Table.Td>
                <Table.Td>
                  {r.public_slug ? <Anchor href={casePageUrl(r.public_slug)} target="_blank" size="sm" onClick={(e) => e.stopPropagation()}>{r.case_number}</Anchor> : '–'}
                </Table.Td>
                {admin && <Table.Td>{r.partner_name ?? <Badge color="orange">none</Badge>}</Table.Td>}
                <Table.Td><Badge variant="light">{CUSTOMER_CASE_STATUS_LABEL[r.status] ?? r.status}</Badge></Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}
      {total > PAGE && <Pagination total={Math.ceil(total / PAGE)} value={page} onChange={setPage} />}
      <CustomerCaseDrawer id={open} onClose={() => setOpen(null)} onChanged={load} />
    </Stack>
  );
}

export function AdminCustomers() {
  return (
    <Stack>
      <div>
        <Title order={3}>Customers</Title>
        <Text c="dimmed" size="sm">
          Each customer registers its own unit from the building's case page (AUT-05). Several customers can
          have separate cases under the same building; none of them sees the others.
        </Text>
      </div>
      <CustomerCaseList admin />
    </Stack>
  );
}

export function PartnerCustomers() {
  return (
    <Stack>
      <Title order={3}>My customers</Title>
      <CustomerCaseList />
    </Stack>
  );
}
