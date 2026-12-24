import { Button, Group, NumberInput, Select, Switch, TextInput } from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { DEFAULT_FILTERS, type Filters } from './types';

interface RegionOption { value: string; label: string }

export function OpportunityFilters({ value, onChange, showRegion }: {
  value: Filters;
  onChange: (f: Filters) => void;
  showRegion: boolean;
}) {
  const [regions, setRegions] = useState<RegionOption[]>([]);
  const [search, setSearch] = useState(value.search);
  const [debouncedSearch] = useDebouncedValue(search, 300);

  useEffect(() => {
    if (!showRegion) return;
    supabase.from('region_opportunity_summary').select('region_id, region_name, entities, opportunities')
      .order('region_code')
      .then(({ data }) => setRegions((data ?? []).map((r) => ({
        value: r.region_id as string,
        label: `${r.region_name} (${r.opportunities}/${r.entities})`,
      }))));
  }, [showRegion]);

  useEffect(() => {
    if (debouncedSearch !== value.search) onChange({ ...value, search: debouncedSearch });
  }, [debouncedSearch]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Group align="end" wrap="wrap">
      {showRegion && (
        <Select label="Region" placeholder="All regions" data={regions} clearable searchable w={260}
          value={value.regionId} onChange={(regionId) => onChange({ ...value, regionId })}
          description="opportunities / entities" />
      )}
      <NumberInput label="Minimum score" min={0} max={100} step={5} w={140}
        value={value.minScore}
        onChange={(v) => onChange({ ...value, minScore: typeof v === 'number' ? v : 0 })} />
      <TextInput label="Search name" w={220} value={search}
        onChange={(e) => setSearch(e.currentTarget.value)} />
      <Switch label="Opportunities only" checked={value.onlyOpportunities} mb={8}
        onChange={(e) => onChange({ ...value, onlyOpportunities: e.currentTarget.checked })} />
      <Button variant="subtle" onClick={() => { setSearch(''); onChange(DEFAULT_FILTERS); }}>Reset</Button>
    </Group>
  );
}
