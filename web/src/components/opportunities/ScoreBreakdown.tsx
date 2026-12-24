import { Table, Text } from '@mantine/core';
import { CRITERION_LABEL, type ScorePart } from './types';

const formatValue = (v: ScorePart['value']) =>
  v === null ? '—' : typeof v === 'number' ? v.toLocaleString(undefined, { maximumFractionDigits: 1 }) : v;

/** Points per criterion: why an entity got its score. */
export function ScoreBreakdown({ breakdown }: { breakdown: Record<string, ScorePart> | null }) {
  const parts = Object.entries(breakdown ?? {}).sort(([, a], [, b]) => b.weight - a.weight);
  if (parts.length === 0) return <Text size="sm" c="dimmed">Not scored yet.</Text>;
  return (
    <Table fz="xs" verticalSpacing={2} withRowBorders={false}>
      <Table.Thead>
        <Table.Tr><Table.Th>Criterion</Table.Th><Table.Th>Value</Table.Th><Table.Th>Points</Table.Th><Table.Th>Weight</Table.Th></Table.Tr>
      </Table.Thead>
      <Table.Tbody>
        {parts.map(([criterion, p]) => (
          <Table.Tr key={criterion}>
            <Table.Td>{CRITERION_LABEL[criterion] ?? criterion}</Table.Td>
            <Table.Td>{p.missing ? <Text span c="dimmed" fz="xs">missing</Text> : formatValue(p.value)}</Table.Td>
            <Table.Td>{p.points}</Table.Td>
            <Table.Td>{Math.round(p.weight * 100)}%</Table.Td>
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}
