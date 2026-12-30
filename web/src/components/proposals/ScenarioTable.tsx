import { Badge, Radio, Table, Text } from '@mantine/core';
import { money, num, type Assumptions, type Scenario } from './types';

/** The scenarios of a proposal side by side. With onSelect, one can be chosen. */
export function ScenarioTable({ scenarios, assumptions, selected, onSelect, accepted }: {
  scenarios: Scenario[];
  assumptions?: Assumptions;
  selected?: string | null;
  onSelect?: (key: string) => void;
  accepted?: string | null;
}) {
  const cur = assumptions?.currency ?? 'EUR';
  const best = scenarios.reduce<Scenario | null>((b, s) => (!b || s.net_value_eur > b.net_value_eur ? s : b), null);
  const rows: [string, (s: Scenario) => React.ReactNode][] = [
    ['Price excl. VAT', (s) => money(s.price_excl_vat, cur)],
    [`VAT (${num(assumptions?.vat_pct)}%)`, (s) => money(s.vat, cur)],
    ['Price incl. VAT', (s) => <Text fw={600} size="sm">{money(s.price_incl_vat, cur)}</Text>],
    ['Energy saving', (s) => `${num(s.saving_pct)}% · ${num(s.annual_saving_kwh)} kWh/yr`],
    ['Saving per year', (s) => money(s.annual_saving_eur, cur)],
    ['Payback', (s) => (s.payback_years === null ? '–' : `${num(s.payback_years, 1)} years`)],
    [`Saving over ${num(assumptions?.years)} years`, (s) => money(s.total_saving_eur, cur)],
    ['Net value', (s) => <Text fw={600} size="sm" c={s.net_value_eur >= 0 ? 'green' : 'red'}>{money(s.net_value_eur, cur)}</Text>],
    ['Energy label', (s) => `${s.label_before} → ${s.label_after ?? '–'}`],
  ];

  return (
    <Table withColumnBorders>
      <Table.Thead>
        <Table.Tr>
          <Table.Th />
          {scenarios.map((s) => (
            <Table.Th key={s.key}>
              {onSelect ? (
                <Radio checked={selected === s.key} onChange={() => onSelect(s.key)} label={s.name} />
              ) : <Text fw={600} size="sm">{s.name}</Text>}
              {s.description && <Text size="xs" c="dimmed" fw={400}>{s.description}</Text>}
              {accepted === s.key && <Badge color="green" size="xs" mt={4}>accepted</Badge>}
              {accepted == null && best?.key === s.key && scenarios.length > 1 && (
                <Badge variant="light" size="xs" mt={4}>best value</Badge>
              )}
            </Table.Th>
          ))}
        </Table.Tr>
      </Table.Thead>
      <Table.Tbody>
        {rows.map(([label, cell]) => (
          <Table.Tr key={label}>
            <Table.Td><Text size="sm" c="dimmed">{label}</Text></Table.Td>
            {scenarios.map((s) => <Table.Td key={s.key}>{cell(s)}</Table.Td>)}
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}

/** The assumptions a proposal was calculated with. */
export function AssumptionList({ a }: { a: Assumptions }) {
  const cur = a.currency ?? 'EUR';
  const items: [string, string][] = [
    ['Area', `${num(a.area_m2)} m²`],
    ['Annual consumption', `${num(a.annual_consumption_kwh)} kWh`],
    ['Energy label now', a.energy_label ?? '–'],
    ['Energy price', `${cur} ${num(a.energy_price_per_kwh, 2)} per kWh`],
    ['Energy price increase', `${num(a.energy_price_increase_pct, 1)}% per year`],
    ['Discount', `${num(a.discount_pct, 1)}%`],
  ];
  return (
    <Table>
      <Table.Tbody>
        {items.map(([k, v]) => (
          <Table.Tr key={k}><Table.Td w={200}><Text size="sm" c="dimmed">{k}</Text></Table.Td><Table.Td><Text size="sm">{v}</Text></Table.Td></Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}
