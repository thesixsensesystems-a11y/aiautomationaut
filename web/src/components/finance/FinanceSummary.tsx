import { Badge, Group, Loader, Stack, Text } from '@mantine/core';
import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { money } from '../proposals/types';
import { FinanceHistory } from './FinanceHistory';
import { FINANCE_STATUS_COLOR, FINANCE_STATUS_LABEL, FUNDING_LABEL, type FinanceApplication } from './types';

/** Read-only financing of one customer case, for the partner and the admin. */
export function FinanceSummary({ customerCaseId }: { customerCaseId: string }) {
  const [apps, setApps] = useState<FinanceApplication[] | null>(null);
  useEffect(() => {
    supabase.from('finance_applications').select('*').eq('customer_case_id', customerCaseId)
      .order('created_at', { ascending: false })
      .then(({ data }) => setApps((data as FinanceApplication[] | null) ?? []));
  }, [customerCaseId]);

  if (!apps) return <Loader size="sm" />;
  if (!apps.length) return <Text size="sm" c="dimmed">No financing application yet.</Text>;
  return (
    <Stack gap="md">
      {apps.map((a) => (
        <Stack key={a.id} gap={4}>
          <Group gap="xs">
            <Badge variant="light" color={FINANCE_STATUS_COLOR[a.status]}>{FINANCE_STATUS_LABEL[a.status]}</Badge>
            <Text size="sm">{FUNDING_LABEL[a.funding_type]}{a.requested_amount != null && ` · ${money(a.requested_amount, a.currency)}`}</Text>
            {a.provider_ref && <Text size="xs" c="dimmed">ref. {a.provider_ref}</Text>}
          </Group>
          {a.note && <Text size="xs">Customer note: {a.note}</Text>}
          <FinanceHistory applicationId={a.id} />
        </Stack>
      ))}
      <Text size="xs" c="dimmed">Simulation only: the mock provider's answers are not credit decisions.</Text>
    </Stack>
  );
}
