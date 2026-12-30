import { Alert, Badge, Loader, Stack, Table, Text, Title } from '@mantine/core';
import { useEffect, useState } from 'react';
import type { PartnerSummary } from '../../components/work/PartnerSummaryCards';
import { supabase } from '../../lib/supabase';

/** All 30 partners and what is on their plate (partner_summary). */
export function AdminPartners() {
  const [rows, setRows] = useState<PartnerSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    supabase.from('partner_summary').select('*').order('region_code').then(({ data, error: e }) => {
      if (e) setError(e.message);
      setRows((data as PartnerSummary[] | null) ?? []);
    });
  }, []);

  return (
    <Stack>
      <div>
        <Title order={3}>Partners</Title>
        <Text c="dimmed" size="sm">Each partner signs in with its own account and sees only the rows on its line.</Text>
      </div>
      {error && <Alert color="red">{error}</Alert>}
      {rows === null ? <Loader /> : (
        <Table striped highlightOnHover>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Region</Table.Th>
              <Table.Th>Partner</Table.Th>
              <Table.Th>Entities</Table.Th>
              <Table.Th>Opportunities</Table.Th>
              <Table.Th>Open cases</Table.Th>
              <Table.Th>Open inquiries</Table.Th>
              <Table.Th>Open tasks</Table.Th>
              <Table.Th>Overdue</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {rows.map((p) => (
              <Table.Tr key={p.partner_id}>
                <Table.Td>{p.region_code ?? '–'}</Table.Td>
                <Table.Td>
                  <Text size="sm">{p.name} {!p.active && <Badge color="gray" size="xs">inactive</Badge>}</Text>
                  <Text size="xs" c="dimmed">{p.email}</Text>
                </Table.Td>
                <Table.Td>{p.entities}</Table.Td>
                <Table.Td>{p.opportunities}</Table.Td>
                <Table.Td>{p.open_cases}</Table.Td>
                <Table.Td>{p.open_inquiries}</Table.Td>
                <Table.Td>{p.open_tasks}</Table.Td>
                <Table.Td>{p.overdue_tasks ? <Badge color="red">{p.overdue_tasks}</Badge> : 0}</Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}
    </Stack>
  );
}
