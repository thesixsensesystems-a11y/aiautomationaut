import {
  Alert, Badge, Button, Group, Loader, Pagination, SegmentedControl, Stack, Table, Text,
} from '@mantine/core';
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '../../lib/supabase';

interface TaskRow {
  id: string;
  title: string;
  description: string | null;
  assignee_role: string;
  partner_name: string | null;
  related_table: string | null;
  related_id: string | null;
  related_label: string | null;
  due_at: string | null;
  status: string;
  overdue: boolean;
  escalation_level: number;
  created_at: string;
}

const PAGE = 25;
const STATUS_COLOR: Record<string, string> = { open: 'blue', done: 'green', cancelled: 'gray' };

/** Tasks the signed-in user can see (RLS): a partner's own, or all for an admin. */
export function TaskList({ admin = false, compact = false, onOpenInquiry, onChanged }: {
  admin?: boolean;
  compact?: boolean;
  onOpenInquiry?: (id: string) => void;
  onChanged?: () => void;
}) {
  const navigate = useNavigate();
  const [rows, setRows] = useState<TaskRow[] | null>(null);
  // inquiry tasks open the inquiry; new-customer tasks open the customer list
  const openable = (t: TaskRow) =>
    (t.related_table === 'inquiries' && !!onOpenInquiry) || t.related_table === 'customer_cases';
  const open = (t: TaskRow) => {
    if (t.related_table === 'inquiries' && t.related_id) onOpenInquiry?.(t.related_id);
    else if (t.related_table === 'customer_cases') navigate(admin ? '/admin/customers' : '/partner/customers');
  };
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [filter, setFilter] = useState('open');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    let q = supabase.from('task_overview').select('*', { count: 'exact' })
      .order('due_at', { ascending: true, nullsFirst: false }).order('created_at')
      .range((page - 1) * PAGE, page * PAGE - 1);
    if (filter !== 'all') q = q.eq('status', filter);
    const { data, count, error: e } = await q;
    if (e) setError(e.message);
    setRows((data as TaskRow[] | null) ?? []);
    setTotal(count ?? 0);
  }, [page, filter]);

  useEffect(() => { load(); }, [load]);

  const setStatus = async (task: TaskRow, status: 'open' | 'done' | 'cancelled') => {
    setBusy(task.id); setError(null);
    const { error: e } = await supabase.rpc('update_task_status', { p_id: task.id, p_status: status });
    setBusy(null);
    if (e) { setError(e.message); return; }
    load();
    onChanged?.();
  };

  return (
    <Stack>
      {!compact && (
        <Group justify="space-between">
          <SegmentedControl value={filter} onChange={(v) => { setFilter(v); setPage(1); }}
            data={[{ value: 'open', label: 'Open' }, { value: 'done', label: 'Done' },
              { value: 'cancelled', label: 'Cancelled' }, { value: 'all', label: 'All' }]} />
          <Text size="sm" c="dimmed">{total} tasks</Text>
        </Group>
      )}
      {error && <Alert color="red" withCloseButton onClose={() => setError(null)}>{error}</Alert>}
      {rows === null ? <Loader /> : rows.length === 0 ? <Text c="dimmed" size="sm">Nothing to do.</Text> : (
        <Table striped>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Task</Table.Th>
              {admin && <Table.Th>For</Table.Th>}
              <Table.Th>Due</Table.Th>
              <Table.Th>Status</Table.Th>
              <Table.Th />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {rows.map((t) => (
              <Table.Tr key={t.id}>
                <Table.Td>
                  <Text size="sm" fw={500}
                    style={{ cursor: openable(t) ? 'pointer' : undefined }}
                    onClick={() => open(t)}>
                    {t.title}
                  </Text>
                  {!compact && t.description && <Text size="xs" c="dimmed" lineClamp={2} style={{ whiteSpace: 'pre-line' }}>{t.description}</Text>}
                </Table.Td>
                {admin && <Table.Td>{t.assignee_role === 'admin' ? <Badge color="grape">admin</Badge> : t.partner_name}</Table.Td>}
                <Table.Td>
                  {t.due_at ? <Text size="sm" c={t.overdue ? 'red' : undefined}>{new Date(t.due_at).toLocaleString()}</Text> : '–'}
                  {t.overdue && <Badge color="red" size="xs">overdue</Badge>}
                  {t.status === 'open' && t.escalation_level === 1 && <Badge color="orange" size="xs" ml={4}>reminded</Badge>}
                  {t.status === 'open' && t.escalation_level >= 2 && <Badge color="grape" size="xs" ml={4}>escalated</Badge>}
                </Table.Td>
                <Table.Td><Badge color={STATUS_COLOR[t.status] ?? 'gray'} variant="light">{t.status}</Badge></Table.Td>
                <Table.Td>
                  <Group gap={4} justify="flex-end" wrap="nowrap">
                    {t.status === 'open' && (
                      <Button size="xs" variant="light" loading={busy === t.id} onClick={() => setStatus(t, 'done')}>Done</Button>
                    )}
                    {t.status === 'open' && admin && (
                      <Button size="xs" variant="subtle" color="gray" onClick={() => setStatus(t, 'cancelled')}>Cancel</Button>
                    )}
                    {t.status !== 'open' && !compact && (
                      <Button size="xs" variant="subtle" onClick={() => setStatus(t, 'open')}>Reopen</Button>
                    )}
                  </Group>
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}
      {!compact && total > PAGE && <Pagination total={Math.ceil(total / PAGE)} value={page} onChange={setPage} />}
    </Stack>
  );
}
