import { Badge, Loader, Table, Text } from '@mantine/core';
import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { FINANCE_STATUS_COLOR, FINANCE_STATUS_LABEL, SOURCE_LABEL, type FinanceEvent, type FinanceStatus } from './types';

/** Every status of one application, with who caused it (RLS: case parties only). */
export function FinanceHistory({ applicationId, version = 0 }: { applicationId: string; version?: number }) {
  const [rows, setRows] = useState<FinanceEvent[] | null>(null);
  useEffect(() => {
    supabase.from('finance_status_events').select('id, status, source, message, received_at')
      .eq('application_id', applicationId).order('received_at').order('id')
      .then(({ data }) => setRows((data as FinanceEvent[] | null) ?? []));
  }, [applicationId, version]);

  if (!rows) return <Loader size="sm" />;
  return (
    <Table>
      <Table.Tbody>
        {rows.map((e) => (
          <Table.Tr key={e.id}>
            <Table.Td w={170}><Text size="xs" c="dimmed">{new Date(e.received_at).toLocaleString()}</Text></Table.Td>
            <Table.Td w={190}>
              <Badge size="sm" variant="light" color={FINANCE_STATUS_COLOR[e.status as FinanceStatus] ?? 'gray'}>
                {FINANCE_STATUS_LABEL[e.status as FinanceStatus] ?? e.status}
              </Badge>
            </Table.Td>
            <Table.Td><Text size="xs">{SOURCE_LABEL[e.source] ?? e.source}{e.message ? ` – ${e.message}` : ''}</Text></Table.Td>
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}
