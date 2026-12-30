import { Alert, Badge, Button, Group, Loader, Modal, Select, Stack, Table, Text, TextInput, Title } from '@mantine/core';
import { useCallback, useEffect, useState } from 'react';
import { FinanceHistory } from '../../components/finance/FinanceHistory';
import {
  FINANCE_STATUS_COLOR, FINANCE_STATUS_LABEL, FUNDING_LABEL, PROVIDER_STATUSES, type FinanceStatus,
} from '../../components/finance/types';
import { money } from '../../components/proposals/types';
import { supabase } from '../../lib/supabase';

interface Row {
  id: string; status: FinanceStatus; funding_type: 'self_funding' | 'financing'; requested_amount: number | null;
  currency: string; provider_ref: string | null; status_message: string | null; submission_count: number;
  submitted_at: string | null; updated_at: string; case_number: string | null; unit_name: string | null;
  entity_name: string; customer_name: string | null; partner_name: string | null;
}

/** All financing applications (AUT-07/08); the admin can make the mock provider send any status. */
export function AdminFinance() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [filter, setFilter] = useState<string | null>(null);
  const [open, setOpen] = useState<Row | null>(null);
  const [status, setStatus] = useState<string | null>('under_review');
  const [message, setMessage] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0);

  const load = useCallback(async () => {
    let q = supabase.from('finance_application_overview').select('*').order('updated_at', { ascending: false }).limit(500);
    if (filter) q = q.eq('status', filter);
    const { data, error } = await q;
    if (error) setMsg({ ok: false, text: error.message });
    const list = (data as Row[] | null) ?? [];
    setRows(list);
    setOpen((o) => (o ? list.find((r) => r.id === o.id) ?? o : o));
    setVersion((v) => v + 1);
  }, [filter]);
  useEffect(() => { load(); }, [load]);

  const simulate = async () => {
    if (!open || !status) return;
    setBusy(true);
    const { error } = await supabase.rpc('simulate_provider_status', { p_id: open.id, p_status: status, p_message: message || null });
    setBusy(false);
    setMsg(error ? { ok: false, text: error.message } : { ok: true, text: 'Sent to the mock provider; its update arrives in a moment.' });
    if (!error) setTimeout(load, 2000);
  };
  const cancel = async () => {
    if (!open || !window.confirm('Cancel this application?')) return;
    const { error } = await supabase.rpc('cancel_finance_application', { p_id: open.id });
    setMsg(error ? { ok: false, text: error.message } : { ok: true, text: 'Application cancelled.' });
    load();
  };

  const counts = (rows ?? []).reduce<Record<string, number>>((m, r) => ({ ...m, [r.status]: (m[r.status] ?? 0) + 1 }), {});

  return (
    <Stack>
      <Group justify="space-between">
        <div>
          <Title order={3}>Financing</Title>
          <Text size="sm" c="dimmed">Simulation with the mock provider (AUT-07 sends, AUT-08 receives). No real credit decisions.</Text>
        </div>
        <Select placeholder="All statuses" clearable w={240} value={filter} onChange={setFilter}
          data={Object.entries(FINANCE_STATUS_LABEL).map(([value, label]) => ({ value, label }))} />
      </Group>
      {!filter && rows && rows.length > 0 && (
        <Group gap="xs">
          {Object.entries(counts).map(([s, n]) => (
            <Badge key={s} variant="light" color={FINANCE_STATUS_COLOR[s as FinanceStatus]}>{FINANCE_STATUS_LABEL[s as FinanceStatus]}: {n}</Badge>
          ))}
        </Group>
      )}
      {msg && <Alert color={msg.ok ? 'green' : 'red'} withCloseButton onClose={() => setMsg(null)}>{msg.text}</Alert>}
      {!rows ? <Loader /> : rows.length === 0 ? <Text c="dimmed">No applications.</Text> : (
        <Table highlightOnHover>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Customer</Table.Th><Table.Th>Case</Table.Th><Table.Th>Partner</Table.Th><Table.Th>Funding</Table.Th>
              <Table.Th>Amount</Table.Th><Table.Th>Status</Table.Th><Table.Th>Updated</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {rows.map((r) => (
              <Table.Tr key={r.id} style={{ cursor: 'pointer' }} onClick={() => { setOpen(r); setMsg(null); }}>
                <Table.Td>{r.customer_name}</Table.Td>
                <Table.Td><Text size="sm">{r.case_number}</Text><Text size="xs" c="dimmed">{r.entity_name} · {r.unit_name}</Text></Table.Td>
                <Table.Td>{r.partner_name ?? '–'}</Table.Td>
                <Table.Td>{FUNDING_LABEL[r.funding_type]}</Table.Td>
                <Table.Td>{r.requested_amount != null ? money(r.requested_amount, r.currency) : '–'}</Table.Td>
                <Table.Td><Badge variant="light" color={FINANCE_STATUS_COLOR[r.status]}>{FINANCE_STATUS_LABEL[r.status]}</Badge></Table.Td>
                <Table.Td><Text size="xs" c="dimmed">{new Date(r.updated_at).toLocaleString()}</Text></Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}

      <Modal opened={!!open} onClose={() => setOpen(null)} size="xl" title={open ? `${open.customer_name} · ${open.case_number}` : ''}>
        {open && (
          <Stack>
            <Group gap="xs">
              <Badge variant="light" color={FINANCE_STATUS_COLOR[open.status]}>{FINANCE_STATUS_LABEL[open.status]}</Badge>
              <Text size="sm">{FUNDING_LABEL[open.funding_type]}{open.requested_amount != null && ` · ${money(open.requested_amount, open.currency)}`}</Text>
              {open.provider_ref && <Text size="xs" c="dimmed">ref. {open.provider_ref}</Text>}
            </Group>
            {open.status_message && <Text size="sm">Provider: {open.status_message}</Text>}
            <FinanceHistory applicationId={open.id} version={version} />
            {open.funding_type === 'financing' && open.submission_count > 0 && (
              <Group align="end">
                <Select label="Simulate a provider update" w={230} value={status} onChange={setStatus} allowDeselect={false}
                  data={PROVIDER_STATUSES.map((s) => ({ value: s, label: FINANCE_STATUS_LABEL[s] }))} comboboxProps={{ zIndex: 1000 }} />
                <TextInput label="Message" placeholder="optional" value={message} onChange={(e) => setMessage(e.currentTarget.value)} />
                <Button onClick={simulate} loading={busy}>Send</Button>
              </Group>
            )}
            <Text size="xs" c="dimmed">
              A decided or cancelled application ignores further updates (they are kept in the history as "Ignored").
            </Text>
            {!['approved_in_simulation', 'declined_in_simulation', 'cancelled'].includes(open.status) && (
              <Group><Button variant="subtle" color="red" onClick={cancel}>Cancel application</Button></Group>
            )}
          </Stack>
        )}
      </Modal>
    </Stack>
  );
}
