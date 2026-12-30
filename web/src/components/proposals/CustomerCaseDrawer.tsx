import {
  Accordion, Alert, Anchor, Badge, Button, Checkbox, Divider, Drawer, Group, Loader, NumberInput, Select, SimpleGrid,
  Stack, Text, Textarea, Title,
} from '@mantine/core';
import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { DocumentList } from '../documents/DocumentList';
import { FinanceSummary } from '../finance/FinanceSummary';
import { StatusHistory } from '../work/StatusHistory';
import { AssumptionList, ScenarioTable } from './ScenarioTable';
import {
  CUSTOMER_CASE_STATUS_LABEL, PROPOSAL_STATUS_COLOR, money, type Assumptions, type Proposal, type Scenario,
} from './types';

interface CaseRow {
  id: string;
  status: string;
  customer_name: string | null;
  customer_email: string | null;
  customer_phone: string | null;
  entity_name: string;
  municipality: string | null;
  unit_name: string | null;
  case_number: string | null;
  partner_name: string | null;
}

interface Preview { ok: boolean; missing: string[]; assumptions: Assumptions; scenarios: Scenario[] }

const MISSING_LABEL: Record<string, string> = {
  area_m2: 'area', annual_consumption_kwh: 'annual consumption', energy_label: 'energy label',
};

/** Partner / admin view of one customer case: proposals (AUT-06), documents, history. */
export function CustomerCaseDrawer({ id, onClose, onChanged }: {
  id: string | null;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [row, setRow] = useState<CaseRow | null>(null);
  const [proposals, setProposals] = useState<Proposal[] | null>(null);
  const [defaults, setDefaults] = useState<Assumptions | null>(null);
  const [form, setForm] = useState<Assumptions & { scenario_keys: string[] }>({ scenario_keys: [] });
  const [preview, setPreview] = useState<Preview | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  const load = useCallback(async () => {
    if (!id) return;
    const [c, p] = await Promise.all([
      supabase.from('customer_case_overview').select('*').eq('id', id).maybeSingle(),
      supabase.from('proposal_overview').select('*').eq('customer_case_id', id).order('version', { ascending: false }),
    ]);
    setRow(c.data as CaseRow | null);
    setProposals((p.data as Proposal[] | null) ?? []);
  }, [id]);

  // defaults: the unit's details and current pricing, or the latest version's assumptions
  useEffect(() => {
    if (!id) return;
    setError(null); setPreview(null); setNote('');
    load();
    supabase.rpc('proposal_defaults', { p_customer_case_id: id }).then(({ data, error: e }) => {
      if (e) { setError(e.message); return; }
      const d = data as Assumptions;
      setDefaults(d);
      setForm({
        area_m2: d.area_m2 ?? null, annual_consumption_kwh: d.annual_consumption_kwh ?? null,
        energy_label: d.energy_label ?? null, discount_pct: 0, energy_price_per_kwh: d.energy_price_per_kwh ?? null,
        scenario_keys: (d.scenarios ?? []).map((s) => s.key),
      });
    });
  }, [id, load]);

  // live calculation while the partner edits (saves nothing)
  useEffect(() => {
    if (!id || !defaults) return;
    const t = setTimeout(() => {
      supabase.rpc('preview_proposal', { p_customer_case_id: id, p_overrides: form }).then(({ data, error: e }) => {
        if (e) setPreview({ ok: false, missing: [], assumptions: {}, scenarios: [] });
        else setPreview(data as Preview);
        setError(e ? e.message : null);
      });
    }, 300);
    return () => clearTimeout(t);
  }, [id, defaults, form]);

  const accepted = proposals?.find((p) => p.status === 'accepted');
  const locked = !!accepted || ['accepted', 'financing', 'closed'].includes(row?.status ?? '');

  const act = async (what: string, fn: () => PromiseLike<{ error: { message: string } | null }>) => {
    setBusy(what); setError(null);
    const { error: e } = await fn();
    setBusy(null);
    if (e) { setError(e.message); return false; }
    await load(); setVersion((v) => v + 1); onChanged();
    return true;
  };

  const save = () => act('save', () => supabase.rpc('save_proposal', {
    p_customer_case_id: id, p_overrides: form, p_note: note || null,
  })).then((ok) => ok && setNote(''));
  const send = (p: Proposal) => act(`send-${p.id}`, () => supabase.rpc('send_proposal', { p_id: p.id }));

  const set = (k: keyof Assumptions, v: unknown) => setForm((f) => ({ ...f, [k]: v === '' ? null : v }));

  return (
    <Drawer opened={!!id} onClose={onClose} position="right" size="xl" title={<Title order={4}>Customer case</Title>}>
      {!row ? <Loader /> : (
        <Stack>
          <Group justify="space-between" align="flex-start">
            <div>
              <Text fw={600}>{row.customer_name ?? row.customer_email}</Text>
              <Text size="sm">
                {row.customer_email && <Anchor href={`mailto:${row.customer_email}`} size="sm">{row.customer_email}</Anchor>}
                {row.customer_phone ? ` · ${row.customer_phone}` : ''}
              </Text>
              <Text size="sm" c="dimmed">{row.unit_name} · {row.entity_name}{row.municipality ? `, ${row.municipality}` : ''} · {row.case_number}</Text>
            </div>
            <Badge variant="light">{CUSTOMER_CASE_STATUS_LABEL[row.status] ?? row.status}</Badge>
          </Group>
          {error && <Alert color="red" withCloseButton onClose={() => setError(null)}>{error}</Alert>}

          <Divider label="New proposal version" labelPosition="left" />
          {locked ? (
            <Alert color="green">The customer accepted proposal v{accepted?.version}. Next step: financing.</Alert>
          ) : (
            <Stack gap="sm">
              <SimpleGrid cols={{ base: 1, sm: 3 }}>
                <NumberInput label="Area (m²)" min={1} value={form.area_m2 ?? ''} onChange={(v) => set('area_m2', v)} />
                <NumberInput label="Annual consumption (kWh)" min={0} thousandSeparator=" "
                  value={form.annual_consumption_kwh ?? ''} onChange={(v) => set('annual_consumption_kwh', v)} />
                <Select label="Energy label now" data={['A', 'B', 'C', 'D', 'E', 'F', 'G']}
                  value={form.energy_label ?? null} onChange={(v) => set('energy_label', v)} />
                <NumberInput label="Energy price per kWh" min={0} decimalScale={3} step={0.01}
                  value={form.energy_price_per_kwh ?? ''} onChange={(v) => set('energy_price_per_kwh', v)} />
                <NumberInput label="Discount (%)" min={0} max={100} decimalScale={1}
                  value={form.discount_pct ?? 0} onChange={(v) => set('discount_pct', v)} />
              </SimpleGrid>
              <Checkbox.Group label="Options to offer" value={form.scenario_keys}
                onChange={(v) => setForm((f) => ({ ...f, scenario_keys: v }))}>
                <Group mt={4}>
                  {(defaults?.scenarios ?? []).map((s) => <Checkbox key={s.key} value={s.key} label={s.name} />)}
                </Group>
              </Checkbox.Group>
              {preview && !preview.ok && preview.missing.length > 0 && (
                <Text size="sm" c="orange">Fill in: {preview.missing.map((m) => MISSING_LABEL[m] ?? m).join(', ')}</Text>
              )}
              {preview?.ok && preview.scenarios.length > 0 && (
                <ScenarioTable scenarios={preview.scenarios} assumptions={preview.assumptions} />
              )}
              <Textarea label="Note for this version (optional)" autosize minRows={1} maxLength={2000}
                value={note} onChange={(e) => setNote(e.currentTarget.value)} />
              <Group>
                <Button onClick={save} loading={busy === 'save'} disabled={!preview?.ok || !preview.scenarios.length}>
                  Save as new version
                </Button>
                <Text size="xs" c="dimmed">Saved as a draft; the customer sees it once you send it.</Text>
              </Group>
            </Stack>
          )}

          <Divider label="Versions" labelPosition="left" />
          {proposals === null ? <Loader size="sm" /> : proposals.length === 0 ? (
            <Text size="sm" c="dimmed">No proposal yet.</Text>
          ) : (
            <Accordion variant="separated" defaultValue={proposals[0].id}>
              {proposals.map((p) => (
                <Accordion.Item key={p.id} value={p.id}>
                  <Accordion.Control>
                    <Group gap="xs">
                      <Text fw={600} size="sm">v{p.version}</Text>
                      <Badge size="sm" color={PROPOSAL_STATUS_COLOR[p.status]}>{p.status}</Badge>
                      <Text size="sm" c="dimmed">{new Date(p.created_at).toLocaleString()}</Text>
                      <Text size="sm">from {money(Math.min(...p.scenarios.map((s) => s.price_incl_vat)), p.assumptions.currency)}</Text>
                    </Group>
                  </Accordion.Control>
                  <Accordion.Panel>
                    <Stack gap="xs">
                      {p.note && <Text size="sm">Note: {p.note}</Text>}
                      {p.status === 'draft' && !locked && (
                        <Group>
                          <Button size="xs" onClick={() => send(p)} loading={busy === `send-${p.id}`}>Send to customer</Button>
                          <Text size="xs" c="dimmed">An earlier sent version the customer has not answered is replaced.</Text>
                        </Group>
                      )}
                      {p.sent_at && <Text size="xs" c="dimmed">Sent {new Date(p.sent_at).toLocaleString()}</Text>}
                      {p.responded_at && (
                        <Text size="sm">
                          {p.status === 'accepted' ? 'Accepted' : 'Declined'} {new Date(p.responded_at).toLocaleString()}
                          {p.response_note ? ` · “${p.response_note}”` : ''}
                        </Text>
                      )}
                      <ScenarioTable scenarios={p.scenarios} assumptions={p.assumptions} accepted={p.accepted_scenario} />
                      <AssumptionList a={p.assumptions} />
                    </Stack>
                  </Accordion.Panel>
                </Accordion.Item>
              ))}
            </Accordion>
          )}

          <Divider label="Financing" labelPosition="left" />
          <FinanceSummary key={`${row.id}-${version}`} customerCaseId={row.id} />

          <Divider label="Documents" labelPosition="left" />
          <DocumentList customerCaseId={row.id} />

          <Divider label="History" labelPosition="left" />
          <StatusHistory table="customer_cases" id={row.id} version={version} />
        </Stack>
      )}
    </Drawer>
  );
}
