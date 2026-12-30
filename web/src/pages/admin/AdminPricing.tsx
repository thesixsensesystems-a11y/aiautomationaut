import { Alert, Button, Card, Group, JsonInput, Loader, Stack, Table, Text, Title } from '@mantine/core';
import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';

interface PricingScenario { key: string; name: string; description?: string; fixed_fee: number; price_per_m2: number; label_steps?: number; saving_pct: Record<string, number> }
interface Pricing {
  currency: string; vat_pct: number; energy_price_per_kwh: number; energy_price_increase_pct: number;
  years: number; max_discount_pct: number; scenarios: PricingScenario[];
}

const LABELS = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];

/** The pricing and value rules the proposal engine uses (AUT-06). */
export function AdminPricing() {
  const [pricing, setPricing] = useState<Pricing | null>(null);
  const [text, setText] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () => supabase.from('app_settings').select('value').eq('key', 'pricing').single().then(({ data }) => {
    const p = (data?.value ?? null) as Pricing | null;
    setPricing(p);
    setText(JSON.stringify(p, null, 2));
  });
  useEffect(() => { load(); }, []);

  const save = async () => {
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch { setMsg({ ok: false, text: 'This is not valid JSON.' }); return; }
    setBusy(true); setMsg(null);
    const { error } = await supabase.rpc('set_pricing', { p_pricing: parsed });
    setBusy(false);
    if (error) setMsg({ ok: false, text: error.message });
    else { setMsg({ ok: true, text: 'Saved. New proposal versions use these values; existing versions keep theirs.' }); load(); }
  };

  if (!pricing) return <Loader />;
  return (
    <Stack>
      <div>
        <Title order={3}>Pricing</Title>
        <Text size="sm" c="dimmed">
          Pilot values (ILS, Israeli VAT, a fixed demo price per product), editable here. Each proposal version stores the
          values it was calculated with, so changing them here never alters a proposal already made.
        </Text>
      </div>
      <Card withBorder>
        <Group gap="xl" mb="sm">
          <Text size="sm">VAT {pricing.vat_pct}%</Text>
          <Text size="sm">Energy {pricing.currency} {pricing.energy_price_per_kwh}/kWh, +{pricing.energy_price_increase_pct}% a year</Text>
          <Text size="sm">Value over {pricing.years} years</Text>
          <Text size="sm">Discount up to {pricing.max_discount_pct}%</Text>
        </Group>
        <Table withColumnBorders>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Product</Table.Th><Table.Th>Base price</Table.Th><Table.Th>Per m²</Table.Th><Table.Th>Label steps</Table.Th>
              {LABELS.map((l) => <Table.Th key={l}>Saving {l}</Table.Th>)}
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {pricing.scenarios.map((s) => (
              <Table.Tr key={s.key}>
                <Table.Td><Text size="sm" fw={500}>{s.name}</Text><Text size="xs" c="dimmed">{s.description}</Text></Table.Td>
                <Table.Td>{s.fixed_fee.toLocaleString()}</Table.Td><Table.Td>{s.price_per_m2}</Table.Td><Table.Td>{s.label_steps ?? 0}</Table.Td>
                {LABELS.map((l) => <Table.Td key={l}>{s.saving_pct[l] ?? 0}%</Table.Td>)}
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
        <Text size="xs" c="dimmed" mt="xs">
          Price = (base price + per m² × area) × (1 − discount), plus VAT. Saving per year = consumption × saving % for the
          current label × energy price. Net value = savings over the years (with the yearly price increase) − price incl. VAT.
        </Text>
      </Card>
      <Card withBorder>
        <Title order={5} mb="xs">Edit</Title>
        <JsonInput value={text} onChange={setText} autosize minRows={12} maxRows={30} formatOnBlur validationError="Invalid JSON" />
        {msg && <Alert mt="sm" color={msg.ok ? 'green' : 'red'}>{msg.text}</Alert>}
        <Button mt="sm" onClick={save} loading={busy}>Save pricing</Button>
      </Card>
    </Stack>
  );
}
