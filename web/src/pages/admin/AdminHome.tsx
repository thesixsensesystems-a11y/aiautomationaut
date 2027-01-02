import {
  Alert, Badge, Button, Group, Loader, Modal, Paper, SimpleGrid, Stack, Table, Tabs, Text, Title,
} from '@mantine/core';
import { useCallback, useEffect, useState } from 'react';
import { money } from '../../components/proposals/types';
import { supabase } from '../../lib/supabase';

type Metrics = Record<string, number>;
interface RegionRow {
  id: string; code: string; name: string; entities: number; opportunities: number; avg_score: number | null;
  cases: number; inquiries: number; customer_cases: number; finance_approved: number; partners: number;
}
interface PartnerRow {
  id: string; name: string; active: boolean; region_code: string | null; cases: number; open_inquiries: number;
  customer_cases: number; proposals_sent: number; proposals_accepted: number; finance_approved: number;
  open_tasks: number; overdue_tasks: number; escalated_tasks: number;
}
interface AutomationRow {
  automation: string; label: string; runs_7d: number; succeeded_7d: number; in_progress: number;
  failed: number; dead: number; last_run_at: string | null;
}
interface Dashboard {
  refreshed_at: string | null; changed_since: string | null; metrics: Metrics;
  regions: RegionRow[]; partners: PartnerRow[]; automations: AutomationRow[];
  jobs: { name: string; schedule: string; active: boolean }[];
}
interface Email {
  id: string; template: string; to_address: string; subject: string; body: string; status: string;
  provider_message_id: string | null; error: string | null; sent_at: string | null; created_at: string;
}

const TEMPLATE_LABEL: Record<string, string> = {
  task_reminder: 'Task reminder', proposal_reminder: 'Proposal reminder', documents_reminder: 'Documents reminder',
};
const EMAIL_COLOR: Record<string, string> = { queued: 'blue', sent: 'green', failed: 'red' };
const fmt = (d: string | null) => (d ? new Date(d).toLocaleString() : '–');
const pct = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 100)}%` : '–');

function Tile({ label, value, hint, color }: { label: string; value: string | number; hint?: string; color?: string }) {
  return (
    <Paper withBorder p="md">
      <Text size="sm" c="dimmed">{label}</Text>
      <Text size="xl" fw={600} c={color}>{value}</Text>
      {hint && <Text size="xs" c="dimmed">{hint}</Text>}
    </Paper>
  );
}

/** Management dashboard (AUT-10): summary views refreshed by the database, plus reminders (AUT-09). */
export function AdminHome() {
  const [data, setData] = useState<Dashboard | null>(null);
  const [emails, setEmails] = useState<Email[] | null>(null);
  const [currency, setCurrency] = useState('ILS');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [openEmail, setOpenEmail] = useState<Email | null>(null);

  const load = useCallback(async () => {
    const [d, e, s] = await Promise.all([
      supabase.rpc('get_dashboard'),
      supabase.from('email_messages').select('*').order('created_at', { ascending: false }).limit(100),
      supabase.from('app_settings').select('value').eq('key', 'financing').maybeSingle(),
    ]);
    if (d.error) setMsg({ ok: false, text: d.error.message });
    else setData(d.data as Dashboard);
    setEmails((e.data as Email[] | null) ?? []);
    const c = (s.data?.value as { currency?: string } | undefined)?.currency;
    if (c) setCurrency(c);
  }, []);
  useEffect(() => { load(); }, [load]);
  // the summary is refreshed in the database within a minute of a change
  useEffect(() => {
    const t = setInterval(load, 60000);
    return () => clearInterval(t);
  }, [load]);

  const act = async (name: 'refresh_dashboard' | 'run_reminders_now') => {
    setBusy(name);
    const { data: r, error } = await supabase.rpc(name);
    setBusy(null);
    const res = r as { status: string; result: Record<string, number> | null; error: string | null } | null;
    if (error || res?.status !== 'succeeded') {
      setMsg({ ok: false, text: error?.message ?? res?.error ?? 'The run did not finish' });
    } else if (name === 'run_reminders_now') {
      const x = res.result ?? {};
      setMsg({ ok: true, text: x.skipped ? String(x.skipped)
        : `Reminders sent: ${x.task_reminders ?? 0} to partners, ${(x.proposal_reminders ?? 0) + (x.document_reminders ?? 0)} to customers. Escalated to admin: ${x.escalations ?? 0}.` });
      await supabase.rpc('refresh_dashboard');
    } else {
      setMsg({ ok: true, text: `Dashboard refreshed in ${res.result?.refresh_ms ?? 0} ms.` });
    }
    // emails are sent by an Edge Function a moment later
    await load();
    setTimeout(load, 2500);
  };

  if (!data) {
    return (
      <Stack>
        <Title order={2}>Dashboard</Title>
        {msg ? <Alert color="red">{msg.text}</Alert> : <Loader />}
      </Stack>
    );
  }
  const m = (k: string) => Number(data.metrics[k] ?? 0);
  const funnel: [string, number][] = [
    ['Records imported (entities)', m('entities')],
    ['Opportunities (score at or above threshold)', m('opportunities')],
    ['Digital cases', m('cases')],
    ['Customer cases (registered users)', m('customer_cases')],
    ['Proposals sent', m('proposals_sent')],
    ['Proposals accepted', m('proposals_accepted')],
    ['Financing submitted', m('finance_applications') - m('finance_draft') - m('finance_cancelled')],
    ['Financing approved (simulation)', m('finance_approved_in_simulation')],
  ];
  const finance: [string, string][] = [
    ['Draft', 'finance_draft'], ['Submitted', 'finance_submitted'], ['Under review', 'finance_under_review'],
    ['Documents missing', 'finance_documents_missing'], ['Approved (simulation)', 'finance_approved_in_simulation'],
    ['Declined (simulation)', 'finance_declined_in_simulation'], ['Cancelled', 'finance_cancelled'],
    ['Self-funding', 'finance_self_funding'],
  ];
  const problems = data.automations.reduce((n, a) => n + a.failed + a.dead, 0);

  return (
    <Stack>
      <Group justify="space-between" align="flex-end">
        <div>
          <Title order={2}>Dashboard</Title>
          <Text size="sm" c="dimmed">
            Updated {fmt(data.refreshed_at)}
            {data.changed_since && ' · newer changes are included within a minute'}
          </Text>
        </div>
        <Group>
          <Button variant="default" loading={busy === 'refresh_dashboard'} onClick={() => act('refresh_dashboard')}>Refresh now</Button>
          <Button variant="light" loading={busy === 'run_reminders_now'} onClick={() => act('run_reminders_now')}>Run reminders now</Button>
        </Group>
      </Group>
      {msg && <Alert color={msg.ok ? 'green' : 'red'} withCloseButton onClose={() => setMsg(null)}>{msg.text}</Alert>}

      <SimpleGrid cols={{ base: 2, md: 4 }}>
        <Tile label="Entities" value={m('entities')} hint={`${m('subunits')} sub-units`} />
        <Tile label="Opportunities" value={m('opportunities')} hint={`${pct(m('opportunities'), m('scored'))} of ${m('scored')} scored`} />
        <Tile label="Digital cases" value={m('cases')} hint={`${m('cases_with_partner')} with a partner`} />
        <Tile label="Open inquiries" value={m('inquiries_open')} hint={`${m('inquiries_unassigned')} unassigned · ${m('inquiries')} total`}
          color={m('inquiries_unassigned') ? 'orange' : undefined} />
        <Tile label="Customer cases" value={m('customer_cases')} hint={`${m('partners_active')} active partners`} />
        <Tile label="Proposals accepted" value={m('proposals_accepted')}
          hint={`${m('proposals_waiting')} waiting · ${money(m('proposals_accepted_value'), currency)}`} />
        <Tile label="Financing approved (simulation)" value={m('finance_approved_in_simulation')}
          hint={money(m('finance_approved_amount'), currency)} />
        <Tile label="Tasks overdue" value={m('tasks_overdue')} hint={`${m('tasks_open')} open · ${m('tasks_escalated')} escalated`}
          color={m('tasks_overdue') ? 'red' : undefined} />
      </SimpleGrid>

      <Tabs defaultValue="overview" keepMounted={false}>
        <Tabs.List>
          <Tabs.Tab value="overview">Overview</Tabs.Tab>
          <Tabs.Tab value="regions">Regions</Tabs.Tab>
          <Tabs.Tab value="partners">Partners</Tabs.Tab>
          <Tabs.Tab value="automations" rightSection={problems ? <Badge color="red" size="xs">{problems}</Badge> : undefined}>
            Automations
          </Tabs.Tab>
          <Tabs.Tab value="emails">Email outbox</Tabs.Tab>
        </Tabs.List>

        <Tabs.Panel value="overview" pt="md">
          <SimpleGrid cols={{ base: 1, md: 2 }}>
            <Paper withBorder p="md">
              <Title order={5} mb="xs">From record to financing</Title>
              <Table>
                <Table.Tbody>
                  {funnel.map(([label, n], i) => (
                    <Table.Tr key={label}>
                      <Table.Td>{label}</Table.Td>
                      <Table.Td ta="right" fw={600}>{n}</Table.Td>
                      <Table.Td ta="right" c="dimmed">{i > 0 ? pct(n, funnel[i - 1][1]) : ''}</Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </Paper>
            <Stack>
              <Paper withBorder p="md">
                <Title order={5} mb="xs">Financing (mock provider)</Title>
                <Table>
                  <Table.Tbody>
                    {finance.map(([label, k]) => (
                      <Table.Tr key={k}><Table.Td>{label}</Table.Td><Table.Td ta="right" fw={600}>{m(k)}</Table.Td></Table.Tr>
                    ))}
                    <Table.Tr><Table.Td>Requested (submitted financing)</Table.Td><Table.Td ta="right" fw={600}>{money(m('finance_requested_amount'), currency)}</Table.Td></Table.Tr>
                  </Table.Tbody>
                </Table>
              </Paper>
              <Paper withBorder p="md">
                <Title order={5} mb="xs">Tasks and reminders</Title>
                <Table>
                  <Table.Tbody>
                    <Table.Tr><Table.Td>Open</Table.Td><Table.Td ta="right" fw={600}>{m('tasks_open')}</Table.Td></Table.Tr>
                    <Table.Tr><Table.Td>Overdue</Table.Td><Table.Td ta="right" fw={600}>{m('tasks_overdue')}</Table.Td></Table.Tr>
                    <Table.Tr><Table.Td>Reminded, still open</Table.Td><Table.Td ta="right" fw={600}>{m('tasks_reminded')}</Table.Td></Table.Tr>
                    <Table.Tr><Table.Td>Escalated to admin</Table.Td><Table.Td ta="right" fw={600}>{m('tasks_escalated')}</Table.Td></Table.Tr>
                    <Table.Tr><Table.Td>Open admin tasks</Table.Td><Table.Td ta="right" fw={600}>{m('tasks_admin_open')}</Table.Td></Table.Tr>
                    <Table.Tr><Table.Td>Emails sent (simulated)</Table.Td><Table.Td ta="right" fw={600}>{m('emails_sent')}</Table.Td></Table.Tr>
                  </Table.Tbody>
                </Table>
              </Paper>
            </Stack>
          </SimpleGrid>
        </Tabs.Panel>

        <Tabs.Panel value="regions" pt="md">
          <Table.ScrollContainer minWidth={800}>
            <Table striped>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Region</Table.Th><Table.Th ta="right">Entities</Table.Th><Table.Th ta="right">Opportunities</Table.Th>
                  <Table.Th ta="right">Avg score</Table.Th><Table.Th ta="right">Cases</Table.Th><Table.Th ta="right">Inquiries</Table.Th>
                  <Table.Th ta="right">Customer cases</Table.Th><Table.Th ta="right">Financing approved</Table.Th><Table.Th ta="right">Partners</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {data.regions.map((r) => (
                  <Table.Tr key={r.id}>
                    <Table.Td>{r.code} · {r.name}</Table.Td><Table.Td ta="right">{r.entities}</Table.Td>
                    <Table.Td ta="right">{r.opportunities}</Table.Td><Table.Td ta="right">{r.avg_score ?? '–'}</Table.Td>
                    <Table.Td ta="right">{r.cases}</Table.Td><Table.Td ta="right">{r.inquiries}</Table.Td>
                    <Table.Td ta="right">{r.customer_cases}</Table.Td><Table.Td ta="right">{r.finance_approved}</Table.Td>
                    <Table.Td ta="right" c={r.partners ? undefined : 'red'}>{r.partners}</Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        </Tabs.Panel>

        <Tabs.Panel value="partners" pt="md">
          <Table.ScrollContainer minWidth={900}>
            <Table striped>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Partner</Table.Th><Table.Th>Region</Table.Th><Table.Th ta="right">Cases</Table.Th>
                  <Table.Th ta="right">Open inquiries</Table.Th><Table.Th ta="right">Customers</Table.Th>
                  <Table.Th ta="right">Proposals sent / accepted</Table.Th><Table.Th ta="right">Financing approved</Table.Th>
                  <Table.Th ta="right">Open tasks</Table.Th><Table.Th ta="right">Overdue</Table.Th><Table.Th ta="right">Escalated</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {data.partners.map((p) => (
                  <Table.Tr key={p.id}>
                    <Table.Td>{p.name} {!p.active && <Badge size="xs" color="gray">inactive</Badge>}</Table.Td>
                    <Table.Td>{p.region_code ?? '–'}</Table.Td><Table.Td ta="right">{p.cases}</Table.Td>
                    <Table.Td ta="right">{p.open_inquiries}</Table.Td><Table.Td ta="right">{p.customer_cases}</Table.Td>
                    <Table.Td ta="right">{p.proposals_sent} / {p.proposals_accepted}</Table.Td>
                    <Table.Td ta="right">{p.finance_approved}</Table.Td><Table.Td ta="right">{p.open_tasks}</Table.Td>
                    <Table.Td ta="right" c={p.overdue_tasks ? 'red' : undefined}>{p.overdue_tasks}</Table.Td>
                    <Table.Td ta="right" c={p.escalated_tasks ? 'grape' : undefined}>{p.escalated_tasks}</Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        </Tabs.Panel>

        <Tabs.Panel value="automations" pt="md">
          <Stack>
            <Table.ScrollContainer minWidth={800}>
              <Table striped>
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th>Automation</Table.Th><Table.Th ta="right">Runs (7 days)</Table.Th><Table.Th ta="right">Succeeded</Table.Th>
                    <Table.Th ta="right">In progress</Table.Th><Table.Th ta="right">Failed (retrying)</Table.Th>
                    <Table.Th ta="right">Dead</Table.Th><Table.Th>Last run</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {data.automations.map((a) => (
                    <Table.Tr key={a.automation}>
                      <Table.Td><Text size="sm" fw={500}>{a.automation}</Text><Text size="xs" c="dimmed">{a.label}</Text></Table.Td>
                      <Table.Td ta="right">{a.runs_7d}</Table.Td><Table.Td ta="right">{a.succeeded_7d}</Table.Td>
                      <Table.Td ta="right">{a.in_progress}</Table.Td>
                      <Table.Td ta="right" c={a.failed ? 'orange' : undefined}>{a.failed}</Table.Td>
                      <Table.Td ta="right" c={a.dead ? 'red' : undefined}>{a.dead}</Table.Td>
                      <Table.Td>{fmt(a.last_run_at)}</Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </Table.ScrollContainer>
            <Text size="sm" c="dimmed">
              Failed runs are retried every 5 minutes, up to 3 times; then they are "dead" and an admin task is created.
              Scheduled jobs: {data.jobs.map((j) => `${j.name} (${j.schedule}${j.active ? '' : ', off'})`).join(', ') || 'none'}. Times are UTC.
            </Text>
          </Stack>
        </Tabs.Panel>

        <Tabs.Panel value="emails" pt="md">
          <Stack>
            <Text size="sm" c="dimmed">
              Email is simulated in the pilot: messages are stored here and marked sent, nothing leaves the platform.
            </Text>
            {!emails ? <Loader /> : emails.length === 0 ? <Text c="dimmed">No emails yet.</Text> : (
              <Table.ScrollContainer minWidth={800}>
                <Table highlightOnHover>
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th>Created</Table.Th><Table.Th>Type</Table.Th><Table.Th>To</Table.Th>
                      <Table.Th>Subject</Table.Th><Table.Th>Status</Table.Th>
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {emails.map((e) => (
                      <Table.Tr key={e.id} style={{ cursor: 'pointer' }} onClick={() => setOpenEmail(e)}>
                        <Table.Td>{fmt(e.created_at)}</Table.Td>
                        <Table.Td>{TEMPLATE_LABEL[e.template] ?? e.template}</Table.Td>
                        <Table.Td>{e.to_address}</Table.Td>
                        <Table.Td>{e.subject}</Table.Td>
                        <Table.Td><Badge variant="light" color={EMAIL_COLOR[e.status] ?? 'gray'}>{e.status}</Badge></Table.Td>
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
              </Table.ScrollContainer>
            )}
          </Stack>
        </Tabs.Panel>
      </Tabs>

      <Modal opened={!!openEmail} onClose={() => setOpenEmail(null)} title={openEmail?.subject} size="lg">
        {openEmail && (
          <Stack gap="xs">
            <Text size="sm"><b>To:</b> {openEmail.to_address}</Text>
            <Text size="sm"><b>Status:</b> {openEmail.status}{openEmail.provider_message_id && ` · ${openEmail.provider_message_id}`}
              {openEmail.sent_at && ` · ${fmt(openEmail.sent_at)}`}</Text>
            {openEmail.error && <Alert color="red">{openEmail.error}</Alert>}
            <Paper withBorder p="sm"><Text size="sm" style={{ whiteSpace: 'pre-line' }}>{openEmail.body}</Text></Paper>
          </Stack>
        )}
      </Modal>
    </Stack>
  );
}
