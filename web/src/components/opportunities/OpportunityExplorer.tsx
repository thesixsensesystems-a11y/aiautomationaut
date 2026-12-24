import { Alert, Group, Loader, Paper, SimpleGrid, Stack, Text } from '@mantine/core';
import { useState } from 'react';
import { OPPORTUNITY_COLOR, OTHER_COLOR, OpportunityMap } from '../OpportunityMap';
import { OpportunityFilters } from './OpportunityFilters';
import { RankedList } from './RankedList';
import { DEFAULT_FILTERS, type Filters } from './types';
import { MAX_ROWS, useOpportunities } from './useOpportunities';

const Dot = ({ color }: { color: string }) => (
  <span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 5, background: color, marginRight: 4 }} />
);

/**
 * Filters, map and ranked list over the same result. What a user sees is
 * limited by RLS: an admin sees everything, a partner only its own region.
 */
export function OpportunityExplorer({ showRegionFilter, regionRank = false, reloadKey = 0 }: {
  showRegionFilter: boolean;
  regionRank?: boolean;
  reloadKey?: number;
}) {
  const [filters, setFilters] = useState<Filters>(DEFAULT_FILTERS);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const { rows, total, error } = useOpportunities(filters, reloadKey);

  const opportunities = rows?.filter((r) => r.is_opportunity).length ?? 0;

  return (
    <Stack>
      <OpportunityFilters value={filters} onChange={setFilters} showRegion={showRegionFilter} />
      {error && <Alert color="red">{error}</Alert>}
      {!rows ? <Loader /> : (
        <>
          <Group justify="space-between">
            <Text size="sm">
              {total > rows.length ? `Showing the top ${MAX_ROWS} of ${total} entities` : `${rows.length} entities`}
              {' · '}{opportunities} opportunities
            </Text>
            <Text size="xs" c="dimmed">
              <Dot color={OPPORTUNITY_COLOR} />opportunity <Dot color={OTHER_COLOR} />below threshold
            </Text>
          </Group>
          <SimpleGrid cols={{ base: 1, lg: 2 }}>
            <Paper withBorder style={{ overflow: 'hidden' }}>
              <OpportunityMap points={rows} selectedId={selectedId} onSelect={setSelectedId} />
            </Paper>
            <RankedList key={`${JSON.stringify(filters)}:${reloadKey}`} rows={rows}
              selectedId={selectedId} onSelect={setSelectedId} regionRank={regionRank} />
          </SimpleGrid>
        </>
      )}
    </Stack>
  );
}
