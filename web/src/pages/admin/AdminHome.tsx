import { SimpleGrid, Stack, Title } from '@mantine/core';
import { CountCard } from '../../components/CountCard';

export function AdminHome() {
  return (
    <Stack>
      <Title order={2}>Dashboard</Title>
      <SimpleGrid cols={{ base: 2, md: 4 }}>
        <CountCard table="entities" label="Entities" />
        <CountCard table="opportunities" label="Scored" />
        <CountCard table="cases" label="Digital cases" />
        <CountCard table="inquiries" label="Inquiries" />
        <CountCard table="partners" label="Partners" />
        <CountCard table="customer_cases" label="Customer cases" />
        <CountCard table="finance_applications" label="Finance applications" />
        <CountCard table="tasks" label="Tasks" />
      </SimpleGrid>
    </Stack>
  );
}
