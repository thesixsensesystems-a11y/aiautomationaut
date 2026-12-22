import { Stack, Title } from '@mantine/core';
import { OpportunityMap } from '../../components/OpportunityMap';

export function AdminMap() {
  return (
    <Stack>
      <Title order={2}>Opportunity map</Title>
      <OpportunityMap />
    </Stack>
  );
}
