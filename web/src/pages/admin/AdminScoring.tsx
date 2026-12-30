import {
  Alert, Button, Card, Group, JsonInput, Loader, Modal, NumberInput, Stack, Switch, Table, Text, TextInput, Title,
} from '@mantine/core';
import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';

interface Rule { id: string; criterion: string; weight: number; config: Record<string, unknown>; active: boolean }
type Draft = { id: string | null; criterion: string; weight: number; config: string; active: boolean };

const EMPTY: Draft = { id: null, criterion: '', weight: 0.1, config: '{\n  "type": "linear",\n  "min": 0,\n  "max": 100,\n  "source": "subunits",\n  "aggregate": "sum"\n}', active: true };

/**
 * Opportunity scoring (AUT-02): criteria, weights and threshold. Every change
 * rescores all entities automatically. A missing value scores 0 points and is
 * shown as "missing" in the score breakdown.
 */
export function AdminScoring() {
  const [rules, setRules] = useState<Rule[] | null>(null);
  const [threshold, setThreshold] = useState<number | string>('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const [r, t] = await Promise.all([
      supabase.from('scoring_rules').select('id, criterion, weight, config, active').order('criterion'),
      supabase.from('app_settings').select('value').eq('key', 'opportunity_threshold').maybeSingle(),
    ]);
    if (r.error) setMsg({ ok: false, text: r.error.message });
    setRules((r.data as Rule[] | null) ?? []);
    setThreshold(Number(t.data?.value ?? 60));
  }, []);
  useEffect(() => { load(); }, [load]);

  const done = async (error: { message: string } | null, text: string) => {
    setBusy(false);
    setMsg(error ? { ok: false, text: error.message } : { ok: true, text });
    if (!error) { setDraft(null); await load(); }
  };

  const saveThreshold = async () => {
    const n = Number(threshold);
    if (!Number.isFinite(n) || n < 0 || n > 100) { setMsg({ ok: false, text: 'The threshold is a score from 0 to 100.' }); return; }
    setBusy(true);
    const { error } = await supabase.from('app_settings').update({ value: n }).eq('key', 'opportunity_threshold');
    await done(error, 'Threshold saved. All entities are being rescored.');
  };

  const saveRule = async () => {
    if (!draft) return;
    let config: unknown;
    try { config = JSON.parse(draft.config); } catch { setMsg({ ok: false, text: 'The rule config is not valid JSON.' }); return; }
    if (!draft.criterion.trim()) { setMsg({ ok: false, text: 'A rule needs a criterion (the field name).' }); return; }
    setBusy(true);
    const row = { criterion: draft.criterion.trim(), weight: draft.weight, config, active: draft.active };
    const { error } = draft.id
      ? await supabase.from('scoring_rules').update(row).eq('id', draft.id)
      : await supabase.from('scoring_rules').insert(row);
    await done(error, 'Rule saved. All entities are being rescored.');
  };

  const removeRule = async (rule: Rule) => {
    if (!window.confirm(`Delete the rule "${rule.criterion}"?`)) return;
    setBusy(true);
    const { error } = await supabase.from('scoring_rules').delete().eq('id', rule.id);
    await done(error, 'Rule deleted. All entities are being rescored.');
  };

  const toggle = async (rule: Rule) => {
    setBusy(true);
    const { error } = await supabase.from('scoring_rules').update({ active: !rule.active }).eq('id', rule.id);
    await done(error, `Rule ${rule.active ? 'switched off' : 'switched on'}. All entities are being rescored.`);
  };

  if (!rules) return <Loader />;
  const totalWeight = rules.filter((r) => r.active).reduce((s, r) => s + Number(r.weight), 0);

  return (
    <Stack>
      <div>
        <Title order={3}>Scoring</Title>
        <Text size="sm" c="dimmed">
          Test rules for the pilot. Score = Σ(points × weight) / Σ(weights) over the active rules, 0–100. A value
          that is missing scores 0 points and shows as "missing". Every change rescores all entities.
        </Text>
      </div>
      {msg && <Alert color={msg.ok ? 'green' : 'red'} withCloseButton onClose={() => setMsg(null)}>{msg.text}</Alert>}

      <Card withBorder>
        <Group align="end">
          <NumberInput label="Opportunity threshold" description="An entity with this score or higher is an opportunity"
            min={0} max={100} value={threshold} onChange={setThreshold} w={260} />
          <Button onClick={saveThreshold} loading={busy}>Save threshold</Button>
        </Group>
      </Card>

      <Card withBorder>
        <Group justify="space-between" mb="sm">
          <Title order={5}>Criteria and weights</Title>
          <Button variant="light" onClick={() => setDraft(EMPTY)}>Add rule</Button>
        </Group>
        <Table>
          <Table.Thead>
            <Table.Tr><Table.Th>Criterion</Table.Th><Table.Th>Weight</Table.Th><Table.Th>Share</Table.Th><Table.Th>Rule</Table.Th><Table.Th>Active</Table.Th><Table.Th /></Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {rules.map((r) => (
              <Table.Tr key={r.id}>
                <Table.Td><Text size="sm" fw={500}>{r.criterion}</Text></Table.Td>
                <Table.Td>{r.weight}</Table.Td>
                <Table.Td>{r.active && totalWeight > 0 ? `${Math.round((Number(r.weight) / totalWeight) * 100)}%` : '–'}</Table.Td>
                <Table.Td><Text size="xs" ff="monospace">{JSON.stringify(r.config)}</Text></Table.Td>
                <Table.Td><Switch checked={r.active} onChange={() => toggle(r)} disabled={busy} /></Table.Td>
                <Table.Td>
                  <Group gap="xs" wrap="nowrap">
                    <Button size="compact-sm" variant="subtle"
                      onClick={() => setDraft({ id: r.id, criterion: r.criterion, weight: Number(r.weight), config: JSON.stringify(r.config, null, 2), active: r.active })}>
                      Edit
                    </Button>
                    <Button size="compact-sm" variant="subtle" color="red" onClick={() => removeRule(r)}>Delete</Button>
                  </Group>
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
        <Text size="xs" c="dimmed" mt="xs">
          Rule types: "linear" (min → 0 points, max → 100), "linear_inverse" (min → 100, max → 0), "map"
          ({'{"values": {"A": 0, "G": 100}}'}). source: "entity" or "subunits"; aggregate: sum, avg, min or max.
        </Text>
      </Card>

      <Modal opened={!!draft} onClose={() => setDraft(null)} title={draft?.id ? 'Edit rule' : 'Add rule'} size="lg">
        {draft && (
          <Stack>
            <TextInput label="Criterion" description="Field name in the imported data, e.g. area_m2 or energy_label"
              value={draft.criterion} onChange={(e) => setDraft({ ...draft, criterion: e.currentTarget.value })} />
            <NumberInput label="Weight" min={0} step={0.05} decimalScale={4} value={draft.weight}
              onChange={(v) => setDraft({ ...draft, weight: Number(v) || 0 })} />
            <JsonInput label="Rule" autosize minRows={6} formatOnBlur validationError="Invalid JSON"
              value={draft.config} onChange={(v) => setDraft({ ...draft, config: v })} />
            <Switch label="Active" checked={draft.active} onChange={(e) => setDraft({ ...draft, active: e.currentTarget.checked })} />
            <Button onClick={saveRule} loading={busy}>Save rule</Button>
          </Stack>
        )}
      </Modal>
    </Stack>
  );
}
