import { Group, Stack, Text, Title } from '@mantine/core';
import { useCallback, useEffect, useState } from 'react';
import { OpportunityExplorer } from '../../components/opportunities/OpportunityExplorer';
import { InquiryDrawer } from '../../components/work/InquiryDrawer';
import { PartnerSummaryCards, type PartnerSummary } from '../../components/work/PartnerSummaryCards';
import { TaskList } from '../../components/work/TaskList';
import { supabase } from '../../lib/supabase';

export function PartnerHome() {
  const [summary, setSummary] = useState<PartnerSummary | null>(null);
  const [openInquiry, setOpenInquiry] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  // RLS returns only the signed-in partner's own row
  const load = useCallback(async () => {
    const { data } = await supabase.from('partner_summary').select('*').maybeSingle();
    setSummary(data as PartnerSummary | null);
  }, []);
  useEffect(() => { load(); }, [load, version]);

  const changed = () => setVersion((v) => v + 1);

  return (
    <Stack>
      <div>
        <Title order={2}>{summary?.name ?? 'My region'}</Title>
        <Text c="dimmed">Region: {summary?.region_name ?? '…'}</Text>
      </div>
      <PartnerSummaryCards s={summary} />
      <Group justify="space-between" mt="md">
        <Title order={3}>To do</Title>
        <Text size="sm" c="dimmed">Click a task to open its inquiry</Text>
      </Group>
      <TaskList key={version} compact onOpenInquiry={setOpenInquiry} onChanged={changed} />
      <Title order={3} mt="md">Opportunities in my region</Title>
      <OpportunityExplorer showRegionFilter={false} regionRank />
      <InquiryDrawer id={openInquiry} onClose={() => setOpenInquiry(null)} onChanged={changed} />
    </Stack>
  );
}
