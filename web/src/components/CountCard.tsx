import { Paper, Text } from '@mantine/core';
import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';

// Counts the rows of a table the signed-in user can see (RLS applies).
export function CountCard({ table, label }: { table: string; label: string }) {
  const [count, setCount] = useState<number | null>(null);

  useEffect(() => {
    supabase
      .from(table)
      .select('*', { count: 'exact', head: true })
      .then(({ count }) => setCount(count ?? 0));
  }, [table]);

  return (
    <Paper withBorder p="md">
      <Text size="sm" c="dimmed">{label}</Text>
      <Text size="xl" fw={600}>{count ?? '…'}</Text>
    </Paper>
  );
}
