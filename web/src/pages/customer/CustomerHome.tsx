import { Stack, Table, Text, Title } from '@mantine/core';
import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';

interface CustomerCaseRow {
  id: string;
  status: string;
  created_at: string;
  entities: { name: string } | null;
  subunits: { name: string | null } | null;
}

export function CustomerHome() {
  const [rows, setRows] = useState<CustomerCaseRow[] | null>(null);

  useEffect(() => {
    // RLS returns only the signed-in customer's own cases
    supabase
      .from('customer_cases')
      .select('id, status, created_at, entities(name), subunits(name)')
      .order('created_at')
      .then(({ data }) => setRows((data as unknown as CustomerCaseRow[]) ?? []));
  }, []);

  return (
    <Stack>
      <Title order={2}>My cases</Title>
      {rows && rows.length === 0 && <Text c="dimmed">No cases yet.</Text>}
      {rows && rows.length > 0 && (
        <Table striped>
          <Table.Thead>
            <Table.Tr><Table.Th>Entity</Table.Th><Table.Th>Unit</Table.Th><Table.Th>Status</Table.Th></Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {rows.map((r) => (
              <Table.Tr key={r.id}>
                <Table.Td>{r.entities?.name}</Table.Td>
                <Table.Td>{r.subunits?.name}</Table.Td>
                <Table.Td>{r.status}</Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}
    </Stack>
  );
}
