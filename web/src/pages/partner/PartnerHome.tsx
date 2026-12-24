import { SimpleGrid, Stack, Text, Title } from '@mantine/core';
import { useEffect, useState } from 'react';
import { CountCard } from '../../components/CountCard';
import { OpportunityExplorer } from '../../components/opportunities/OpportunityExplorer';
import { supabase } from '../../lib/supabase';

interface PartnerRecord {
  name: string;
  regions: { code: string; name: string } | null;
}

export function PartnerHome() {
  const [partner, setPartner] = useState<PartnerRecord | null>(null);

  useEffect(() => {
    // RLS returns only the signed-in partner's own row
    supabase
      .from('partners')
      .select('name, regions(code, name)')
      .maybeSingle()
      .then(({ data }) => setPartner(data as unknown as PartnerRecord));
  }, []);

  return (
    <Stack>
      <Title order={2}>{partner?.name ?? 'My region'}</Title>
      <Text c="dimmed">Region: {partner?.regions?.name ?? '…'}</Text>
      <SimpleGrid cols={{ base: 2, md: 4 }}>
        <CountCard table="entities" label="Entities in region" />
        <CountCard table="cases" label="My cases" />
        <CountCard table="inquiries" label="My inquiries" />
        <CountCard table="tasks" label="My tasks" />
      </SimpleGrid>
      <Title order={3} mt="md">Opportunities in my region</Title>
      <OpportunityExplorer showRegionFilter={false} regionRank />
    </Stack>
  );
}
