import { Badge, Group, Pagination, Progress, Stack, Table, Text } from '@mantine/core';
import { useEffect, useRef, useState } from 'react';
import type { RankedEntity } from './types';

const PAGE_SIZE = 25;

export function RankedList({ rows, selectedId, onSelect, regionRank }: {
  rows: RankedEntity[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  /** Show the rank within the region instead of the overall rank */
  regionRank: boolean;
}) {
  const [page, setPage] = useState(1);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const selectedRow = useRef<HTMLTableRowElement | null>(null);

  // (A new filter result starts at page 1: the parent remounts this list via `key`.)
  // Selecting on the map jumps to that row's page
  useEffect(() => {
    const i = rows.findIndex((r) => r.id === selectedId);
    if (i >= 0) setPage(Math.floor(i / PAGE_SIZE) + 1);
  }, [selectedId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => selectedRow.current?.scrollIntoView({ block: 'nearest' }), [selectedId, page]);

  if (rows.length === 0) return <Text c="dimmed">No entities match these filters.</Text>;
  const visible = rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  return (
    <Stack gap="xs">
      <Table.ScrollContainer minWidth={720}>
        <Table highlightOnHover verticalSpacing={4}>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Rank</Table.Th><Table.Th>Entity</Table.Th><Table.Th>Municipality</Table.Th>
              <Table.Th>Region</Table.Th><Table.Th>Units</Table.Th><Table.Th w={180}>Score</Table.Th><Table.Th />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {visible.map((r) => (
              <Table.Tr key={r.id} onClick={() => onSelect(r.id)} style={{ cursor: 'pointer' }}
                ref={r.id === selectedId ? selectedRow : undefined}
                bg={r.id === selectedId ? 'var(--mantine-color-blue-light)' : undefined}>
                <Table.Td>{regionRank ? r.rank_in_region : r.rank_overall}</Table.Td>
                <Table.Td>
                  <Text size="sm" fw={500}>{r.name}</Text>
                  <Text size="xs" c="dimmed">{r.external_ref}</Text>
                </Table.Td>
                <Table.Td>{r.municipality ?? '—'}</Table.Td>
                <Table.Td>{r.region_code ?? 'No region'}</Table.Td>
                <Table.Td>{r.subunit_count}</Table.Td>
                <Table.Td>
                  <Group gap="xs" wrap="nowrap">
                    <Text size="sm" w={36} ta="right">{r.score ?? '—'}</Text>
                    <Progress value={r.score ?? 0} w={110} color={r.is_opportunity ? 'green' : 'gray'} />
                  </Group>
                </Table.Td>
                <Table.Td>{r.is_opportunity && <Badge color="green" variant="light">opportunity</Badge>}</Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
      {pages > 1 && <Pagination total={pages} value={page} onChange={setPage} size="sm" />}
    </Stack>
  );
}
