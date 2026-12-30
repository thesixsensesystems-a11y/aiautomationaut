import { Paper, SimpleGrid, Text } from '@mantine/core';

export interface PartnerSummary {
  partner_id: string;
  name: string;
  email: string;
  active: boolean;
  region_code: string | null;
  region_name: string | null;
  entities: number;
  opportunities: number;
  cases: number;
  open_cases: number;
  new_inquiries: number;
  open_inquiries: number;
  open_tasks: number;
  overdue_tasks: number;
}

function Card({ label, value, alert = false }: { label: string; value: number | string; alert?: boolean }) {
  return (
    <Paper withBorder p="md">
      <Text size="sm" c="dimmed">{label}</Text>
      <Text size="xl" fw={600} c={alert ? 'red' : undefined}>{value}</Text>
    </Paper>
  );
}

export function PartnerSummaryCards({ s }: { s: PartnerSummary | null }) {
  const v = (n: number | undefined) => (s ? n ?? 0 : '…');
  return (
    <SimpleGrid cols={{ base: 2, md: 3, lg: 6 }}>
      <Card label="New inquiries" value={v(s?.new_inquiries)} />
      <Card label="Open inquiries" value={v(s?.open_inquiries)} />
      <Card label="Open tasks" value={v(s?.open_tasks)} />
      <Card label="Overdue tasks" value={v(s?.overdue_tasks)} alert={!!s?.overdue_tasks} />
      <Card label="Open cases" value={v(s?.open_cases)} />
      <Card label="Opportunities in region" value={v(s?.opportunities)} />
    </SimpleGrid>
  );
}
